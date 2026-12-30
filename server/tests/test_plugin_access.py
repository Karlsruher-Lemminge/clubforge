"""Wer ein Plugin nutzen darf (Entwurf 0.9 § 3, Migration 0056): Ohne Freigabe gibt es das Plugin für eine Person nicht,
auch nicht über den direkten Link, eine laufende Sitzung, die Offline-Warteschlange, eine Rolle oder als Vereins-Admin.

Die Freigabe selbst prüft test_access.py."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import integrations
from clubforge.authz import Dataset, Visibility
from clubforge.delivery import _precheck
from clubforge.ids import uuid7
from clubforge.main import app
from clubforge.notify import deliver
from clubforge.notify_recipients import Ctx, integration_notice
from clubforge.notify_rules import BY_KEY
from clubforge.plugins import registry

from .conftest import token_for
from .test_app_account import _routes
from .test_chats import cmd
from .test_chats import ok as accepted
from .test_integrations import api, one
from .test_plugin_bridge import snapshot
from .test_plugin_records_db import add, coll, consent, manifest
from .test_plugin_web import as_api, execute, handoff  # noqa: F401
from .test_plugins_admin import calendar, install, pages, upload_zip
from .test_plugins_admin import call as admin_call
from .test_plugins_registry import ADA, MIA, OLE, TOM, _clean, ctx, example, insert, restrict, slug  # noqa: F401

PREFIX = "/api/v1/plugins/{slug}/"
NOBODY = {"everyone": False, "club_admins": False, "club_roles": [], "rudel_ids": [], "member_ids": []}
EVERYONE = {**NOBODY, "everyone": True}
CARD = {"owner_type": "club", "data": {"v": 1, "title": "Karte", "button": {"label": "Los", "action": "los"}}}
# Gültige Angaben, damit nie ein 422 an der Stelle des 404 steht. Eine neue Route ohne Eintrag fällt damit auf
SENT = {
    ("PUT", "documents/{kind}/{key}"): {"json": {"title": "Plan", "content": {"sections": [{"text": "x"}]}}},
    ("POST", "notify"): {"json": {"notice": "x"}},
    ("PUT", "mute"): {"json": {"muted": True}},
    ("PUT", "consent"): {"json": {"grants": [{"scope": "identity"}]}},
    ("POST", "open"): {"json": {"page": "start"}},
    ("GET", "events"): {"params": {"from": datetime.now(UTC).isoformat(),
                                   "to": (datetime.now(UTC) + timedelta(days=9)).isoformat()}},
    ("GET", "members"): {"params": {"query": "ab"}},
    ("POST", "members/check"): {"json": {"people": [], "year": datetime.now(UTC).year}},
    ("GET", "stats/series"): {"params": {"period": "month", "from": "2026-01", "to": "2026-01"}},
    ("GET", "stats/commitments"): {"params": {"from": datetime.now(UTC).isoformat(),
                                              "to": (datetime.now(UTC) + timedelta(days=9)).isoformat()}},
    ("POST", "records/{collection}"): {"json": {"owner": {"type": "club"}, "data": {"text": "a"}}},
    ("PUT", "records/{collection}/{id_}"): {"json": {"data": {"text": "a"}}},
    ("POST", "files/{collection}"): {"params": {"name": "a.png"}, "content": b"x"},
}
# Kennt keine Person, nur den Zugang (test_oeffentliche_seite_kennt_keine_person) bzw. nur den Einmal-Code
# (test_einmal_code_nach_entzug)
WITHOUT_PERSON = {("GET", "public"), ("POST", "session")}


def code(r) -> tuple[int, str]:
    return r.status_code, r.json()["code"]


def ok(r, status: int = 200):
    assert r.status_code == status, r.text
    return r.json()


def bearer(who: UUID | str) -> dict:
    return {"Authorization": f"Bearer {who if isinstance(who, str) else token_for(who)}"}


def ask(client, who: UUID | str, method: str, slug: str, path: str = "", **kw):  # noqa: F811
    return client.request(method, f"/api/v1/plugins/{slug}/{path}", headers=bearer(who), **kw)


def listed(client, who: UUID) -> dict[str, dict]:
    return {p["slug"]: p for p in ok(client.get("/api/v1/plugins", headers=bearer(who)))}


def mine(client, who: UUID) -> dict[str, dict]:
    return {p["slug"]: p for p in ok(client.get("/api/v1/me/plugins", headers=bearer(who)))}


def routes() -> list[tuple[str, str]]:
    """Jede Route unter dem Plugin, aus der App gelesen: Eine neue ohne Prüfung soll hier auffallen."""
    return sorted({(m, path.removeprefix(PREFIX)) for path, r in _routes(app.routes) if path.startswith(PREFIX)
                   for m in r.methods - {"HEAD"}})


@pytest.fixture
def plugin(owner, slug):  # noqa: F811
    """Notiz am Verein (auf den Geräten), Beleg an der Person (nur online), Kasse: Mia und Ole; Token des Dienstes"""
    doc = manifest(slug, {
        "notiz": coll("club", ["viewers"], ["author", "plugin"], True),
        "beleg": coll("member", ["author", "role:kasse", "role:club_admin"], ["author"]),
    }, pages=[{"id": "start", "title": {"de": "Start"}, "kind": "app", "path": "index.html"}])
    pid, aid = insert(owner, doc, ["events:read", "groups:read", "members:read"],
                      roles=(("kasse", None, MIA), ("kasse", None, OLE)))
    raw, digest, prefix = integrations.new_token()
    execute(owner, """INSERT INTO service_token (id, account_id, token_hash, prefix, expires_at)
                      VALUES (:i, :a, :h, :p, now() + interval '1 day')""", i=uuid7(), a=aid, h=digest, p=prefix)
    return pid, aid, raw


# ---------------------------------------------------------------- Liste und Endpunkte


def test_ohne_freigabe_fehlt_das_plugin(client, owner, slug, plugin):  # noqa: F811
    assert slug in listed(client, MIA) and slug in listed(client, OLE)
    restrict(owner, plugin[0], MIA)
    assert slug in listed(client, MIA) and slug not in listed(client, OLE)
    assert slug not in listed(client, ADA)  # auch für einen Vereins-Admin
    assert slug in mine(client, MIA) and slug not in mine(client, OLE)


def test_aufzaehlung_findet_die_routen():
    found = routes()
    assert set(SENT) | WITHOUT_PERSON | {("POST", "token"), ("GET", "access"), ("DELETE", "actions"),
                                         ("DELETE", "consent"), ("GET", "groups")} <= set(found)
    assert {PREFIX + p for _, p in found} == {p for p in app.openapi()["paths"] if p.startswith(PREFIX)}


@pytest.mark.parametrize(("method", "path"), [r for r in routes() if r not in WITHOUT_PERSON])
@pytest.mark.parametrize("identity", ["required", "none"])
def test_jeder_endpunkt_antwortet_404(request, client, owner, slug, identity, method, path):  # noqa: F811
    if identity == "none":
        pid = insert(owner, example("kummerkasten", slug), [])[0]
    else:
        pid = request.getfixturevalue("plugin")[0]
    url = path.format(collection="notiz", id_=uuid7(), file_id=uuid7(), submission=uuid7(),
                      kind="plan", key="2027")
    sent = SENT.get((method, path), {})
    r = ask(client, OLE, method, slug, url, **sent)
    # `no_files`: Notizen nehmen keine an; das sagt der Server erst, wer das Plugin sieht
    assert r.status_code != 422 or r.json()["code"] == "no_files", r.text
    assert (r.status_code < 400 or r.json()["code"] != "plugin_not_found"), r.text
    execute(owner, "DELETE FROM plugin_consent WHERE plugin_id = :p", p=pid)
    execute(owner, "DELETE FROM plugin_subject WHERE plugin_id = :p", p=pid)
    restrict(owner, pid, MIA)
    for who in (OLE, ADA):
        assert code(ask(client, who, method, slug, url, **sent)) == (404, "plugin_not_found"), who


def test_widerruf_geht_solange_etwas_da_ist(client, owner, slug, plugin):  # noqa: F811
    """Wie bei einem abgeschalteten Plugin: Wer die Freigabe verliert, kann seine Zustimmung trotzdem zurücknehmen."""
    consent(owner, plugin[0], OLE)
    restrict(owner, plugin[0], MIA)
    entry = mine(client, OLE)[slug]
    assert (entry["enabled"], entry["possible"], len(entry["grants"])) == (False, [], 1)
    assert code(ask(client, OLE, "GET", slug, "consent")) == (404, "plugin_not_found")
    ok(ask(client, OLE, "DELETE", slug, "consent"))
    assert one(owner, "SELECT count(*) FROM plugin_consent WHERE plugin_id = :p", p=plugin[0])[0] == 0


def test_laufende_plugin_sitzung_endet(client, owner, slug, plugin, as_api):  # noqa: F811
    raw = handoff(slug, OLE)
    assert ask(client, raw, "GET", slug, "consent").status_code == 200
    restrict(owner, plugin[0], MIA)
    assert code(ask(client, raw, "GET", slug, "consent")) == (401, "invalid_session")


def test_einmal_code_nach_entzug(client, owner, slug, plugin):  # noqa: F811
    """Zwischen Tippen in der App und dem Öffnen im Browser entzogen"""
    url = ok(ask(client, OLE, "POST", slug, "open", json={"page": "start"}))["url"]
    restrict(owner, plugin[0], MIA)
    r = client.post(f"/api/v1/plugins/{slug}/session", json={"code": url.partition("#")[2]})
    assert code(r) == (404, "plugin_not_found")
    assert one(owner, "SELECT count(*) FROM plugin_session WHERE plugin_id = :p", p=plugin[0])[0] == 0


# ---------------------------------------------------------------- Commands, auch aus der Offline-Warteschlange


def left(owner, slug: str) -> tuple[int, ...]:  # noqa: F811
    """Datensätze (auch gelöschte), Ereignisse und Kennungen des Plugins"""
    return one(owner, """SELECT (SELECT count(*) FROM extension_record WHERE namespace = :s),
                                (SELECT count(*) FROM domain_event WHERE type LIKE 'Extension%'
                                   AND payload->>'namespace' = :s),
                                (SELECT count(*) FROM plugin_subject x JOIN plugin p ON p.id = x.plugin_id
                                 WHERE p.slug = :s)""", s=slug)[:]


def test_formular_und_knopf_ohne_freigabe(client, owner, slug, plugin):  # noqa: F811
    pid, _, token = plugin
    card = ok(api(client, token, "PUT", f"/ext/{slug}/ui.card/knopf", json=CARD))["id"]
    form = {"plugin": slug, "collection": "notiz", "id": str(uuid7()), "owner_type": "club", "data": {"text": "a"}}
    calls = [("ext.submit", form), ("ext.submit", {**form, "data": {"falsch": 1}}),
             ("ext.delete", {k: form[k] for k in ("plugin", "collection", "id")}),
             ("ext.action", {"record_id": card, "action": "los"})]
    restrict(owner, pid, MIA)
    before = left(owner, slug)
    for who in (OLE, ADA):
        for name, payload in calls:
            assert code(cmd(client, who, name, payload)) == (403, "plugin_forbidden"), (who, name)
    assert left(owner, slug) == before
    for name, payload in (calls[0], calls[3], calls[2]):
        accepted(cmd(client, MIA, name, payload))


def test_knopf_einer_integration_ohne_plugin_bleibt(client, owner, slug):  # noqa: F811
    """`ui.card` gibt es auch von Dienstkonten ohne Manifest; dort gibt es keine Freigabe."""
    aid, rid = uuid7(), uuid7()
    execute(owner, "INSERT INTO service_account (id, name) VALUES (:a, :n)", a=aid, n=slug)
    execute(owner, """INSERT INTO extension_record (id, account_id, namespace, type, key, owner_type, data)
                      VALUES (:i, :a, :n, 'ui.card', 'x', 'club', CAST(:d AS jsonb))""", i=rid, a=aid, n=slug,
            d='{"v": 1, "title": "x", "button": {"label": "Los", "action": "los"}}')
    try:
        accepted(cmd(client, OLE, "ext.action", {"record_id": str(rid), "action": "los"}))
        assert slug not in ok(client.get("/api/v1/plugins/off", headers=bearer(OLE)))["slugs"]
    finally:
        execute(owner, "DELETE FROM extension_record WHERE id = :i", i=rid)
        execute(owner, "DELETE FROM service_account WHERE id = :a", a=aid)


def test_app_blendet_karten_aus(client, owner, slug, plugin):  # noqa: F811
    def off(who: UUID) -> list[str]:
        return ok(client.get("/api/v1/plugins/off", headers=bearer(who)))["slugs"]

    assert slug not in off(OLE)
    restrict(owner, plugin[0], MIA)
    assert slug in off(OLE) and slug in off(ADA) and slug not in off(MIA)


# ---------------------------------------------------------------- Datenbank, Rollen, Benachrichtigungen


def test_rollen_zaehlen_nur_mit_freigabe(client, owner, ctx, slug, plugin):  # noqa: F811
    pid, _, token = plugin
    consent(owner, pid, MIA)
    consent(owner, pid, OLE)

    def holders() -> int:
        roles = {r["role"]: r for r in ok(api(client, token, "GET", "/plugin"))["roles"]}
        assert roles["club_admin"]["occupied"] is (not restricted)
        return len(roles["kasse"]["persons"])

    restricted = False
    assert registry.roles(ctx("keiner"), pid, OLE) == {"kasse"} and holders() == 2
    restrict(owner, pid, MIA)
    restricted = True
    c = ctx("keiner")
    assert [registry.roles(c, pid, m) for m in (MIA, OLE, ADA)] == [{"kasse"}, frozenset(), frozenset()]
    assert holders() == 1


def test_datensaetze_nur_mit_freigabe(owner, ctx, slug, plugin):  # noqa: F811
    """RLS, `cf_plugin_may` und Referenzmodell; der Dienst selbst arbeitet weiter."""
    pid, aid, _ = plugin
    add(owner, pid, "beleg", "member", OLE, OLE)
    count = text("SELECT count(*) FROM plugin_record WHERE plugin_id = :p")
    may = text("SELECT cf_plugin_may(:p, :c, :r, :t, :o, cf_member())")
    cases = [("notiz", r, "club", None) for r in ("read", "create", "write", "delete")]
    cases += [("beleg", r, "member", OLE) for r in ("read", "create", "write", "delete")]

    def compare() -> dict[UUID, tuple[int, int]]:
        with owner.connect() as o:
            vis = Visibility(Dataset.load(o))
        out = {}
        for m in (OLE, MIA, ADA):
            c = ctx({"app.member_id": str(m)})
            got = [c.execute(may, {"p": pid, "c": k, "r": r, "t": t, "o": o}).scalar() for k, r, t, o in cases]
            assert got == [vis.plugin_may(m, pid, k, r, t, o, m) for k, r, t, o in cases], m
            out[m] = (c.execute(count, {"p": pid}).scalar(), sum(got))
        return out

    before = compare()
    assert before[OLE] == (1, 8) and before[ADA][0] == 1  # die Probe unterscheidet
    restrict(owner, pid, MIA)
    after = compare()
    assert after[OLE] == after[ADA] == (0, 0) and after[MIA] == before[MIA]
    submit = text("SELECT cf_ext_submit(:p, 'notiz', :i, 'club', NULL, '{}', NULL, true)")
    assert ctx({"app.member_id": str(OLE)}).execute(submit, {"p": pid, "i": uuid7()}).scalar() == "forbidden"
    service = ctx({"app.integration_id": str(aid)})
    assert service.execute(submit, {"p": pid, "i": uuid7()}).scalar() == "ok"


def test_benachrichtigung_nur_an_personen_mit_freigabe(owner, slug, plugin):  # noqa: F811
    pid, aid, _ = plugin

    def receivers(account: UUID) -> set[UUID]:
        ev = SimpleNamespace(aggregate_id=account, payload={"audience": "club", "rudel_ids": [], "name": "x",
                                                            "title": "Probe"})
        with owner.connect() as c:
            return {n.member_id for n in integration_notice(Ctx(c, ev, datetime.now(UTC)))}

    assert {MIA, OLE, ADA} <= receivers(aid)
    restrict(owner, pid, MIA)
    assert receivers(aid) == {MIA}
    assert {MIA, OLE, ADA} <= receivers(uuid7())  # Dienstkonto ohne Plugin


@pytest.mark.parametrize("channel", ["push", "mail"])
def test_eingereihte_benachrichtigung_prueft_erneut(owner, slug, plugin, channel):  # noqa: F811
    """Ruhezeit und Wiederholung verzögern den Versand; inzwischen kann die Freigabe weg oder das Plugin aus sein."""
    pid, aid, _ = plugin
    ev = SimpleNamespace(aggregate_id=aid, payload={"audience": "club", "rudel_ids": [], "name": "x",
                                                    "title": "Probe"})
    now = datetime.now(UTC)
    with owner.connect() as c, c.begin() as tx:
        notes = [n for n in integration_notice(Ctx(c, ev, now)) if n.member_id in (MIA, OLE)]
        c.execute(text("INSERT INTO notification_pref (id, member_id, event_type, push, mail) "
                       "SELECT gen_random_uuid(), m, 'integration_notice', true, true "
                       "FROM unnest(CAST(:m AS uuid[])) m "
                       "ON CONFLICT (member_id, event_type) DO UPDATE SET push = true, mail = true"), {"m": [MIA, OLE]})
        deliver(c, uuid7(), BY_KEY["integration_notice"], notes, now, None)

        def reasons() -> dict[UUID, str | None]:
            rows = c.execute(text("SELECT * FROM notification_delivery WHERE plugin_id = :p AND channel = :c"),
                             {"p": pid, "c": channel}).all()
            return {d.member_id: _precheck(c, d, now) for d in rows}

        assert reasons() == {MIA: None, OLE: None}
        c.execute(text("DELETE FROM access_grant WHERE plugin_id = :p"), {"p": pid})
        c.execute(text("INSERT INTO access_grant (id, target, plugin_id, subject_type, member_id) "
                       "VALUES (:i, 'plugin', :p, 'member', :m)"), {"i": uuid7(), "p": pid, "m": MIA})
        assert reasons() == {MIA: None, OLE: "plugin_access"}
        for change in ("status = 'disabled'", "status = 'removing', slug = NULL"):  # entfernt wie in cf_plugin_remove
            c.execute(text(f"UPDATE plugin SET {change} WHERE id = :p"), {"p": pid})
            assert reasons() == {MIA: "plugin_off", OLE: "plugin_off"}
        tx.rollback()


# ---------------------------------------------------------------- Ohne Identität


def test_zugang_ohne_person_prueft_ohne_spur(client, owner, slug):  # noqa: F811
    pid, _ = insert(owner, example("kummerkasten", slug), [])
    restrict(owner, pid, MIA)
    mia, ole = token_for(MIA), token_for(OLE)  # legt je eine Sitzung an
    before = snapshot(owner)
    ok(ask(client, mia, "GET", slug, "access"))
    assert code(ask(client, ole, "GET", slug, "access")) == (404, "plugin_not_found")
    assert snapshot(owner) == before


def test_oeffentliche_seite_kennt_keine_person(client, owner, slug):  # noqa: F811
    pid, _ = insert(owner, example("kummerkasten", slug), [])
    restrict(owner, pid, MIA)
    token = ok(ask(client, MIA, "GET", slug, "access"))["token"]
    ok(ask(client, token, "GET", slug, "public", params={"page": "start"}))
    assert code(client.get(f"/api/v1/plugins/{slug}/public?page=start")) == (401, "access_required")


# ---------------------------------------------------------------- Seiten


def test_nur_sichtbare_seiten(client, owner, slug):  # noqa: F811
    """`pruefen` steht nur an einer Stelle für die Kasse, `start` an einer für alle, `frei` an keiner."""
    doc = example("auslagen", slug)
    doc["pages"].append({"id": "frei", "title": {"de": "Frei"}, "kind": "app", "path": "frei.html"})
    pid, _ = insert(owner, doc, [], roles=(("kasse", None, TOM),))
    for m in (MIA, TOM):
        consent(owner, pid, m)
    want = {MIA: ["start", "frei"], TOM: ["start", "pruefen", "frei"]}
    for who, seen in want.items():
        assert [p["id"] for p in listed(client, who)[slug]["pages"]] == seen
        for page in ("start", "pruefen", "frei", "fehlt"):
            for path in ("open", "token"):
                r = ask(client, who, "POST", slug, path, json={"page": page})
                assert (r.status_code == 200) is (page in seen), (who, page, path, r.text)
                if page not in seen:
                    assert code(r) == (404, "page_not_found")
    ok(ask(client, MIA, "POST", slug, "token"))  # ältere Apps nennen keine Seite


# ---------------------------------------------------------------- Verwaltung


def test_admin_ohne_freigabe_verwaltet_aber_nutzt_nicht(client, owner, slug):  # noqa: F811
    install(client, calendar(slug), access={**NOBODY, "member_ids": [str(MIA)]})
    entry = next(p for p in ok(admin_call(client, "GET"))["plugins"] if p["slug"] == slug)
    assert entry["access"] == {**NOBODY, "member_ids": [str(MIA)]}
    assert slug not in listed(client, ADA) and slug in listed(client, MIA)
    assert code(ask(client, ADA, "GET", slug, "consent")) == (404, "plugin_not_found")
    ok(admin_call(client, "GET", f"/{slug}/settings"))
    # niemand: auch dann kommt der Admin noch heran und kann es zurücknehmen
    ok(admin_call(client, "PATCH", f"/{slug}", json={"access": NOBODY}))
    assert slug not in listed(client, MIA)
    ok(admin_call(client, "PATCH", f"/{slug}", json={"access": EVERYONE}))
    assert slug in listed(client, ADA) and slug in listed(client, MIA)
    with owner.connect() as c:
        log = c.execute(text("SELECT action FROM audit_log WHERE note = :s AND action IN "
                             "('access.set', 'plugin.update')"), {"s": slug}).scalars().all()
    assert log == ["access.set"] * 4  # Installation, Freigabe und zwei Änderungen, jede genau einmal


def test_freigabe_ohne_angabe_bleibt(client, slug):  # noqa: F811
    install(client, calendar(slug), access={**NOBODY, "club_admins": True})
    ok(admin_call(client, "PATCH", f"/{slug}", json={"connect_hosts": []}))
    entry = next(p for p in ok(admin_call(client, "GET"))["plugins"] if p["slug"] == slug)
    assert entry["access"] == {**NOBODY, "club_admins": True}


def test_oeffentlich_und_beschraenkt_schliessen_sich_aus(client, slug):  # noqa: F811
    doc = example("kummerkasten", slug)
    doc.pop("service", None)
    doc["settings"], doc["scopes"] = [], []
    ok(upload_zip(client, doc, pages(doc)), 201)
    ok(admin_call(client, "POST", f"/{slug}/approve", json={"scopes": [], "groups_bound": False}))
    some = {**NOBODY, "member_ids": [str(MIA)]}

    def patch(**body):
        return admin_call(client, "PATCH", f"/{slug}", json=body)

    assert code(patch(public=True, access=some)) == (422, "public_restricted")
    ok(patch(public=True))
    assert code(patch(access=some)) == (422, "public_restricted")
    ok(patch(public=False, access=some))
    assert code(patch(public=True)) == (422, "public_restricted")
    ok(patch(public=True, access=EVERYONE))
    ok(upload_zip(client, {**doc, "version": "1.1.0", "connect_hosts": ["neu.example.org"]}, pages(doc)), 201)
    r = admin_call(client, "POST", f"/{slug}/approve", json={
        "scopes": [], "connect_hosts": ["neu.example.org"], "access": some})
    assert code(r) == (422, "public_restricted")


def count(client, who: UUID, access: dict):
    return client.post("/api/v1/admin/access/count", json=access, headers=bearer(who))


def test_wie_viele_eine_auswahl_umfasst(client, owner):
    """Für die Warnung unter zehn Personen, vor dem Speichern; nichts davon bleibt."""
    before = one(owner, "SELECT count(*), md5(string_agg(g::text, '' ORDER BY id)) FROM access_grant g")[:]
    active = one(owner, """SELECT count(*), count(*) FILTER (WHERE is_club_admin) FROM member WHERE status = 'active'
                             AND app_blocked_at IS NULL AND app_deletion_at IS NULL""")[:]
    assert ok(count(client, ADA, EVERYONE)) == {"people": active[0]}
    assert ok(count(client, ADA, {**NOBODY, "club_admins": True})) == {"people": active[1]}
    assert ok(count(client, ADA, {**NOBODY, "club_admins": True, "member_ids": [str(ADA), str(MIA)]})) == {
        "people": active[1] + 1}
    assert ok(count(client, ADA, NOBODY)) == {"people": 0}
    assert code(count(client, MIA, NOBODY)) == (403, "forbidden")
    assert one(owner, "SELECT count(*), md5(string_agg(g::text, '' ORDER BY id)) FROM access_grant g")[:] == before


def test_vereinsrolle_nennt_vorher_was_daran_haengt(client, owner, slug, plugin):  # noqa: F811
    rid = str(uuid7())
    accepted(cmd(client, ADA, "club_role.create", {"id": rid, "name": f"Pytest {rid}"}))

    def uses(who: UUID = ADA):
        return client.get(f"/api/v1/admin/club-roles/{rid}/access", headers=bearer(who))

    try:
        assert ok(uses()) == {"plugins": [], "personal": [], "apps": []}
        for target, p in (("plugin", plugin[0]), ("personal:write", None), ("personal:read", None)):
            execute(owner, """INSERT INTO access_grant (id, target, plugin_id, subject_type, club_role)
                              VALUES (gen_random_uuid(), :t, :p, 'club_role', :r)""", t=target, p=p, r=rid)
        got = ok(uses())
        assert [p["slug"] for p in got["plugins"]] == [slug] and got["plugins"][0]["name"]["de"]
        assert got["personal"] == ["personal:read", "personal:write"]
        assert code(uses(MIA)) == (403, "forbidden")
    finally:
        execute(owner, "DELETE FROM club_role WHERE id = :r", r=rid)
