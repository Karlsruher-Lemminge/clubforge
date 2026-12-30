"""Google Meet anlegen (F-EVT-19, Stufe 2): ein verbundenes Google-Konto des Vereins, daraus Links für Termine.

- Ein Vereins-Admin verbindet das Konto einmal im Browser (Code-Flow mit PKCE). Verlangt wird nur
  `meetings.space.created`: Räume anlegen und die selbst angelegten sehen. Kein Zugriff auf Kalender, Mail oder fremde
  Treffen, keine Rechte über die ganze Domain.
- Client-Geheimnis und Refresh-Token liegen verschlüsselt in `meet_account` (eine Zeile), lesbar nur für Vereins-Admins
  und über `cf_meet_credentials` für Personen, die Termine anlegen dürfen. Heraus geht nur der fertige Link.
- Räume entstehen mit `accessType: OPEN`: Das Konto des Vereins sitzt in keinem Treffen und könnte niemanden
  hereinlassen, Mitglieder mit privatem Google-Konto oder ohne Konto stünden sonst vor der Tür.
- Wer für den Termin verantwortlich ist, wird Co-Host; das gleicht der Worker ab (`meet_cohosts.py`).
- Google wird nie innerhalb einer Datenbank-Transaktion gerufen.
"""

import logging
from uuid import UUID

import httpx
from fastapi import APIRouter, Request, Response
from sqlalchemy import Connection, text

from . import google_account, meeting
from .auth import CurrentPrincipal
from .db import tx
from .errors import Problem
from .google_account import GOOGLE, REVOKE_URL, TOKEN_URL, ConnectIn, Refused  # noqa: F401 (Co-Hosts, Tests)
from .ids import uuid7

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1")

SPACES_URL = "https://meet.googleapis.com/v2/spaces"
SCOPE = "https://www.googleapis.com/auth/meetings.space.created"
PER_DAY = 20  # je Person: genug für jeden Verein, zu wenig, um das Konto bei Google zu sperren


# Was die Person liest; den Grund von Google sieht nur die Verwaltung (`last_error`)
MESSAGES = {
    "meet_disconnected": "Die Verbindung zu Google gilt nicht mehr. Ein Vereins-Admin kann sie erneuern; bis dahin "
                         "kannst du einen Link einfügen.",
    "meet_refused": "Google hat das Treffen abgelehnt. Den Grund sehen Vereins-Admins unter „Videotreffen“; bis dahin "
                    "kannst du einen Link einfügen."}


def http() -> httpx.Client:
    return httpx.Client(timeout=15, trust_env=False, follow_redirects=False)


link = google_account.GoogleAccount("meet", "Google Meet", SCOPE, "/admin/video-meetings", lambda: http())
ACCOUNT, COOKIE = link.id, link.cookie
redirect_uri, call = link.redirect_uri, link.call
_reason, _tokens, _enc = google_account.reason, link.tokens, link.enc


# ---------------------------------------------------------------- Verwaltung


@router.get("/admin/meet")
def status(p: CurrentPrincipal) -> dict:
    """Stand für die Verwaltung; Geheimnisse gibt es nie zurück"""
    with tx(p.member_id) as conn:
        google_account.require_admin(conn, p.member_id)
        a, login = link.row(conn), link.login_client(conn)
        failed = conn.execute(text("""SELECT DISTINCT ON (c.member_id) m.display_name AS name, c.email, c.error
                                      FROM meet_cohost c JOIN member m ON m.id = c.member_id
                                      WHERE c.error IS NOT NULL ORDER BY c.member_id, c.tried_at DESC
                                      LIMIT 50""")).mappings().all()
    return {"connected": bool(a), "email": a.email if a else None, "last_error": a.last_error if a else None,
            "connected_at": a.connected_at if a else None, "login_client": bool(login),
            "redirect_uri": redirect_uri(), "cohost_errors": sorted(map(dict, failed), key=lambda x: x["name"])}


@router.post("/admin/meet/connect")
def connect(body: ConnectIn, p: CurrentPrincipal) -> Response:
    return link.connect(body, p.member_id)


@router.get("/meet/callback")
def callback(request: Request, code: str = "", state: str = "", error: str = "") -> Response:
    return link.callback(request, code, state, error)


@router.delete("/admin/meet", status_code=204)
def disconnect(p: CurrentPrincipal) -> Response:
    """Schon angelegte Treffen bleiben gültig."""
    return link.disconnect(p.member_id)


# ---------------------------------------------------------------- Räume


def _credentials(conn: Connection):
    """Zugang, wenn die Person Termine anlegen darf und ein Konto verbunden ist (prüft die Funktion selbst)"""
    return conn.execute(text("SELECT * FROM cf_meet_credentials()")).one_or_none()


@router.get("/meet")
def available(p: CurrentPrincipal) -> dict:
    """Ob das Formular „Google Meet erstellen“ anbietet"""
    with tx(p.member_id) as conn:
        return {"available": _credentials(conn) is not None}


@router.post("/meet", status_code=201)
def create(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        a = _credentials(conn)
        if a is None:
            raise Problem(403, "meet_unavailable", "Google Meet ist nicht verbunden, oder du darfst keine Termine "
                                                   "anlegen")
        # Erst zählen, dann Google rufen: Gleichzeitige Anfragen kämen sonst am Limit vorbei
        conn.execute(text("SELECT pg_advisory_xact_lock(hashtext('meet_space'), hashtext(:m))"),
                     {"m": str(p.member_id)})
        n = conn.execute(text("""SELECT count(*) FROM meet_space WHERE member_id = :m
                                 AND created_at > now() - interval '1 day'"""), {"m": p.member_id}).scalar_one()
        if n >= PER_DAY:
            raise Problem(429, "meet_limit", "Heute hast du schon viele Treffen erstellt, bitte morgen wieder")
        conn.execute(text("INSERT INTO meet_space (id, member_id) VALUES (:i, :m)"), {"i": uuid7(), "m": p.member_id})
    try:
        out = {"url": _space(a)}
    except Refused as e:
        _note(p.member_id, e.reason)
        raise Problem(502, e.code, MESSAGES[e.code]) from None
    except (httpx.HTTPError, ValueError, KeyError):
        log.warning("Google Meet nicht erreichbar", exc_info=True)
        raise Problem(502, "meet_unreachable", "Google antwortet gerade nicht. Bitte noch einmal versuchen oder "
                                               "einen Link einfügen.") from None
    if a.last_error:
        _note(p.member_id, None)
    return out


def _note(member_id: UUID, error: str | None) -> None:
    with tx(member_id) as conn:
        conn.execute(text("SELECT cf_meet_note(:e)"), {"e": error and error[:300]})


def _space(a) -> str:
    with http() as h:
        r = call(h, a, "POST", SPACES_URL, json={"config": {"accessType": "OPEN", "entryPointAccess": "ALL"}})
    if r.status_code != 200:
        raise Refused("meet_refused", _reason(r))
    url = r.json()["meetingUri"]
    if meeting.service(url) != "Google Meet" or not meeting.valid_url(url):
        raise Refused("meet_refused", "Google nannte keinen Link zum Treffen")
    return url
