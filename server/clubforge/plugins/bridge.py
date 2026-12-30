"""Endpunkte hinter der Brücke (Schnittstellen § 4, `/api/v1/plugins/<slug>/…`): Token, Zustimmung, Zugang ohne Person,
Übergabe an den Browser und die Lesewege. Die App reicht die Antworten unverändert ans Paket weiter; Felder und Grenzen
sind deshalb die aus `packages/plugin-sdk/src/protocol.ts`.

Gelesen wird immer die **Schnittmenge** aus dem, was das Plugin, und dem, was die Person sehen darf. Statt der
Mitglieds-ID steht überall die Kennung je Plugin."""

import base64
import json
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from urllib.parse import quote
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, Path, Query, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Connection, text

from .. import auth, documents, login_broker
from ..auth import CurrentPrincipal
from ..config import settings
from ..db import tx
from ..errors import Problem
from ..ids import uuid7
from . import anonymous, consent, notices, records, registry, tokens
from .manifest import AppPage, Manifest, Name, Text
from .registry import Plugin
from .session import CurrentPluginUser, create_session, identity_none, plugin_tx, token_hash

router = APIRouter(prefix="/api/v1/plugins/{slug}", tags=["plugins"])
me_router = APIRouter(prefix="/api/v1/me/plugins", tags=["plugins"])

HANDOFF_TTL = timedelta(minutes=2)
EVENTS_LIMIT = 500


class _In(BaseModel):
    model_config = ConfigDict(extra="forbid")


class TokenOut(BaseModel):
    token: str
    expires_at: datetime


def _page(p: Plugin, page: str, roles: frozenset[str] | None = None) -> AppPage:
    """Mit `roles` nur, was die Person damit sieht (`visible_to`)"""
    pages = p.manifest.pages if roles is None else registry.visible_pages(p.manifest, roles)
    found = next((x for x in pages if x.id == page and isinstance(x, AppPage)), None)
    if found is None:
        raise Problem(404, "page_not_found", "Diese Seite gibt es im Plugin nicht")
    return found


# ---------------------------------------------------------------- Token und Zustimmung


class TokenIn(_In):
    page: str | None = Field(default=None, max_length=40)  # ältere Apps nennen sie nicht


@router.post("/token", summary="Plugin-Token (identity.token)")
def token(u: CurrentPluginUser, response: Response, body: TokenIn | None = None) -> TokenOut:
    response.headers["Cache-Control"] = "no-store"
    with plugin_tx(u) as conn:
        if body is not None and body.page is not None:
            _page(u.plugin, body.page, registry.roles(conn, u.plugin.id, u.member_id))
        value, expires = tokens.issue(conn, u)
    return TokenOut(token=value, expires_at=expires)


class GrantOut(BaseModel):
    kind: Literal["identity", "act"]
    scope: str
    background: bool
    granted_at: datetime
    expires_at: datetime | None


class ConsentOut(BaseModel):
    possible: list[str]  # wozu die Person zustimmen kann
    missing: list[str]  # was für ein Token noch fehlt
    grants: list[GrantOut]  # gültige Zustimmungen


GRANTS = """SELECT plugin_id, kind, scope, background, granted_at, expires_at FROM plugin_consent
            WHERE member_id = cf_member() AND (expires_at IS NULL OR expires_at > now())
            ORDER BY plugin_id, kind DESC, scope"""


def _consent(conn: Connection, p: Plugin, member: UUID) -> ConsentOut:
    grants = [GrantOut.model_validate(dict(r)) for r in conn.execute(text(GRANTS)).mappings() if r["plugin_id"] == p.id]
    return ConsentOut(possible=consent.possible(p), missing=consent.missing(conn, p, member), grants=grants)


class GrantIn(_In):
    scope: str = Field(max_length=80)
    background: bool = False


class ConsentIn(_In):
    grants: list[GrantIn] = Field(min_length=1, max_length=40)


@router.get("/consent", summary="Eigene Zustimmungen zu einem Plugin")
def get_consent(u: CurrentPluginUser) -> ConsentOut:
    with plugin_tx(u) as conn:
        return _consent(conn, u.plugin, u.member_id)


@router.put("/consent", summary="Zustimmen; schon erteilte Zustimmungen bleiben")
def put_consent(u: CurrentPluginUser, body: ConsentIn) -> ConsentOut:
    with plugin_tx(u) as conn:
        consent.grant(conn, u.plugin, u.member_id, [consent.Grant(g.scope, g.background) for g in body.grants])
        return _consent(conn, u.plugin, u.member_id)


@router.delete("/consent", summary="Widerrufen: ein Recht oder alles")
def delete_consent(slug: str, p: CurrentPrincipal, scope: Annotated[str | None, Query(max_length=80)] = None) -> dict:
    """Geht auch bei einem abgeschalteten Plugin, ohne das Modul und nach dem Verlust der Freigabe, deshalb nicht über
    `CurrentPluginUser`."""
    with tx(p.member_id) as conn:
        r = conn.execute(text("""SELECT id, manifest->>'identity' = 'none' AND NOT EXISTS (
                                   SELECT 1 FROM plugin_consent c WHERE c.plugin_id = x.id) AS anonymous
                                 FROM cf_my_plugins() x WHERE slug = :s"""), {"s": slug}).one_or_none()
        if r is None:
            raise registry.not_found()
        if r.anonymous:  # sonst stünde im Ereignis, wer sich für das Plugin interessiert hat
            raise identity_none()
        plugin = r.id
        if scope in (None, consent.IDENTITY):  # ohne Kennung kennt das Plugin niemanden, für den es handeln könnte
            consent.revoke(conn, plugin, p.member_id, None, None)
            records.forget_me(conn, plugin)
        else:
            consent.revoke(conn, plugin, p.member_id, consent.kind_of(scope), scope)
    return {}


@router.delete("/actions", summary="Der Dienst soll mich aus Formularen und Knöpfen nicht mehr kennen")
def forget_actions(slug: str, p: CurrentPrincipal) -> dict[str, bool]:
    """Geht wie der Widerruf auch bei einem abgeschalteten Plugin. `ended: false`: Es gab nichts zu beenden."""
    with tx(p.member_id) as conn:
        plugin = conn.execute(text("SELECT id FROM cf_my_plugins() WHERE slug = :s"), {"s": slug}).scalar()
        if plugin is None:
            raise registry.not_found()
        return {"ended": records.forget_me(conn, plugin)}


class MyPlugin(BaseModel):
    slug: str
    name: Name
    version: str
    publisher: str
    enabled: bool
    identity: Literal["required", "none"]
    possible: list[str]
    grants: list[GrantOut]
    notifies: bool  # darf Personen oder Rollen benachrichtigen
    muted: bool  # die Person will keine


@me_router.get("", summary="Plugins und Zustimmungen für Profil › Plugins")
def my_plugins(p: CurrentPrincipal) -> list[MyPlugin]:
    with tx(p.member_id) as conn:
        on = {x.id: x for x in registry.load_all(conn) if registry.may_use(conn, x, p.member_id)}
        grants = conn.execute(text(GRANTS)).mappings().all()
        muted = set(conn.execute(text("SELECT plugin_id FROM plugin_mute")).scalars())
        out = []
        for r in conn.execute(text("SELECT id, slug, manifest FROM cf_my_plugins()")).all():
            own = [GrantOut.model_validate(dict(g)) for g in grants if g["plugin_id"] == r.id]
            m, active = Manifest.model_validate(r.manifest), on.get(r.id)
            out.append(MyPlugin(slug=r.slug, name=m.name, version=m.version, publisher=m.publisher.name,
                                enabled=active is not None, identity=m.identity,
                                possible=consent.possible(active) if active else [], grants=own,
                                notifies=active is not None and any(s.startswith("notify:") for s in active.scopes),
                                muted=r.id in muted))
        return out


class MuteIn(_In):
    muted: bool


@router.put("/mute", summary="Benachrichtigungen dieses Plugins ab- oder anschalten")
def mute(slug: str, p: CurrentPrincipal, body: MuteIn) -> dict[str, bool]:
    """Geht wie der Widerruf auch bei einem abgeschalteten Plugin. Das Plugin erfährt nichts davon."""
    with tx(p.member_id) as conn:
        plugin = conn.execute(text("SELECT id FROM cf_my_plugins() WHERE slug = :s"), {"s": slug}).scalar()
        if plugin is None:
            raise registry.not_found()
        if body.muted:
            conn.execute(text("""INSERT INTO plugin_mute (plugin_id, member_id) VALUES (:p, cf_member())
                                 ON CONFLICT DO NOTHING"""), {"p": plugin})
        else:
            conn.execute(text("DELETE FROM plugin_mute WHERE plugin_id = :p"), {"p": plugin})
    return {"muted": body.muted}


# ---------------------------------------------------------------- Übergabe an den System-Browser


class OpenIn(_In):
    page: str = Field(max_length=40)
    target: Annotated[str | None, Field(pattern=r"^[A-Za-z0-9_-]{1,100}$")] = None


@router.post("/open", summary="Einmal-Code für die Plugin-Seite im System-Browser")
def open_page(u: CurrentPluginUser, body: OpenIn) -> dict[str, str]:
    """`<slug>.<seite>.<geheim>[.<ziel>]`: Gespeichert ist der Hash des Ganzen, Seite und Ziel lassen sich also nicht
    austauschen. Der Code steht nur im Fragment, das kein Server zu sehen bekommt."""
    if u.via != "app":
        raise Problem(403, "app_required", "Das geht nur aus der App")
    with plugin_tx(u) as conn:
        page = _page(u.plugin, body.page, registry.roles(conn, u.plugin.id, u.member_id))
    code = ".".join([u.plugin.slug, page.id, secrets.token_urlsafe(32), *([body.target] if body.target else [])])
    with plugin_tx(u) as conn:
        conn.execute(text("""INSERT INTO login_ticket (id, kind, token_hash, member_id, plugin_id, page, expires_at)
                             VALUES (:i, 'plugin', :h, :m, :p, :s, :e)"""),
                     {"i": uuid7(), "h": token_hash(code), "m": u.member_id, "p": u.plugin.id, "s": page.id,
                      "e": datetime.now(UTC) + HANDOFF_TTL})
    return {"url": f"{settings.public_url.rstrip('/')}/plugins/open#{code}"}


class SessionIn(_In):
    code: str = Field(max_length=300)


class PageOut(BaseModel):
    id: str
    title: Text
    path: str


class SessionOut(BaseModel):
    """Alles, was die Host-Seite im Browser braucht: `GET /plugins` darf sie mit der Plugin-Sitzung nicht lesen."""

    token: str
    expires_at: datetime
    display_name: str
    listed_as: str | None  # Vor- und Nachname der Mitgliederliste, wenn der selbst gewählte Anzeigename anders lautet
    slug: str
    version: str
    name: Name
    publisher: str
    scopes: list[str]
    page: str
    target: str | None
    group: dict | None = None  # wie in `GET /plugins`, nur bei `private_group`
    pages: list[PageOut]
    settings: dict


def _code_expired() -> Problem:
    return Problem(410, "code_expired",
                   "Dieser Link ist abgelaufen oder wurde schon benutzt. Bitte öffne die Seite noch einmal aus der App")


@router.post("/session", summary="Einmal-Code gegen eine Plugin-Sitzung tauschen")
def redeem(slug: str, body: SessionIn, response: Response) -> SessionOut:
    """Ohne Anmeldung, das Cookie bleibt unbeachtet: Der Code allein sagt, wer die Seite geöffnet hat. Rechte gelten
    nach dem Stand von jetzt, nicht von `/open`. Reihenfolge der Sperren wie beim Einlösen einer Anmeldung
    (`login_broker.check_member_may_login`), damit „Alle Sitzungen beenden“ auch die neue Sitzung trifft."""
    response.headers["Cache-Control"] = "no-store"
    with tx() as conn:
        t = conn.execute(text("""SELECT id, member_id, plugin_id, page FROM login_ticket
                                 WHERE token_hash = :h AND kind = 'plugin' AND used_at IS NULL
                                   AND expires_at > now()"""),
                         {"h": token_hash(body.code)}).one_or_none()
        if t is None:
            raise _code_expired()
        login_broker.check_member_may_login(conn, t.member_id)
        if not login_broker.use_ticket(conn, t.id):
            raise _code_expired()
        conn.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(t.member_id)})
        plugin = registry.require_for(conn, slug, t.member_id)
        if plugin.id != t.plugin_id:
            raise _code_expired()
        roles = registry.roles(conn, plugin.id, t.member_id)
        page = _page(plugin, t.page, roles)
        value, expires = create_session(conn, plugin, t.member_id, page.id)
        # App-Sperre und Bedenkzeit vor dem Löschen des Kontos prüft dieselbe Funktion wie jeder spätere Aufruf
        if conn.execute(text("SELECT 1 FROM cf_plugin_session(:h)"), {"h": token_hash(value)}).scalar() is None:
            raise _code_expired()
        # Den Anzeigenamen wählt jede Person selbst: Sonst sähe ein fremder Link nach dem eigenen Konto aus
        who = conn.execute(text("""SELECT display_name,
                                          nullif(btrim(concat_ws(' ', first_name, last_name)), '') AS listed
                                   FROM member WHERE id = :m"""), {"m": t.member_id}).one()
        parts = body.code.split(".")
        return SessionOut(
            token=value, expires_at=expires, display_name=who.display_name,
            listed_as=who.listed if who.listed != who.display_name else None, slug=plugin.slug, version=plugin.version,
            name=plugin.name, publisher=plugin.manifest.publisher.name, scopes=sorted(plugin.scopes), page=page.id,
            target=parts[3] if len(parts) == 4 else None, group=registry.own_group(conn, plugin),
            pages=[PageOut(id=x.id, title=x.title, path=x.path)
                   for x in registry.visible_pages(plugin.manifest, roles) if isinstance(x, AppPage)],
            settings=registry.page_settings(conn, plugin.id))


# ---------------------------------------------------------------- Zugang ohne Person


@router.get("/access", dependencies=[Depends(auth.no_trace)], summary="Zugang ohne Person (access.token)")
def access(slug: str, p: CurrentPrincipal, response: Response) -> TokenOut:
    """Prüft Anmeldung, App-Sperre und Freigabe und hinterlässt nichts: keine Zeile, kein Audit, keine
    Spur an der Sitzung."""
    response.headers["Cache-Control"] = "no-store"
    with tx(p.member_id) as conn:
        plugin = registry.require_for(conn, slug, p.member_id)
    if plugin.manifest.identity != "none":
        raise Problem(409, "identity_required", "Dieses Plugin arbeitet mit deiner Anmeldung")
    value, expires = anonymous.issue(slug)
    return TokenOut(token=value, expires_at=expires)


@router.get("/public", summary="Seite eines Plugins ohne Identität, ohne Anmeldung")
def public(slug: str, page: Annotated[str, Query(max_length=40)], response: Response,
           authorization: Annotated[str | None, Header()] = None) -> dict:
    """Liest nur den Zugang, nie das Cookie: Die Host-Seite im System-Browser soll nicht wissen, wer angemeldet ist."""
    response.headers["Cache-Control"] = "no-store"
    with tx() as conn:
        plugin = registry.load(conn, slug)
        if plugin is None or plugin.manifest.identity != "none":
            raise registry.not_found()
        scheme, _, value = (authorization or "").partition(" ")
        admitted = scheme.lower() == "bearer" and anonymous.valid(slug, value)
        if not admitted and not plugin.public:
            raise Problem(401, "access_required", "Bitte öffne das Plugin noch einmal aus der App")
        found = _page(plugin, page)
        out = {"slug": plugin.slug, "version": plugin.version, "name": plugin.name.model_dump(exclude_none=True),
               "publisher": plugin.manifest.publisher.name, "scopes": sorted(plugin.scopes),
               "page": {"title": found.title.model_dump(exclude_none=True), "path": found.path},
               "settings": registry.page_settings(conn, plugin.id)}
    if not admitted:
        fresh, expires = anonymous.issue(slug)
        out["access"] = TokenOut(token=fresh, expires_at=expires)
    return out


# ---------------------------------------------------------------- Benachrichtigen


class NoticeIn(_In):
    notice: str = Field(max_length=40)
    target: Annotated[str | None, Field(pattern=r"^[A-Za-z0-9_-]{1,100}$")] = None


@router.post("/notify", summary="Vorlage aus dem Manifest verschicken (notify.send)")
def notify(u: CurrentPluginUser, body: NoticeIn) -> dict:
    with plugin_tx(u) as conn:
        notices.from_page(conn, u, body.notice, body.target)
    return {}


# ---------------------------------------------------------------- Dokumente

DocumentKey = Annotated[str, Path(pattern=r"^[A-Za-z0-9_-]{1,60}$")]


@router.put("/documents/{kind}/{key}", summary="Dokument übergeben (documents.put)")
def put_document(kind: str, key: DocumentKey, u: CurrentPluginUser, body: documents.DocumentIn) -> dict:
    with plugin_tx(u) as conn:
        return documents.put(conn, u, kind, key, body)


@router.get("/documents/{kind}/{key}", summary="Stand der Ablage (documents.status)")
def document_state(kind: str, key: DocumentKey, u: CurrentPluginUser) -> dict:
    with plugin_tx(u) as conn:
        return documents.state(conn, u, kind, key)


@router.get("/documents/{kind}/{key}/pdf", summary="PDF eines Dokuments (documents.save)")
def document_pdf(kind: str, key: DocumentKey, u: CurrentPluginUser) -> Response:
    with plugin_tx(u) as conn:
        name, build = documents.pdf(conn, u, kind, key)
    return Response(build(), media_type="application/pdf", headers={
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}", "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff"})


# ---------------------------------------------------------------- Lesewege


class ResponsibleOut(BaseModel):
    person: UUID | None
    display_name: str


class OccurrenceOut(BaseModel):
    id: UUID
    event_id: UUID
    title: str
    start_at: datetime
    end_at: datetime
    all_day: bool
    location: str | None
    cancelled_at: datetime | None
    cancel_reason: str | None
    rudel_ids: list[UUID]
    capacity: int | None
    going: int
    maybe: int
    waitlist: int
    responsibles: list[ResponsibleOut] | None = None  # nur auf Wunsch der Seite


class OccurrencePage(BaseModel):
    occurrences: list[OccurrenceOut]
    next_cursor: str | None


def make_cursor(at: datetime, id_: UUID) -> str:
    return base64.urlsafe_b64encode(json.dumps([at.isoformat(), str(id_)]).encode()).decode()


def parse_cursor(value: str) -> tuple[datetime, UUID]:
    try:
        at, i = json.loads(base64.urlsafe_b64decode(value.encode()))
        start = datetime.fromisoformat(at)
        if start.tzinfo is None:
            raise ValueError
        return start, UUID(i)
    except (ValueError, TypeError, AttributeError):
        raise Problem(422, "invalid_query", "Diese Fortsetzung gibt es nicht") from None


def _as_account(conn: Connection, p: Plugin) -> None:
    """Zusätzlich der Kontext des Dienstkontos: Die Funktionen der Integrations-API liefern dann, was das Plugin sieht,
    die Verknüpfung mit den Tabellen begrenzt es per RLS auf die Person. Nur für Transaktionen, die bloß lesen."""
    conn.execute(text("SELECT set_config('app.integration_id', :a, true)"), {"a": str(p.account_id)})


@router.get("/events", summary="Termine, die Plugin und Person sehen (events.list)",
            response_model_exclude_unset=True)
def events(u: CurrentPluginUser, from_: Annotated[datetime, Query(alias="from")], to: datetime,
           cursor: Annotated[str | None, Query(max_length=500)] = None, responsibles: bool = False,
           club: bool = False) -> OccurrencePage:
    """Mit `responsibles` auch die Verantwortlichen, unter denselben Bedingungen wie `members.search`. Nur auf Wunsch:
    Ohne Zustimmung der Person gäbe es sonst gar keine Termine mehr.
    Mit `club` alles, was das Plugin sieht, auch wenn die Person nicht in der Gruppe ist (`cf_plugin_reads_club`)."""
    u.plugin.need("events:read", *(["members:read"] if responsibles else []), *(["events:read:club"] if club else []))
    if from_.tzinfo is None or to.tzinfo is None:
        raise Problem(422, "invalid_query", "from und to brauchen eine Zeitzone")
    if not timedelta(0) < to - from_ <= timedelta(days=400):
        raise Problem(422, "invalid_query", "Zeitraum zwischen 0 und 400 Tagen")
    after = parse_cursor(cursor) if cursor else (from_, UUID(int=0))
    with plugin_tx(u) as conn:
        if responsibles and not consent.granted(conn, u.plugin.id, u.member_id, consent.IDENTITY):
            raise Problem(403, "consent_required", "Dafür fehlt noch deine Zustimmung", missing=[consent.IDENTITY])
        if club and not conn.execute(text("SELECT cf_plugin_reads_club(:p)"), {"p": u.plugin.id}).scalar():
            raise Problem(403, "open_to_everyone", "Dieses Plugin ist für alle freigegeben. Termine des ganzen Vereins "
                          "zeigt es nur, wenn die Freigabe auf eine Auswahl beschränkt ist")
        _as_account(conn, u.plugin)
        details = {r.id: r.responsibles or [] for r in conn.execute(
            text("SELECT id, responsibles FROM cf_integration_occurrence_details(:f, :t)"), {"f": from_, "t": to})
                   } if responsibles else {}
        # `occurrence` begrenzt per RLS auf die Person, `cf_integration_occurrence_details` nur auf das Plugin
        source = "cf_integration_occurrence_details(:f, :t)" if club else "occurrence"
        rows = conn.execute(text(f"""
            SELECT x.id, x.event_id, left(x.title, 200) AS title, x.start_at, x.end_at, x.all_day,
                   left(x.location, 200) AS location, x.cancelled_at, left(o.cancel_reason, 1000) AS cancel_reason,
                   x.rudel_ids, x.capacity, x.going, x.maybe, x.waitlist
            FROM cf_integration_occurrences(:f, :t) x JOIN {source} o ON o.id = x.id
            WHERE (x.start_at, x.id) > (:a, :i) ORDER BY x.start_at, x.id LIMIT :n"""),
            {"f": from_, "t": to, "a": after[0], "i": after[1], "n": EVENTS_LIMIT + 1}).all()
    more = len(rows) > EVENTS_LIMIT
    rows = rows[:EVENTS_LIMIT]
    out = [dict(r._mapping) for r in rows]
    if responsibles:
        people = {UUID(x["id"]) for r in rows for x in details.get(r.id, ())}
        with plugin_tx(u) as conn:
            known = {str(m): registry.subject(conn, u.plugin.id, m) for m in sorted(people, key=str)
                     if consent.granted(conn, u.plugin.id, m, consent.IDENTITY)}
        for o in out:
            o["responsibles"] = [{"person": known.get(x["id"]), "display_name": x["display_name"][:200]}
                                 for x in details.get(o["id"], ())]
    return OccurrencePage(occurrences=[OccurrenceOut.model_validate(o) for o in out],
                          next_cursor=make_cursor(rows[-1].start_at, rows[-1].id) if more else None)


@router.get("/members", summary="Mitglieder nach Namen suchen (members.search)")
def members(u: CurrentPluginUser, query: Annotated[str, Query(min_length=2, max_length=100)],
            limit: Annotated[int, Query(ge=1, le=50)] = 20) -> dict[str, list[dict]]:
    """Namen aller, die das Plugin sehen darf (`members:read` erteilt der Admin), eine Kennung aber nur von Personen
    mit gültiger Zustimmung `identity`; sonst `null` und keine Zeile in `plugin_subject`."""
    u.plugin.need("members:read")
    like = "%" + "".join(f"\\{c}" if c in "\\%_" else c for c in query.strip()) + "%"
    if len(like) < 4:
        raise Problem(422, "invalid_query", "Mindestens zwei Zeichen")
    with plugin_tx(u) as conn:
        if not consent.granted(conn, u.plugin.id, u.member_id, consent.IDENTITY):
            raise Problem(403, "consent_required", "Dafür fehlt noch deine Zustimmung", missing=[consent.IDENTITY])
        _as_account(conn, u.plugin)
        rows = conn.execute(text("""
            SELECT m.id, m.display_name FROM cf_integration_members() x JOIN member m ON m.id = x.id
            WHERE m.listed AND m.display_name ILIKE :q ORDER BY m.display_name, m.id LIMIT :n"""),
            {"q": like, "n": limit}).all()
    with plugin_tx(u) as conn:
        known = {r.id: str(registry.subject(conn, u.plugin.id, r.id)) for r in rows
                 if consent.granted(conn, u.plugin.id, r.id, consent.IDENTITY)}
    return {"members": [{"person": known.get(r.id), "display_name": r.display_name[:200]} for r in rows]}


class CheckIn(_In):
    people: list[UUID] = Field(max_length=200)
    year: int = Field(ge=2000, le=2200)


@router.post("/members/check", summary="Bedingungen zu Alter und Geschlecht prüfen (members.check)")
def member_checks(u: CurrentPluginUser, body: CheckIn) -> dict[str, list[dict]]:
    """Je Kennung, welche Bedingungen aus `checks` sie erfüllt (`fits`) und welche nicht (`fails`); was in keiner Liste
    steht, ist unbekannt. Warum, bleibt offen: keine Angabe, keine Zustimmung oder keine Kennung dieses Plugins.
    Die fragende Person muss nicht zustimmen: Über sie erfährt das Plugin damit nichts."""
    u.plugin.need("members:checks")
    if body.year - datetime.now(ZoneInfo("Europe/Berlin")).year not in (0, 1):
        raise Problem(422, "invalid_query", "Nur für das laufende und das nächste Jahr")
    with plugin_tx(u) as conn:
        rows = conn.execute(text("SELECT subject, check_id, ok FROM cf_plugin_member_checks(:p, :s, :y)"),
                            {"p": u.plugin.id, "s": body.people, "y": body.year}).all()
    known = {(r.subject, r.check_id): r.ok for r in rows}
    ids = [c.id for c in u.plugin.manifest.checks]
    return {"people": [{"person": str(s), "fits": [c for c in ids if known.get((s, c)) is True],
                        "fails": [c for c in ids if known.get((s, c)) is False]} for s in dict.fromkeys(body.people)]}


@router.get("/groups", summary="Nicht private Gruppen (groups.list)")
def groups(u: CurrentPluginUser) -> dict[str, list[dict]]:
    u.plugin.need("groups:read")
    with plugin_tx(u) as conn:
        rows = conn.execute(text("""SELECT id, name FROM rudel WHERE visibility <> 'private' AND archived_at IS NULL
                                    ORDER BY name, id LIMIT 1000""")).all()
    return {"groups": [{"id": str(r.id), "name": r.name[:200]} for r in rows]}
