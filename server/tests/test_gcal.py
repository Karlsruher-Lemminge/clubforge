"""Google-Kalender-Abgleich (SPEC.md F-CAL-02, § 8.3) gegen eine nachgebaute Google-API im Testprozess.

Die gespeicherte Konfiguration bleibt in allen Tests abgeschaltet: so arbeitet der Worker des Stacks nichts ab und
spricht nie mit Google. Abgeglichen wird im Testprozess mit eigener Konfiguration und eigenem Client (`gcal_once`
mit `cfg`, `client`, `only`).
"""

import json
import threading
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from urllib.parse import parse_qs, unquote, urlsplit
from uuid import UUID

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from sqlalchemy import text

from clubforge import gcal
from clubforge.ids import stable, uuid7

from .conftest import PERSONAS, token_for

ADA, TOM, MIA = PERSONAS["ada"], PERSONAS["tom"], PERSONAS["mia"]
STARTED = datetime.now(UTC)
EVENTS: list[UUID] = []
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                        serialization.NoEncryption()).decode()
SA = {"type": "service_account", "client_email": "kalender@verein-fiktiv.iam.gserviceaccount.com",
      "private_key": PEM, "private_key_id": "k1", "token_uri": "https://oauth2.googleapis.com/token"}


class FakeGoogle:
    """Token-Endpunkt (prüft das JWT) und Calendar-API v3 im Speicher. `fail[calendar] = Status` erzwingt Fehler."""

    def __init__(self) -> None:
        self.events: dict[str, dict[str, dict]] = {}
        self.calls: list[tuple[str, str, dict | None]] = []
        self.tokens: set[str] = set()
        self.fail: dict[str, int] = {}
        self.issued = 0
        self.token_requests = 0
        self.token_status = 200  # anderer Wert: Token-Endpunkt antwortet mit diesem Fehler
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def _send(self, status: int, body: dict | None = None) -> None:
                raw = json.dumps(body or {}).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def _handle(self, method: str) -> None:
                raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                path = urlsplit(self.path).path
                if path == "/token":
                    outer.token_requests += 1
                    if outer.token_status != 200:
                        return self._send(outer.token_status, {"error": "backend_error"})
                    form = {k: v[0] for k, v in parse_qs(raw.decode()).items()}
                    claims = jwt.decode(form["assertion"], KEY.public_key(), algorithms=["RS256"],
                                        audience=outer.url + "/token")
                    assert claims["iss"] == SA["client_email"] and claims["scope"] == gcal.SCOPE
                    assert form["grant_type"] == "urn:ietf:params:oauth:grant-type:jwt-bearer"
                    outer.issued += 1
                    tok = f"ya29.fake-{outer.issued}"
                    outer.tokens.add(tok)
                    return self._send(200, {"access_token": tok, "expires_in": 3600, "token_type": "Bearer"})
                if self.headers.get("Authorization", "").removeprefix("Bearer ") not in outer.tokens:
                    return self._send(401, {"error": "unauthenticated"})
                body = json.loads(raw) if raw else None
                parts = path.strip("/").split("/")  # calendars/<id>/events[/<eid>]
                cal, eid = unquote(parts[1]), (parts[3] if len(parts) > 3 else None)
                outer.calls.append((method, cal, body))
                if cal in outer.fail:
                    return self._send(outer.fail[cal], {"error": "kaputt"})
                store = outer.events.setdefault(cal, {})
                if method == "POST":
                    if body["id"] in store:
                        return self._send(409, {"error": "duplicate"})
                    store[body["id"]] = body
                    return self._send(200, body)
                if method == "PUT":
                    if eid not in store:
                        return self._send(404, {"error": "notFound"})
                    store[eid] = {**body, "id": eid}
                    return self._send(200, store[eid])
                if method == "DELETE":
                    return self._send(204 if store.pop(eid, None) else 410)
                return self._send(405)

            def do_POST(self):  # noqa: N802
                self._handle("POST")

            def do_PUT(self):  # noqa: N802
                self._handle("PUT")

            def do_DELETE(self):  # noqa: N802
                self._handle("DELETE")

            def log_message(self, *a):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def client(self) -> gcal.Client:
        return gcal.Client(gcal.parse_service_account(json.dumps(SA)), token_url=self.url + "/token",
                           api_base=self.url)


@pytest.fixture(scope="module")
def google():
    g = FakeGoogle()
    yield g
    g.server.shutdown()


@pytest.fixture(scope="module")
def open_rudel(owner) -> tuple[UUID, UUID]:
    """Ein offenes Rudel mit Abteilung: (Rudel, Abteilung)."""
    with owner.connect() as c:
        r = c.execute(text("""SELECT id, department_id FROM rudel WHERE visibility = 'open' AND kind = 'normal'
                              AND archived_at IS NULL AND department_id IS NOT NULL ORDER BY id LIMIT 1""")).one()
    return r.id, r.department_id


def set_modules(owner, value: dict | None) -> None:
    """Schalter der Verwaltung (`club_setting` „modules“) direkt setzen; None = kein Wert, es gilt der Startwert."""
    with owner.begin() as c:
        c.execute(text("DELETE FROM club_setting WHERE key = 'modules'"))
        if value is not None:
            c.execute(text("INSERT INTO club_setting (id, key, value) VALUES (:id, 'modules', CAST(:v AS jsonb))"),
                      {"id": stable("club_setting", "modules"), "v": json.dumps(value)})


@pytest.fixture(scope="module", autouse=True)
def _module_on(owner):
    """Das Modul `gcal` ist standardmäßig aus; für diese Tests an, danach wieder der vorherige Stand."""
    with owner.connect() as c:
        before = c.execute(text("SELECT value FROM club_setting WHERE key = 'modules'")).scalar()
    set_modules(owner, {**(before or {}), "gcal": True})
    yield
    set_modules(owner, before)


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        occs = list(c.execute(text("SELECT id FROM occurrence WHERE event_id = ANY(:e)"), {"e": EVENTS}).scalars())
        p = {"e": EVENTS, "o": occs, "s": STARTED}
        for sql in ("DELETE FROM gcal_mapping", "DELETE FROM gcal_queue", "DELETE FROM gcal_target",
                    "DELETE FROM gcal_config",
                    "DELETE FROM commitment WHERE occurrence_id = ANY(:o)",
                    "DELETE FROM occurrence_stats WHERE id = ANY(:o)", "DELETE FROM occurrence WHERE id = ANY(:o)",
                    "DELETE FROM event_rudel WHERE event_id = ANY(:e)", "DELETE FROM event WHERE id = ANY(:e)",
                    "DELETE FROM audit_log WHERE action LIKE 'gcal.%' AND at >= :s"):
            c.execute(text(sql), p)


def event(owner, rudel: UUID | None, visibility: str = "rudel", title: str = "Pytest-Kalender Training",
          all_day: bool = False) -> UUID:
    eid, oid = uuid7(), uuid7()
    EVENTS.append(eid)
    start = datetime.now(UTC).replace(microsecond=0, second=0) + timedelta(days=4)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, description, location, local_start, duration_min, visibility,
                                             all_day, created_by)
                          VALUES (:e, :t, 'Bitte Badekappe mitbringen.', 'Hallenbad (fiktiv)', :s, 90, :v, :ad,
                                  :tom)"""),
                  {"e": eid, "t": title, "s": start.replace(tzinfo=None), "v": visibility, "ad": all_day, "tom": TOM})
        if rudel:
            c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                      {"i": uuid7(), "e": eid, "r": rudel})
        c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at, in_window)
                          VALUES (:o, :e, :d, :s, :end, true)"""),
                  {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(minutes=90)})
    return oid


def cfg(**kw) -> gcal.Config:
    return gcal.Config(enabled=True, sa=gcal.parse_service_account(json.dumps(SA)),
                       default_calendar_id=kw.pop("default", "verein@group.calendar.google.com"), **kw)


def run(owner, google: FakeGoogle, c: gcal.Config, *occs: UUID) -> int:
    with owner.begin() as conn:
        gcal.enqueue(conn, list(occs))
    client = google.client()
    try:
        return gcal.gcal_once(client=client, cfg=c, only=list(occs))
    finally:
        client.close()


def mappings(owner, occ: UUID) -> dict[str, str]:
    with owner.connect() as c:
        return dict(c.execute(text("SELECT calendar_id, google_event_id FROM gcal_mapping WHERE occurrence_id = :o"),
                              {"o": occ}).all())


# ---------------------------------------------------------------- Ziele und Inhalt


def test_targets():
    r1, r2, r3, dep = uuid7(), uuid7(), uuid7(), uuid7()
    c = cfg(by_rudel={r1: "rudel@x"}, by_department={dep: "abteilung@x"})
    assert gcal.resolve_targets("club", [], c) == {"verein@group.calendar.google.com"}
    assert gcal.resolve_targets("rudel", [(r1, "open", dep)], c) == {"rudel@x"}
    assert gcal.resolve_targets("rudel", [(r2, "open", dep)], c) == {"abteilung@x"}
    # Rudel-Termine nur in ausdrücklich zugeordnete Kalender, nie automatisch in den gemeinsamen
    assert gcal.resolve_targets("rudel", [(r3, "open", None)], c) == set()
    assert gcal.resolve_targets("rudel", [(r3, "open", uuid7())], c) == set()
    assert gcal.resolve_targets("rudel", [(r1, "request", dep), (r2, "private", dep)], c) == set()  # nur offene
    assert gcal.resolve_targets("rudel", [(r1, "open", dep), (r2, "open", dep)], c) == {"rudel@x", "abteilung@x"}
    assert gcal.resolve_targets("private", [(r1, "open", dep)], c) == set()
    assert gcal.resolve_targets("club", [], cfg(default=None)) == set()


def test_service_account_validation():
    assert gcal.parse_service_account(json.dumps(SA))["client_email"] == SA["client_email"]
    bad_values = ("kein json", "[]", json.dumps({**SA, "type": "authorized_user"}),
                  json.dumps({**SA, "private_key": "x"}))
    for bad in bad_values:
        with pytest.raises(ValueError):
            gcal.parse_service_account(bad)


def test_payload_without_names(owner, open_rudel):
    occ = event(owner, open_rudel[0])
    with owner.begin() as c:
        c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                          VALUES (:i, :o, :m, 'going', :m)"""), {"i": uuid7(), "o": occ, "m": MIA})
        o = c.execute(text("""SELECT o.id, o.start_at, o.end_at, o.cancelled_at, o.cancel_reason, e.title,
                                     e.description, e.location, e.meeting, e.all_day, e.tzid
                              FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = :o"""), {"o": occ}).one()
        names = [r[0] for r in c.execute(text("SELECT display_name FROM member WHERE id = ANY(:m)"), {"m": [MIA, TOM]})]
    body = gcal.payload(o)
    assert body["summary"] == "Pytest-Kalender Training" and body["location"] == "Hallenbad (fiktiv)"
    assert body["start"]["timeZone"] == "Europe/Berlin" and f"/termin/{occ}" in body["description"]
    assert gcal.NOTICE in body["description"]
    assert not any(n in json.dumps(body) for n in names)  # keine Teilnehmernamen (AK3)
    cancelled = gcal.payload(SimpleNamespace(**{**o._asdict(), "cancelled_at": datetime.now(UTC),
                                                "cancel_reason": "Halle gesperrt"}))
    assert cancelled["summary"].startswith("ABGESAGT: ") and "Halle gesperrt" in cancelled["description"]
    allday = gcal.payload(SimpleNamespace(**{**o._asdict(), "all_day": True}))
    assert set(allday["start"]) == {"date"} and allday["end"]["date"] > allday["start"]["date"]


# ---------------------------------------------------------------- Abgleich


def test_create_update_move_cancel_delete(owner, google, open_rudel):
    rudel, dep = open_rudel
    occ = event(owner, rudel)
    c = cfg(by_department={dep: "abteilung@group.calendar.google.com"})
    assert run(owner, google, c, occ) == 1
    assert mappings(owner, occ) == {"abteilung@group.calendar.google.com": occ.hex}
    assert google.events["abteilung@group.calendar.google.com"][occ.hex]["summary"] == "Pytest-Kalender Training"
    n = len(google.calls)
    run(owner, google, c, occ)
    assert len(google.calls) == n  # unverändert: kein Aufruf

    # eigener Kalender für das Rudel: dort anlegen, in der Abteilung löschen
    c.by_rudel[rudel] = "rudel@group.calendar.google.com"
    run(owner, google, c, occ)
    assert set(mappings(owner, occ)) == {"rudel@group.calendar.google.com"}
    assert occ.hex not in google.events["abteilung@group.calendar.google.com"]

    # abgesagt: bleibt mit Präfix
    with owner.begin() as conn:
        conn.execute(text("UPDATE occurrence SET cancelled_at = now(), cancel_reason = 'Halle gesperrt' WHERE id = :o"),
                     {"o": occ})
    run(owner, google, c, occ)
    assert google.events["rudel@group.calendar.google.com"][occ.hex]["summary"].startswith("ABGESAGT: ")

    # privat geworden: aus Google entfernt
    with owner.begin() as conn:
        conn.execute(text("UPDATE event SET visibility = 'private' WHERE id = (SELECT event_id FROM occurrence "
                          "WHERE id = :o)"), {"o": occ})
    run(owner, google, c, occ)
    assert mappings(owner, occ) == {} and occ.hex not in google.events["rudel@group.calendar.google.com"]

    # gelöscht: ebenso (Zuordnung ohne Termin)
    occ2 = event(owner, rudel, title="Pytest-Kalender Löschen")
    run(owner, google, c, occ2)
    with owner.begin() as conn:
        conn.execute(text("DELETE FROM occurrence_stats WHERE id = :o"), {"o": occ2})
        conn.execute(text("DELETE FROM occurrence WHERE id = :o"), {"o": occ2})
    run(owner, google, c, occ2)
    assert mappings(owner, occ2) == {} and occ2.hex not in google.events["rudel@group.calendar.google.com"]


def test_private_and_request_rudel_never_go_out(owner, google):
    with owner.connect() as conn:
        private = conn.execute(text("SELECT id FROM rudel WHERE visibility = 'private' LIMIT 1")).scalar_one()
        request = conn.execute(text("SELECT id FROM rudel WHERE visibility = 'request' LIMIT 1")).scalar_one()
    occs = [event(owner, private), event(owner, request), event(owner, None, visibility="private")]
    n = len(google.calls)
    run(owner, google, cfg(), *occs)
    assert len(google.calls) == n and all(mappings(owner, o) == {} for o in occs)
    club = event(owner, None, visibility="club", title="Pytest-Kalender Vereinsfest")
    run(owner, google, cfg(), club)
    assert mappings(owner, club) == {"verein@group.calendar.google.com": club.hex}


def test_existing_google_event_is_replaced_and_full_sync_rewrites(owner, google, open_rudel):
    occ = event(owner, None, visibility="club", title="Pytest-Kalender Vorhanden")
    google.events.setdefault("verein@group.calendar.google.com", {})[occ.hex] = {"summary": "von Hand"}
    run(owner, google, cfg(), occ)  # POST → 409 → PUT
    assert google.events["verein@group.calendar.google.com"][occ.hex]["summary"] == "Pytest-Kalender Vorhanden"
    # Änderung in Google von Hand; der tägliche volle Abgleich schreibt sie zurück (AK4)
    google.events["verein@group.calendar.google.com"][occ.hex]["summary"] = "von Hand geändert"
    run(owner, google, cfg(), occ)
    assert google.events["verein@group.calendar.google.com"][occ.hex]["summary"] == "von Hand geändert"
    with owner.begin() as conn:
        gcal.resync_all(conn, rewrite=True)
    run(owner, google, cfg(), occ)
    assert google.events["verein@group.calendar.google.com"][occ.hex]["summary"] == "Pytest-Kalender Vorhanden"


def test_errors_are_retried_with_backoff(owner, google):
    with owner.begin() as conn:
        conn.execute(text("INSERT INTO gcal_config (id, enabled) VALUES (:i, false) ON CONFLICT (id) DO NOTHING"),
                     {"i": gcal.CONFIG_ID})
    occ = event(owner, None, visibility="club", title="Pytest-Kalender Fehler")
    google.fail["kaputt@group.calendar.google.com"] = 500
    run(owner, google, cfg(default="kaputt@group.calendar.google.com"), occ)
    with owner.connect() as conn:
        q = conn.execute(text("SELECT attempts, last_error, not_before FROM gcal_queue WHERE id = :o"),
                         {"o": occ}).one()
        err = conn.execute(text("SELECT last_error FROM gcal_config WHERE id = :i"), {"i": gcal.CONFIG_ID}).scalar()
    assert q.attempts == 1 and "HTTP 500" in q.last_error and q.not_before > datetime.now(UTC)
    assert "HTTP 500" in err
    google.fail.clear()


def test_expired_token_is_renewed(google):
    client = google.client()
    try:
        first = client.token()
        google.tokens.discard(first)  # bei Google widerrufen
        r = client._call("DELETE", "/calendars/x/events/nicht-da")
        assert r.status_code == 410 and client.token() != first
    finally:
        client.close()


def test_consumer_only_when_enabled(owner, open_rudel):
    occ = event(owner, open_rudel[0], title="Pytest-Kalender Consumer")
    ev = SimpleNamespace(id=uuid7(), type="OccurrenceCancelled", aggregate_type="occurrence", aggregate_id=occ,
                         actor_id=TOM, payload={})
    with owner.connect() as c:
        tx = c.begin()
        c.execute(text("DELETE FROM gcal_queue WHERE id = :o"), {"o": occ})
        gcal.consume(c, ev)  # nicht eingerichtet: nichts
        assert not c.execute(text("SELECT 1 FROM gcal_queue WHERE id = :o"), {"o": occ}).first()
        c.execute(text("""INSERT INTO gcal_config (id, enabled, service_account_enc) VALUES (:i, true, 'x')
                          ON CONFLICT (id) DO UPDATE SET enabled = true, service_account_enc = 'x'"""),
                  {"i": gcal.CONFIG_ID})
        gcal.consume(c, ev)
        event_id = c.execute(text("SELECT event_id FROM occurrence WHERE id = :o"), {"o": occ}).scalar()
        gcal.consume(c, SimpleNamespace(**{**vars(ev), "type": "EventUpdated", "aggregate_id": event_id}))
        assert c.execute(text("SELECT count(*) FROM gcal_queue WHERE id = :o"), {"o": occ}).scalar() == 1
        tx.rollback()  # eingeschaltet nur in dieser Transaktion: der Worker sieht es nie


# ---------------------------------------------------------------- Verwaltung


def admin(client, method: str, path: str = "", who: UUID = ADA, **kw):
    return client.request(method, f"/api/v1/admin/gcal{path}", headers={"Authorization": f"Bearer {token_for(who)}"},
                          **kw)


def test_admin_only_and_key_never_returned(client, owner, open_rudel):
    assert admin(client, "GET", who=TOM).status_code == 403
    assert admin(client, "PUT", who=TOM, json={"enabled": False}).status_code == 403
    r = admin(client, "PUT", json={"service_account": "kein json"})
    assert (r.status_code, r.json()["code"]) == (422, "invalid_service_account")
    with owner.begin() as c:
        c.execute(text("DELETE FROM gcal_config"))
    r = admin(client, "PUT", json={"enabled": True})
    assert r.status_code == 422  # ohne Schlüssel nicht einschaltbar
    r = admin(client, "PUT", json={"service_account": json.dumps(SA), "default_calendar_id": "verein@x"})
    assert r.status_code == 200 and r.json() == {"enabled": False, "client_email": SA["client_email"]}
    body = admin(client, "GET").json()
    assert body["configured"] and not body["enabled"] and body["client_email"] == SA["client_email"]
    assert "PRIVATE KEY" not in json.dumps(body)
    with owner.connect() as c:
        enc = c.execute(text("SELECT service_account_enc FROM gcal_config")).scalar()
        logged = c.execute(text("SELECT after::text FROM audit_log WHERE action = 'gcal.config' ORDER BY at DESC "
                                "LIMIT 1")).scalar()
    assert "PRIVATE KEY" not in enc and "PRIVATE KEY" not in logged
    rudel, dep = open_rudel
    r = admin(client, "POST", "/targets", json={"rudel_id": str(rudel), "calendar_id": "rudel@x"})
    assert r.status_code == 201
    assert admin(client, "POST", "/targets", json={"department_id": str(dep), "rudel_id": str(rudel),
                                                   "calendar_id": "x@x"}).status_code == 422
    r2 = admin(client, "POST", "/targets", json={"department_id": str(dep), "calendar_id": "abt@x"})
    assert r2.status_code == 201
    targets = admin(client, "GET").json()["targets"]
    assert {(t["kind"], t["calendar_id"]) for t in targets} == {("rudel", "rudel@x"), ("department", "abt@x")}
    assert admin(client, "DELETE", f"/targets/{r.json()['id']}").status_code == 200
    assert admin(client, "POST", "/resync").status_code == 202
    with owner.connect() as c:
        assert c.execute(text("SELECT last_full_sync_at FROM gcal_config")).scalar() is None
        actions = {a for (a,) in c.execute(text("SELECT action FROM audit_log WHERE action LIKE 'gcal.%' AND at >= :s"),
                                           {"s": STARTED})}
    assert {"gcal.config", "gcal.target.set", "gcal.target.delete", "gcal.resync"} <= actions
    assert stable("gcal_target", "rudel_id", rudel) != stable("gcal_target", "department_id", dep)


# ---------------------------------------------------------------- Nacharbeiten aus dem Review


def test_removed_targets_are_deleted_outside_the_window(owner, google):
    """Erst das Ziel bestimmen, dann Wegfallendes immer löschen; nur Anlegen/Ändern ist auf das Fenster beschränkt."""
    occ = event(owner, None, visibility="club", title="Pytest-Kalender Alt")
    run(owner, google, cfg(), occ)
    assert mappings(owner, occ)
    with owner.begin() as conn:
        conn.execute(text("UPDATE occurrence SET in_window = false WHERE id = :o"), {"o": occ})
        conn.execute(text("UPDATE event SET visibility = 'private' WHERE id = (SELECT event_id FROM occurrence "
                          "WHERE id = :o)"), {"o": occ})
    run(owner, google, cfg(), occ)
    assert mappings(owner, occ) == {} and occ.hex not in google.events["verein@group.calendar.google.com"]
    fresh = event(owner, None, visibility="club", title="Pytest-Kalender Außerhalb")
    with owner.begin() as conn:
        conn.execute(text("UPDATE occurrence SET in_window = false WHERE id = :o"), {"o": fresh})
    n = len(google.calls)
    run(owner, google, cfg(), fresh)
    assert len(google.calls) == n and mappings(owner, fresh) == {}  # außerhalb: nicht neu anlegen


def test_unavailable_google_stops_the_batch_and_backs_off_the_queue(owner, google):
    occs = [event(owner, None, visibility="club", title=f"Pytest-Kalender Netz {i}") for i in range(3)]
    google.token_status = 503
    try:
        run(owner, google, cfg(), *occs)
    finally:
        google.token_status = 200
    with owner.connect() as conn:
        q = conn.execute(text("SELECT id, not_before, last_error FROM gcal_queue WHERE id = ANY(:o)"),
                         {"o": occs}).all()
    assert len(q) == 3 and all(r.not_before > datetime.now(UTC) + timedelta(seconds=50) for r in q)
    assert sum(1 for r in q if r.last_error) >= 1


def test_unavailable_google_tries_only_once(owner, google):
    occs = [event(owner, None, visibility="club", title=f"Pytest-Kalender Einmal {i}") for i in range(3)]
    before = google.token_requests
    google.token_status = 503
    try:
        run(owner, google, cfg(), *occs)
    finally:
        google.token_status = 200
    assert google.token_requests - before == 1  # erster Fehler bricht den Durchlauf ab


def _sync_with(owner, google, occ: UUID, upsert) -> None:
    """Ein Durchlauf, bei dem `upsert(senden)` um den Aufruf bei Google herum etwas tut."""

    class Between(gcal.Client):
        def upsert(self, *a, **kw):
            upsert(lambda: gcal.Client.upsert(self, *a, **kw))

    with owner.begin() as conn:
        gcal.enqueue(conn, [occ])
    client = Between(gcal.parse_service_account(json.dumps(SA)), token_url=google.url + "/token",
                     api_base=google.url)
    try:
        gcal.gcal_once(client=client, cfg=cfg(), only=[occ])
    finally:
        client.close()


def _make_private(owner, occ: UUID) -> None:
    with owner.begin() as conn:
        conn.execute(text("UPDATE event SET visibility = 'private' WHERE id = "
                          "(SELECT event_id FROM occurrence WHERE id = :o)"), {"o": occ})
        gcal.enqueue(conn, [occ])


def _again(google, occ: UUID) -> None:
    client = google.client()
    try:
        gcal.gcal_once(now=datetime.now(UTC) + timedelta(days=1), client=client, cfg=cfg(), only=[occ])
    finally:
        client.close()


def test_withdrawal_during_the_transfer_is_not_lost(owner, google):
    occ = event(owner, None, visibility="club", title="Pytest-Kalender Rücknahme")

    def upsert(send):
        send()
        _make_private(owner, occ)

    _sync_with(owner, google, occ, upsert)
    store = google.events["verein@group.calendar.google.com"]
    assert occ.hex in store
    _again(google, occ)
    assert occ.hex not in store and mappings(owner, occ) == {}


def test_lost_answer_leaves_no_orphan_in_google(owner, google):
    occ = event(owner, None, visibility="club", title="Pytest-Kalender Antwort verloren")

    def upsert(send):
        send()
        raise gcal.GcalUnavailable("Antwort verloren")

    _sync_with(owner, google, occ, upsert)
    store = google.events["verein@group.calendar.google.com"]
    assert occ.hex in store
    _make_private(owner, occ)
    _again(google, occ)
    assert occ.hex not in store and mappings(owner, occ) == {}


def test_refused_calendar_leaves_no_mapping(owner, google):
    """Sonst scheiterte nach einem Kalenderwechsel zuerst das Löschen im alten, und der neue bliebe leer."""
    occ = event(owner, None, visibility="club", title="Pytest-Kalender Abgelehnt")
    google.fail["nurlesen@group.calendar.google.com"] = 403
    try:
        run(owner, google, cfg(default="nurlesen@group.calendar.google.com"), occ)
        assert mappings(owner, occ) == {}
        run(owner, google, cfg(), occ)
        assert mappings(owner, occ) == {"verein@group.calendar.google.com": occ.hex}
    finally:
        google.fail.clear()


def test_no_database_transaction_during_http(owner, google):
    seen: list[int] = []

    class Watching(gcal.Client):
        def upsert(self, *a, **kw):
            seen.append(gcal.engine.pool.checkedout())
            return super().upsert(*a, **kw)

        def delete(self, *a, **kw):
            seen.append(gcal.engine.pool.checkedout())
            return super().delete(*a, **kw)

    occ = event(owner, None, visibility="club", title="Pytest-Kalender Ohne Transaktion")
    with owner.begin() as conn:
        gcal.enqueue(conn, [occ])
    client = Watching(gcal.parse_service_account(json.dumps(SA)), token_url=google.url + "/token",
                      api_base=google.url)
    try:
        gcal.gcal_once(client=client, cfg=cfg(), only=[occ])
    finally:
        client.close()
    assert seen and all(n == 0 for n in seen), seen


def test_purge_removes_everything_from_google(owner, google):
    occ = event(owner, None, visibility="club", title="Pytest-Kalender Aufräumen")
    run(owner, google, cfg(), occ)
    assert occ.hex in google.events["verein@group.calendar.google.com"]
    with owner.begin() as conn:  # Merker direkt setzen: ohne Schlüssel in der DB räumt der Worker des Stacks nicht
        conn.execute(text("""INSERT INTO gcal_config (id, enabled, purge_requested_at) VALUES (:i, false, now())
                             ON CONFLICT (id) DO UPDATE SET purge_requested_at = now(), enabled = false,
                               service_account_enc = NULL, client_email = NULL"""), {"i": gcal.CONFIG_ID})
    client = google.client()
    try:
        gcal.purge_once(client=client, cfg=cfg())
    finally:
        client.close()
    assert mappings(owner, occ) == {} and occ.hex not in google.events["verein@group.calendar.google.com"]
    with owner.connect() as conn:
        assert conn.execute(text("SELECT purge_requested_at FROM gcal_config WHERE id = :i"),
                            {"i": gcal.CONFIG_ID}).scalar() is None


def test_purge_request(client, owner):
    """„Alles aus Google entfernen“: nur Vereins-Admins, nur mit Schlüssel; schaltet ab und merkt das Aufräumen vor."""
    assert admin(client, "POST", "/purge", who=TOM).status_code == 403
    with owner.begin() as c:
        c.execute(text("DELETE FROM gcal_config"))
    r = admin(client, "POST", "/purge")
    assert (r.status_code, r.json()["code"]) == (409, "not_configured")
    with owner.connect() as c:  # mit Schlüssel nur in einer Transaktion, die zurückgerollt wird
        tx = c.begin()
        c.execute(text("""INSERT INTO gcal_config (id, enabled, service_account_enc) VALUES (:i, true, 'x')"""),
                  {"i": gcal.CONFIG_ID})
        gcal.request_purge(c, ADA)
        row = c.execute(text("SELECT enabled, purge_requested_at FROM gcal_config WHERE id = :i"),
                        {"i": gcal.CONFIG_ID}).one()
        assert not row.enabled and row.purge_requested_at is not None
        assert c.execute(text("SELECT count(*) FROM audit_log WHERE action = 'gcal.purge' AND at >= :s"),
                         {"s": STARTED}).scalar() == 1
        tx.rollback()


def test_module_off_by_default_and_switchable(client, owner, open_rudel):
    """Modul „Google-Kalender“ (Verwaltung › Module), standardmäßig aus: Verwaltung 403 `module_disabled`, der
    Consumer merkt nichts vor und der Faden gleicht nicht ab (Konfiguration nicht nutzbar). Eingeschaltet wieder da."""
    from clubforge import club_config

    assert "gcal" in club_config.MODULES and club_config.modules({})["gcal"] is False
    occ = event(owner, open_rudel[0], title="Pytest-Kalender Modul")
    ev = SimpleNamespace(id=uuid7(), type="OccurrenceCancelled", aggregate_type="occurrence", aggregate_id=occ,
                         actor_id=TOM, payload={})
    with owner.connect() as c:
        before = c.execute(text("SELECT value FROM club_setting WHERE key = 'modules'")).scalar()
    try:
        set_modules(owner, {k: v for k, v in before.items() if k != "gcal"})
        r = admin(client, "GET")
        assert (r.status_code, r.json()["code"]) == (403, "module_disabled"), r.text
        with owner.connect() as c:  # eingeschaltet mit Schlüssel nur in dieser Transaktion: der Worker sieht es nie
            tx = c.begin()
            c.execute(text("DELETE FROM gcal_queue WHERE id = :o"), {"o": occ})
            c.execute(text("""INSERT INTO gcal_config (id, enabled, service_account_enc) VALUES (:i, true, :k)
                              ON CONFLICT (id) DO UPDATE SET enabled = true, service_account_enc = :k"""),
                      {"i": gcal.CONFIG_ID, "k": gcal.encrypt_sa(SA)})
            assert not gcal.enabled(c) and not gcal.load_config(c).usable
            gcal.consume(c, ev)
            assert not c.execute(text("SELECT 1 FROM gcal_queue WHERE id = :o"), {"o": occ}).first()
            c.execute(text("""UPDATE club_setting SET value = value || '{"gcal": true}' WHERE key = 'modules'"""))
            assert gcal.enabled(c) and gcal.load_config(c).usable
            gcal.consume(c, ev)
            assert c.execute(text("SELECT 1 FROM gcal_queue WHERE id = :o"), {"o": occ}).first()
            tx.rollback()
    finally:
        set_modules(owner, before)
    assert admin(client, "GET").status_code == 200
