"""Diagnose (Entwurf Push, Diagnose, Store § 3): Versionen je Sitzung und ihre Zählung, Fehlerberichte mit Tageslimit,
Rechten, Glocke, Aufbewahrung, Export und Anonymisierung."""

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import lifecycle
from clubforge.auth import client_info, create_session
from clubforge.diagnose import _usage, report_ref
from clubforge.ids import uuid7

from .conftest import PERSONAS, token_for
from .test_chats import wait_dispatched
from .test_privacy import make_member, overdue

ADA, TOM, MIA, EVA = (PERSONAS[k] for k in ("ada", "tom", "mia", "eva"))
REPORTS: list[UUID] = []
SESSIONS: list[UUID] = []


def auth(m: UUID) -> dict:
    return {"Authorization": f"Bearer {token_for(m)}"}


def q(owner, sql: str, **p) -> list:
    with owner.connect() as c:
        return c.execute(text(sql), p).all()


def report(who: UUID, **over) -> dict:
    rid = uuid7()
    REPORTS.append(rid)
    return {"id": str(rid), "member_id": str(who), "note": "Der Kalender bleibt leer",
            "app": {"version": "0.8.0", "platform": "ios", "os": "iOS 27", "locale": "de", "build": None},
            "server": {"version": "0.8.0", "modules": ["rides", "news"]},
            "sync": {"connected": False, "first_sync_done": True, "pending": 2, "oldest_pending": "commitment.set",
                     "oldest_pending_min": 90, "failed": [{"command": "ride.join", "code": "ride_full",
                                                           "at": "2026-12-22T10:00:00.000Z"}]},
            "crash": {"at": "2026-12-22T10:00:00.000Z", "kind": "render", "type": "TypeError",
                      "stack": ["renderRow entry-0a1b2c3d.js:1:2345"]},
            "log": ["2026-12-22T10:00:00.000Z nav.open route=/termin/[id]"], **over}


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    def clean():
        with owner.begin() as c:
            c.execute(text("DELETE FROM problem_report WHERE id = ANY(:i) OR member_id = ANY(:m)"),
                      {"i": REPORTS, "m": [MIA, TOM, EVA]})
            for t in ("notification", "notification_delivery"):
                c.execute(text(f"DELETE FROM {t} WHERE target_url = '/admin/fehlerberichte'"))
            c.execute(text("DELETE FROM session WHERE id = ANY(:s)"), {"s": SESSIONS})
    clean()
    yield
    clean()


def session(m: UUID, kind: str = "native", **info) -> tuple[UUID, str]:
    sid, raw = create_session(m, kind, **info)
    SESSIONS.append(sid)
    return sid, raw


def seen(owner, sid: UUID) -> tuple:
    return tuple(q(owner, "SELECT app_version, platform, os_major FROM session WHERE id = :s", s=sid)[0])


# ---------------------------------------------------------------- Versionen


@pytest.mark.parametrize("bad", [800, "0.8", "neu", "x" * 5000, "0.8.0\n", ["0.8.0"], {"v": 1}, "", True])
def test_client_info_drops_what_does_not_fit(bad):
    assert client_info(bad, bad, bad if bad != 800 else 27.5) == {"app_version": None, "platform": None,
                                                                 "os_major": None}


def test_refresh_updates_the_session(client, owner):
    sid, raw = session(MIA, platform="ios", app_version="0.7.0")
    r = client.post("/api/v1/auth/refresh", json={"refresh_token": raw, "app_version": "0.8.0", "platform": "ios",
                                                  "os_major": 27})
    assert r.status_code == 200, r.text
    assert seen(owner, sid) == ("0.8.0", "ios", 27)
    # eine ältere App nennt nichts: der letzte Wert bleibt
    r = client.post("/api/v1/auth/refresh", json={"refresh_token": r.json()["refresh_token"]})
    assert r.status_code == 200 and seen(owner, sid) == ("0.8.0", "ios", 27)
    # Unsinn sperrt niemanden aus und ändert nichts
    r = client.post("/api/v1/auth/refresh", json={"refresh_token": r.json()["refresh_token"], "app_version": 8,
                                                  "platform": "mia@example.org", "os_major": "27"})
    assert r.status_code == 200 and seen(owner, sid) == ("0.8.0", "ios", 27)


def test_web_reports_its_version_with_the_token(client, owner):
    sid, raw = session(MIA, "web")
    for header, want in (({"X-CF-App-Version": "0.8.0"}, "0.8.0"), ({}, "0.8.0"), ({"X-CF-App-Version": "?"}, "0.8.0")):
        r = client.get("/api/v1/auth/token", headers=header, cookies={"cf_session": raw})
        assert r.status_code == 200, r.text
        assert seen(owner, sid) == (want, "web", None)


def test_system_counts_sessions_without_names(client, owner):
    assert client.get("/api/v1/admin/system", headers=auth(TOM)).status_code == 403
    h = auth(ADA)
    before = client.get("/api/v1/admin/system", headers=h).json()

    def count(body: dict, version: str | None) -> list:
        return [v["count"] for v in body["versions"] if (v["version"], v["platform"]) == (version, "android")]

    session(MIA, platform="android", app_version="99.1.0", os_major=99)
    session(EVA, platform="android", app_version="0.1.0")
    session(EVA, platform="android")
    session(EVA, platform="android", app_version="kaputt")
    stale, _ = session(MIA, platform="android", app_version="99.1.0")
    revoked, _ = session(MIA, platform="android", app_version="99.1.0")
    with owner.begin() as c:
        c.execute(text("UPDATE session SET last_used_at = now() - interval '15 days' WHERE id = :s"), {"s": stale})
        c.execute(text("UPDATE session SET revoked_at = now() WHERE id = :s"), {"s": revoked})
    r = client.get("/api/v1/admin/system", headers=h)
    body = r.json()
    # Einzelne Sitzungen verraten eine Person: keine Zahl und keine Hauptversion, in Summen fehlen sie
    assert body["few"] == 5 and count(body, "99.1.0") == [None] and count(body, "0.1.0") == [None]
    assert 99 not in {x["os_major"] for x in body["systems"]}
    assert not [x for x in body["versions"] + body["systems"] if x["count"] is not None and x["count"] < 5]
    assert body["partial"]
    for b in (before, body):
        assert b["active"] == sum(v["count"] or 0 for v in b["versions"])
    assert body["supported"] == before["supported"]  # die eine neue Sitzung steckt in keiner Summe
    assert not next(v for v in body["versions"] if v["version"] == "0.1.0")["supported"]
    assert body["versions"][0]["version"] == "99.1.0"
    for _ in range(4):
        session(MIA, platform="android", app_version="99.1.0", os_major=99)
    again = client.get("/api/v1/admin/system", headers=h).json()
    assert count(again, "99.1.0") == [5] and again["supported"] == before["supported"] + 5
    # 0.1.0 ist auf Android verdeckt: Die Betriebssysteme dort nennen keine Zahl, sonst wäre sie die Differenz
    assert {"platform": "android", "os_major": 99, "count": None} in again["systems"]
    # nur Zahlen: weder Person noch Gerät
    assert not {"Mia", "Eva", str(MIA), str(EVA), "member", "device"} & set(r.text.replace('"', " ").split())


def test_hidden_numbers_cannot_be_computed():
    minimum = (0, 8, 0)
    # genau eine Zahl verdeckt: weder Summe noch Betriebssysteme verraten die 2
    one = _usage([("0.8.0", "android", 10), ("0.7.0", "android", 2), ("0.8.0", "ios", 6)],
                 [("android", 16, 12), ("ios", 27, 6)], minimum)
    assert (one["active"], one["supported"], one["unknown"], one["partial"]) == (16, 16, 0, True)
    assert [v["count"] for v in one["versions"] if v["version"] == "0.7.0"] == [None]
    assert one["systems"] == [{"platform": "android", "os_major": 16, "count": None},
                              {"platform": "ios", "os_major": 27, "count": 6}]
    # umgekehrt: verdecktes Betriebssystem bei vollständigen Versionen
    os = _usage([("0.8.0", "android", 12)], [("android", 16, 10), ("android", 15, 1), ("android", 14, 1)], minimum)
    assert not os["partial"] and os["active"] == 12
    assert os["systems"] == [{"platform": "android", "os_major": 16, "count": None},
                             {"platform": "android", "os_major": None, "count": None}]
    # Ändert sich nur eine verdeckte Zahl, bleibt die Antwort gleich: Mehr verrät sie nicht
    answers = [_usage([("0.8.0", "android", 10), ("0.7.0", "android", n), (None, "android", 5 - n)],
                      [("android", 16, 10), ("android", 15, n)], minimum) for n in (1, 2, 3, 4)]
    assert all(a == answers[0] for a in answers)


# ---------------------------------------------------------------- Fehlerberichte


def test_report_reaches_the_admins(client, owner, api_engine):
    body = report(MIA)
    r = client.post("/api/v1/problem-reports", json=body, headers=auth(MIA))
    assert r.status_code == 200, r.text
    ref = report_ref(UUID(body["id"]))
    assert r.json() == {"id": body["id"], "ref": ref}
    # erneut gesendet (Antwort verloren): dieselbe Kennung, nichts doppelt
    assert client.post("/api/v1/problem-reports", json=body, headers=auth(MIA)).json()["ref"] == ref
    assert q(owner, "SELECT count(*) FROM problem_report WHERE member_id = :m", m=MIA)[0][0] == 1
    wait_dispatched(owner, UUID(body["id"]))
    bells = q(owner, """SELECT member_id, body FROM notification WHERE type = 'problem_report'
                        AND target_url = '/admin/fehlerberichte'""")
    assert ADA in {b.member_id for b in bells} and MIA not in {b.member_id for b in bells}
    assert all(ref in b.body and body["note"] not in b.body for b in bells)
    # Ohne Namen: Glocke und Zustellung liegen bei anderen und überleben die Anonymisierung
    name = q(owner, "SELECT display_name FROM member WHERE id = :m", m=MIA)[0][0]
    sent = q(owner, "SELECT title, body FROM notification_delivery WHERE target_url = '/admin/fehlerberichte'")
    assert not [b for b in [*bells, *sent] if name.split()[0] in f"{b.body}"]
    # Verwaltung: gespeichert ist genau, was die App gesendet hat
    assert client.get("/api/v1/admin/problem-reports", headers=auth(TOM)).status_code == 403
    mine = next(x for x in client.get("/api/v1/admin/problem-reports", headers=auth(ADA)).json()["reports"]
                if x["id"] == body["id"])
    assert mine["data"] == {k: v for k, v in body.items() if k not in ("id", "member_id", "note")}
    assert mine["note"] == body["note"] and mine["member_id"] == str(MIA) and mine["status"] == "open"
    # RLS: Tom sieht nichts, Ada und Mia schon; ändern darf Mia nichts, den Inhalt auch Ada nicht
    for who, n in ((TOM, 0), (ADA, 1), (MIA, 1)):
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(who)})
            assert c.execute(text("SELECT count(*) FROM problem_report WHERE id = :i"), {"i": body["id"]}).scalar() == n
            assert c.execute(text("UPDATE problem_report SET status = 'open' WHERE id = :i"),
                             {"i": body["id"]}).rowcount == (1 if who == ADA else 0)
            assert not c.execute(text("SELECT has_column_privilege('problem_report', 'note', 'UPDATE')")).scalar()
    url = f"/api/v1/admin/problem-reports/{body['id']}/status"
    assert client.post(url, json={"status": "done"}, headers=auth(TOM)).status_code == 403
    assert client.post(url, json={"status": "done"}, headers=auth(ADA)).json() == {"status": "done"}
    opened = client.get("/api/v1/admin/problem-reports", headers=auth(ADA)).json()["reports"]
    assert body["id"] not in {x["id"] for x in opened}
    done = client.get("/api/v1/admin/problem-reports?status=all", headers=auth(ADA)).json()["reports"]
    assert next(x for x in done if x["id"] == body["id"])["done_at"]
    client.post(url, json={"status": "open"}, headers=auth(ADA))
    assert [a.action for a in q(owner, "SELECT action FROM audit_log WHERE target_id = :i ORDER BY at, id",
                                i=body["id"])] == ["problem_report.done", "problem_report.reopen"]
    assert client.post(f"/api/v1/admin/problem-reports/{uuid7()}/status", json={"status": "done"},
                       headers=auth(ADA)).status_code == 404


def test_report_of_another_person_is_refused(client, owner):
    """Alter Tab: Eva hat sich im selben Browser angemeldet, gesendet wird Mias Bericht mit Evas Sitzung."""
    url, body = "/api/v1/problem-reports", report(MIA)
    r = client.post(url, json=body, headers=auth(EVA))
    assert r.status_code == 409 and r.json()["code"] == "report_wrong_member"
    assert not q(owner, "SELECT 1 FROM problem_report WHERE id = :i", i=body["id"])
    # Ohne Angabe lässt sich nichts vergleichen
    del body["member_id"]
    assert client.post(url, json=body, headers=auth(EVA)).status_code == 422


def test_same_id_with_other_content_is_refused(client, owner):
    h, body = auth(EVA), report(EVA)
    url = "/api/v1/problem-reports"
    assert client.post(url, json=body, headers=h).status_code == 200
    for change in ({"note": "Jetzt anders"}, {"note": None}, {"log": None}, {"sync": {**body["sync"], "pending": 3}}):
        r = client.post(url, json={**body, **change}, headers=h)
        assert r.status_code == 409 and r.json()["code"] == "id_taken", change
    # gleicher Inhalt, auch in anderer Reihenfolge und mit Leerraum um den Freitext
    same = {**dict(reversed(body.items())), "note": f" {body['note']} "}
    assert client.post(url, json=same, headers=h).status_code == 200
    kept = q(owner, "SELECT note, data FROM problem_report WHERE id = :i", i=body["id"])
    assert [(r.note, r.data["sync"]["pending"]) for r in kept] == [(body["note"], 2)]


def test_report_limit_and_foreign_id(client):
    h = auth(TOM)
    first = report(TOM, note=None, log=None)
    assert client.post("/api/v1/problem-reports", json=first, headers=h).status_code == 200
    # fremde ID: kein Hinweis auf den Inhalt, kein Überschreiben
    r = client.post("/api/v1/problem-reports", json={**first, "member_id": str(EVA)}, headers=auth(EVA))
    assert r.status_code == 409 and r.json()["code"] == "id_taken"
    for _ in range(4):
        assert client.post("/api/v1/problem-reports", json=report(TOM), headers=h).status_code == 200
    r = client.post("/api/v1/problem-reports", json=report(TOM), headers=h)
    assert r.status_code == 429 and r.json()["code"] == "problem_report_limit"
    # Wiederholung eines schon gespeicherten Berichts geht auch am Limit
    assert client.post("/api/v1/problem-reports", json=first, headers=h).status_code == 200
    assert client.post("/api/v1/problem-reports", json=report(EVA)).status_code == 401


@pytest.mark.parametrize("over", [
    {"log": ["2026-12-22T10:00:00.000Z x mia@example.org"]},
    {"log": ["2026-12-22T10:00:00.000Z x https://verein.example.org/termin"]},
    {"log": ["Zeile\nzwei"]},
    {"log": ["x"] * 601},
    {"crash": {"at": "x", "kind": "render", "type": "Müller", "stack": []}},
    {"app": {"version": "0.8.0", "platform": "ios", "os": "x" * 81}},
    {"note": "x" * 2001},
])
def test_report_form_is_checked_again(client, over):
    assert client.post("/api/v1/problem-reports", json=report(EVA, **over), headers=auth(EVA)).status_code == 422


def test_newer_app_may_send_more(client, owner):
    body = report(EVA, neu={"feld": 1})
    assert client.post("/api/v1/problem-reports", json=body, headers=auth(EVA)).status_code == 200
    assert "neu" not in q(owner, "SELECT data FROM problem_report WHERE id = :i", i=body["id"])[0][0]


def test_silent_database_is_not_zero_pending(client, owner):
    sync = {"connected": True, "first_sync_done": True, "pending": "unknown", "db_error": True}
    body = report(EVA, sync=sync)
    assert client.post("/api/v1/problem-reports", json=body, headers=auth(EVA)).status_code == 200
    assert q(owner, "SELECT data->'sync' AS s FROM problem_report WHERE id = :i", i=body["id"])[0].s == sync


def test_retention_export_and_anonymization(owner):
    mid = make_member(owner, "bericht", inactive_days=1)
    old, new = uuid7(), uuid7()
    now = datetime.now(UTC)
    with owner.begin() as c:
        for i, at in ((old, now - timedelta(days=91)), (new, now - timedelta(days=89))):
            c.execute(text("""INSERT INTO problem_report (id, member_id, note, data, created_at)
                              VALUES (:i, :m, 'Pytest', '{"app": {"version": "0.8.0"}}', :at)"""),
                      {"i": i, "m": mid, "at": at})
        assert lifecycle.retention(c)["problem_reports"] >= 1
        files = lifecycle.build_export(c, mid)
        assert [(r["id"], r["note"]) for r in files["fehlerberichte.json"]] == [(new, "Pytest")]
        assert "fehlerberichte.json" in lifecycle.README
        assert "os_major" in lifecycle.build_export(c, MIA)["geraete.json"]["sitzungen"][0]
        overdue(c, mid)
        assert lifecycle.anonymize_member(c, mid) is not None
        assert c.execute(text("SELECT count(*) FROM problem_report WHERE member_id = :m"), {"m": mid}).scalar() == 0
