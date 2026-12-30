"""Diagnose (Entwurf Push, Diagnose, Store § 3): Versionen je Sitzung und ihre Zählung, Fehlerberichte mit Tageslimit,
Rechten, Glocke, Aufbewahrung, Export und Anonymisierung."""

import json
import time
from datetime import UTC, datetime, timedelta
from itertools import product
from random import Random
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import lifecycle
from clubforge.auth import client_info, create_session
from clubforge.diagnose import STEP, _usage, report_ref
from clubforge.ids import uuid7

from .conftest import PERSONAS, token_for
from .test_chats import wait_dispatched
from .test_privacy import make_member, overdue

ADA, TOM, MIA, EVA, PIA = (PERSONAS[k] for k in ("ada", "tom", "mia", "eva", "pia"))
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
            "log": ["2026-12-22T10:00:00.000Z nav.open route=/events/[id]"], **over}


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    def clean():
        with owner.begin() as c:
            c.execute(text("DELETE FROM problem_report WHERE id = ANY(:i) OR member_id = ANY(:m)"),
                      {"i": REPORTS, "m": [MIA, TOM, EVA, PIA]})
            for t in ("notification", "notification_delivery"):
                c.execute(text(f"DELETE FROM {t} WHERE target_url = '/admin/problem-reports'"))
            c.execute(text("DELETE FROM session WHERE id = ANY(:s)"), {"s": SESSIONS})
    clean()
    yield
    clean()


@pytest.fixture(scope="module", autouse=True)
def _consumer_started(owner):
    """Ein neuer Consumer beginnt „ab jetzt“ (worker._dispatch): Entsteht sein Merker erst nach dem Bericht, gibt
    es zu ihm nie eine Glocke. Direkt nach dem Start eines frischen Stacks also erst auf den Merker warten."""
    deadline = time.time() + 60
    while not q(owner, "SELECT 1 FROM event_consumer_offset WHERE consumer = 'notifications'"):
        assert time.time() < deadline, "Der Worker läuft nicht"
        time.sleep(0.2)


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
        r = client.get("/api/v1/auth/token", headers=header, cookies={"__Host-cf_session": raw})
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
    assert body["step"] == 5 and not [x for x in body["versions"] + body["systems"] if (x["count"] or 0) % 5]
    for b in (before, body):
        assert b["active"] == sum(v["count"] or 0 for v in b["versions"])
    assert body["supported"] == before["supported"]  # die eine neue Sitzung steckt in keiner Summe
    assert not next(v for v in body["versions"] if v["version"] == "0.1.0")["supported"]
    assert body["versions"][0]["version"] == "99.1.0"
    for _ in range(4):
        session(MIA, platform="android", app_version="99.1.0", os_major=99)
    again = client.get("/api/v1/admin/system", headers=h).json()
    assert count(again, "99.1.0") == [5] and again["supported"] == before["supported"] + 5
    # 0.1.0 ist auf Android verdeckt: Die Betriebssysteme dort fehlen, sonst wäre sie die Differenz
    assert "android" not in {x["platform"] for x in again["systems"]}
    # nur Zahlen: weder Person noch Gerät
    assert not {"Mia", "Eva", str(MIA), str(EVA), "member", "device"} & set(r.text.replace('"', " ").split())


MINIMUM = (0, 8, 0)


def usage_of(platform: str, versions: tuple[int, ...], systems: tuple[int, ...]) -> tuple[list, list]:
    names = ("0.9.0", "0.8.0", None)
    return ([(v, platform, n) for v, n in zip(names, versions, strict=True) if n],
            [(platform, 27 - i, n) for i, n in enumerate(systems) if n])


def test_hidden_numbers_cannot_be_computed():
    """Alle Verteilungen einer Plattform (drei Versionen mit 0 bis 10 Sitzungen, zwei Betriebssysteme): Für jede Antwort
    alle Verteilungen sammeln, die sie ergeben. Steht darin eine Größe eindeutig fest, darf sie nicht 1 bis 4 sein."""
    same: dict[str, list[tuple[int, ...]]] = {}
    for versions in product(range(11), repeat=3):
        for systems in product(range(11), repeat=2):
            unnamed = sum(versions) - sum(systems)
            if unnamed < 0:
                continue
            answer = json.dumps(_usage(*usage_of("ios", versions, systems), MINIMUM))
            same.setdefault(answer, []).append((*versions, *systems, unnamed))
    assert len(same) > 100
    for answer, all_of_them in same.items():
        for values in zip(*all_of_them, strict=True):
            assert len(set(values)) > 1 or not 0 < values[0] < 5, (answer, all_of_them[:3])


def test_single_changes_rarely_show():
    """Zwei Abrufe nacheinander: Wechselt eine Sitzung die Version, bleibt die Antwort gleich, solange keine Zahl
    über eine Stufe geht. Genau an den Stufen ändert sie sich."""
    def answer(new: int, old: int) -> dict:
        return _usage(*usage_of("ios", (new, old, 0), (new + old, 0)), MINIMUM)

    assert answer(6, 9) == answer(7, 8) == answer(8, 7) == answer(9, 6)
    assert answer(9, 6) != answer(10, 5) != answer(11, 4)
    got = answer(9, 8)
    # 17 Sitzungen, aber die Summe ist die der Zeilen: „mindestens 15“ daneben verriete, dass 5 bis 8 fehlen
    assert [v["count"] for v in got["versions"]] == [5, 5] and got["active"] == got["supported"] == 10


def test_platforms_reveal_nothing_about_each_other():
    """Zufällige Verteilungen über mehrere Plattformen: Jede steht so da wie allein, Summen zählen nur Sichtbares."""
    rnd = Random(48)
    for _ in range(2000):
        rows, systems, alone = [], [], []
        for platform in ("android", "ios", "web"):
            versions = tuple(rnd.choice((0, 1, 2, 4, 5, 6, 30)) for _ in range(3))
            first = rnd.randint(0, sum(versions))
            split = (0, 0) if platform == "web" else (first, rnd.randint(0, sum(versions) - first))
            v, o = usage_of(platform, versions, split)
            rows, systems, alone = rows + v, systems + o, [*alone, _usage(v, o, MINIMUM)]
        got = _usage(rows, systems, MINIMUM)
        assert got["systems"] == [x for a in alone for x in a["systems"]]
        for key in ("active", "supported", "unknown"):
            assert got[key] == sum(a[key] for a in alone)
        assert got["active"] == sum(v["count"] or 0 for v in got["versions"])
        assert not [x for x in got["versions"] + got["systems"] if x["count"] is not None and x["count"] < 5]
        assert not [n for n in (got["active"], got["supported"], got["unknown"]) if n % STEP]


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
                        AND target_url = '/admin/problem-reports'""")
    assert ADA in {b.member_id for b in bells} and MIA not in {b.member_id for b in bells}
    assert all(ref in b.body and body["note"] not in b.body for b in bells)
    # Ohne Namen: Glocke und Zustellung liegen bei anderen und überleben die Anonymisierung
    name = q(owner, "SELECT display_name FROM member WHERE id = :m", m=MIA)[0][0]
    sent = q(owner, "SELECT title, body FROM notification_delivery WHERE target_url = '/admin/problem-reports'")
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
    {"log": ["2026-12-22T10:00:00.000Z x https://verein.example.org/events"]},
    {"log": ["Zeile\nzwei"]},
    {"log": ["x"] * 601},
    {"crash": {"at": "x", "kind": "render", "type": "Müller", "stack": []}},
    {"app": {"version": "0.8.0", "platform": "ios", "os": "x" * 81}},
    {"note": "x" * 2001},
])
def test_report_form_is_checked_again(client, over):
    assert client.post("/api/v1/problem-reports", json=report(EVA, **over), headers=auth(EVA)).status_code == 422


def test_only_own_files_and_commits_are_kept(client, owner):
    """Handgebaut: Namen, Rechner und Nummern in Aufrufzeilen oder als Build fallen weg, der Rest bleibt."""
    good = ["renderRow entry-0a1b2c3d.js:1:2345", "? mc-wa-sqlite-async-0a1b2c3d.js:1:2", "a.b other:3:4",
            "anonymous index.android.bundle:1:998877", "f main.jsbundle:1:2", "g sw.js:1:2"]
    bad = ["Mia_Beispiel verein.example.org:1:2", "Mia.Beispiel 0721-1234567:1:2", "f mia.js:1:2", "Mia",
           "f verein.example.org-0a1b2c3d.js:1:2", "f entry-0a1b2c3d.js:1:2 Mia", "f entry-0a1b2c3d.js:1:2\n"]
    crash = {"at": "2026-12-22T10:00:00.000Z", "kind": "render", "type": "Error", "stack": [*bad, *good]}
    for build, kept in (("0a1b2c3", "0a1b2c3"), ("abc1234-dirty", "abc1234-dirty"), ("0721123456", None),
                        ("a" * 41, None), ("Mia", None), (7, None)):
        body = report(PIA, crash=crash, note="Kaputt\0 hier")
        body["app"]["build"] = build
        with owner.begin() as c:  # Tageslimit
            c.execute(text("DELETE FROM problem_report WHERE member_id = :m"), {"m": PIA})
        assert client.post("/api/v1/problem-reports", json=body, headers=auth(PIA)).status_code == 200
        row = q(owner, "SELECT note, data FROM problem_report WHERE id = :i", i=body["id"])[0]
        assert row.data["app"]["build"] == kept and row.data["crash"]["stack"] == good
        assert row.note == "Kaputt hier"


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
