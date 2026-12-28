"""App-Konto selbst löschen (Migration 0050): Bedenkzeit, Wiederherstellen, Anonymisierung, Sperreintrag, Abgleich.

Gelöscht und anonymisiert werden nur eigens angelegte Personen (`make_member`); eine abgelaufene Frist steht nur in der
Transaktion des Tests, der laufende Worker sieht sie nicht. Der Abgleich läuft rein über `plan()` oder in der
Wegwerf-Datenbank von test_member_source.
"""

import base64
import dataclasses
import json
import re
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import psycopg
import pytest
from sqlalchemy import text

import clubforge
from clubforge import account_block, attendance, auth, forget_name, i18n, lifecycle, member_sync, moderation
from clubforge.account_block import Block, ext_hash, mail_hash
from clubforge.auth import create_session
from clubforge.authz import Dataset, Visibility
from clubforge.club_admin import check_not_last_admin
from clubforge.db import tx
from clubforge.errors import Problem
from clubforge.ids import stable, uuid7
from clubforge.main import app
from clubforge.member_sync import plan
from clubforge.notify_model import TZ
from clubforge.notify_rules import BY_KEY

from . import test_content
from . import test_first_login as first_login
from . import test_member_source as msrc
from . import test_privacy as privacy
from .conftest import PERSONAS, POWERSYNC, token_for
from .syncclient import initial_sync
from .test_content import alembic
from .test_login_email import mail_to
from .test_member_source import cur, mail, needs_db, rec
from .test_privacy import SCHWIMMEN, commit, make_member, make_occurrence, q

ADA, TOM, MIA, OLE = (PERSONAS[k] for k in ("ada", "tom", "mia", "ole"))
_cleanup = privacy._cleanup  # Personen und Termine entfernt `conftest._made_here`
ms_db, ms = msrc.ms_db, msrc.ms
empty_db = test_content.empty_db


@pytest.fixture(scope="module", autouse=True)
def _own_audit(owner, _cleanup):
    """Räumt vor `privacy.purge` auf: Wer sich selbst löscht, steht als handelnde Person im Protokoll."""
    started = datetime.now(UTC)
    yield
    with owner.begin() as c:
        c.execute(text("""DELETE FROM audit_log WHERE actor_id = ANY(:m)
                          OR (action LIKE 'app_account.%' AND (target_id = ANY(:m) OR at >= :s))"""),
                  {"m": privacy.MEMBERS, "s": started})


def bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def delete_account(client, mid: UUID, **body) -> datetime:
    r = client.post("/api/v1/me/app-deletion", json=body, headers=bearer(token_for(mid)))
    assert r.status_code == 200, r.text
    return datetime.fromisoformat(r.json()["delete_at"])


def eventually(check, timeout: float = 30) -> None:
    deadline = time.time() + timeout
    while not check():
        assert time.time() < deadline, "der Worker hat nicht rechtzeitig reagiert"
        time.sleep(0.5)


def in_group(owner, mid: UUID) -> None:
    with owner.begin() as c:
        c.execute(text("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :r, :m, 'member')"),
                  {"i": stable("rudel_membership", SCHWIMMEN, mid), "r": SCHWIMMEN, "m": mid})


def overdue(c, mid: UUID, erase: bool = True) -> None:
    c.execute(text("""UPDATE member SET app_deletion_at = now() - interval '31 days', app_deletion_erase = :e
                      WHERE id = :m"""), {"m": mid, "e": erase})


# ---------------------------------------------------------------- Löschen und Bedenkzeit


def test_delete_takes_effect_at_once(owner, client):
    mid = make_member(owner, "konto")
    in_group(owner, mid)
    # Teilnehmerliste nur für Verantwortliche: Zählen und Nachrücken müssen trotzdem stimmen
    occ, trip, lift = make_occurrence(owner, 72, capacity=1), make_occurrence(owner, 96), make_occurrence(owner, 97)
    past = make_occurrence(owner, -48)
    commit(owner, occ, mid, "going")
    commit(owner, occ, MIA, "waitlist", 1)
    commit(owner, past, mid, "going")
    own, other = uuid7(), uuid7()
    with owner.begin() as c:
        for rid, o, driver in ((own, trip, mid), (other, lift, TOM)):
            c.execute(text("""INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, seats)
                              VALUES (:r, :o, :d, now() + interval '3 days', 'Parkplatz', 3)"""),
                      {"r": rid, "o": o, "d": driver})
        c.execute(text("INSERT INTO ride_passenger (id, ride_id, member_id) VALUES (:id, :r, :m)"),
                  {"id": stable("ride_passenger", other, mid), "r": other, "m": mid})
        c.execute(text("""INSERT INTO push_subscription (id, member_id, endpoint, p256dh, auth)
                          VALUES (:id, :m, :e, :k, :a)"""),
                  {"id": uuid7(), "m": mid, "e": f"https://push.example.org/{mid}", "k": "k" * 87, "a": "a" * 22})
    phone = token_for(mid)  # zweites Gerät mit laufender Sitzung
    at = delete_account(client, mid)
    assert timedelta(days=29, hours=23) < at - datetime.now(UTC) <= timedelta(days=30)

    m = q(owner, "SELECT status, listed, app_deletion_erase, deactivated_at FROM member WHERE id = :m", m=mid)[0]
    assert (m.status, m.listed, m.app_deletion_erase, m.deactivated_at) == ("active", False, True, None)
    assert q(owner, "SELECT count(*) FROM sync_member_public WHERE id = :m", m=mid)[0][0] == 0
    assert q(owner, "SELECT count(*) FROM push_subscription WHERE member_id = :m", m=mid)[0][0] == 0
    # Gruppe bleibt für die Rückkehr, für andere unsichtbar
    assert q(owner, "SELECT member_listed FROM rudel_membership WHERE member_id = :m AND rudel_id = :r",
             m=mid, r=SCHWIMMEN) == [(False,)]
    # Gerät mit Commands in der Warteschlange: Sitzung weg, nichts wirkt (die App leert dann ihre Daten)
    r = client.post("/api/v1/commands/commitment.set", json={"occurrence_id": str(occ), "status": "going"},
                    headers=bearer(phone) | {"Idempotency-Key": str(uuid7())})
    assert (r.status_code, r.json()["code"]) == (401, "session_revoked")

    eventually(lambda: q(owner, "SELECT member_id, status FROM commitment WHERE occurrence_id = :o", o=occ)
               == [(MIA, "going")])
    eventually(lambda: q(owner, "SELECT status FROM ride WHERE id = :r", r=own) == [("cancelled",)])
    eventually(lambda: q(owner, "SELECT count(*) FROM ride_passenger WHERE ride_id = :r", r=other)[0][0] == 0)
    assert q(owner, "SELECT going, waitlist FROM occurrence_stats WHERE id = :o", o=occ) == [(1, 0)]
    assert q(owner, "SELECT count(*) FROM commitment WHERE occurrence_id = :o", o=past)[0][0] == 1
    # Verantwortliche erfahren es wie bei der Anonymisierung
    eventually(lambda: q(owner, """SELECT count(*) FROM notification WHERE member_id = :t AND target_url = :u
                                   AND type = 'commitment_removed'""", t=TOM, u=f"/events/{occ}")[0][0] == 1)
    assert q(owner, "SELECT count(*) FROM audit_log WHERE action = 'app_account.delete' AND target_id = :m",
             m=mid)[0][0] == 1


def _routes(routes, prefix=""):
    for r in routes:
        inner = getattr(r, "routes", None) or getattr(getattr(r, "original_router", None), "routes", None)
        if inner:
            yield from _routes(inner, prefix + (getattr(r, "path", "") or ""))
        elif getattr(r, "dependant", None) is not None:
            yield prefix + r.path, r


def _calls(dep) -> set:
    return {dep.call} | {c for d in dep.dependencies for c in _calls(d)}


def test_only_a_few_routes_accept_a_deleted_account():
    """Positivliste: Alles andere geht über `current` und lehnt ab. `/token` und `/refresh` prüfen selbst."""
    # die Suche muss jede Route finden, sonst sagt die Positivliste nichts
    documented = set(app.openapi()["paths"])
    assert "/api/v1/me/app-deletion/restore" in documented
    assert documented <= {p for p, _ in _routes(app.routes)}
    lax = {p for p, r in _routes(app.routes)
           if auth.current_any in (calls := _calls(r.dependant)) and auth.current not in calls}
    second = "/api/v1/auth/second-factor"  # bestätigen und einrichten; jede prüft den Stand selbst (test_second_factor)
    assert lax == {"/api/v1/auth/logout", "/api/v1/me/app-deletion", "/api/v1/me/app-deletion/restore", second,
                   *(f"{second}/{x}" for x in ("verify", "passkey/options", "passkey/verify", "passkey/register",
                                               "totp/start", "totp/confirm", "browser", "browser/complete"))}
    # niemand prüft Sitzungen an den Abhängigkeiten vorbei
    src = Path(clubforge.__file__).parent
    direct = {f.name for f in src.rglob("*.py") if any(
        s in f.read_text() for s in ("current_any(", "verify_access_token(", "session_principal(", "_load_session("))}
    # Plugin-Seiten kennen zwei Arten von Sitzungen und rufen beide Prüfungen der App selbst auf
    assert direct == {"auth.py", "session.py"}
    assert "auth.current(auth.current_any(" in (src / "plugins/session.py").read_text()


def test_login_during_grace_only_restores(owner, client):
    mid = make_member(owner, "zurueck")
    in_group(owner, mid)
    occ = make_occurrence(owner, 72)
    commit(owner, occ, mid, "going")
    first = delete_account(client, mid, erase_messages=False)
    eventually(lambda: not q(owner, "SELECT 1 FROM commitment WHERE occurrence_id = :o AND member_id = :m",
                             o=occ, m=mid))
    _, raw = create_session(mid, "native")
    r = client.post("/api/v1/auth/refresh", json={"refresh_token": raw}).json()
    assert datetime.fromisoformat(r["account_delete_at"]) == first
    h = bearer(r["token"])
    for method, path in (("GET", "/api/v1/me/deletion-request"), ("GET", "/api/v1/search?q=lauf"),
                         ("POST", "/api/v1/commands/commitment.set"), ("POST", "/api/v1/me/app-deletion")):
        x = client.request(method, path, headers=h | {"Idempotency-Key": str(uuid7())},
                           json={"occurrence_id": str(occ), "status": "going"} if method == "POST" else None)
        assert (x.status_code, x.json()["code"]) == (403, "app_deletion_pending"), path
    assert client.get("/api/v1/me/app-deletion", headers=h).json()["delete_at"] is not None
    # Web: dieselbe Sperre mit Cookie
    _, web = create_session(mid, "web")
    t = client.get("/api/v1/auth/token", headers={"Cookie": f"{auth.SESSION_COOKIE}={web}"})
    assert datetime.fromisoformat(t.json()["account_delete_at"]) == first
    # die zweite Anfrage oben hat die Frist nicht verschoben
    assert q(owner, "SELECT app_deletion_at, app_deletion_erase FROM member WHERE id = :m", m=mid) == [
        (first - timedelta(days=30), False)]

    for _ in range(2):  # idempotent
        assert client.post("/api/v1/me/app-deletion/restore", headers=h).json() == {"restored": True, "blocked": False}
    m = q(owner, "SELECT listed, app_deletion_at, app_deletion_erase FROM member WHERE id = :m", m=mid)[0]
    assert (m.listed, m.app_deletion_at, m.app_deletion_erase) == (True, None, True)
    assert client.get("/api/v1/me/deletion-request", headers=h).status_code == 200  # dieselbe Sitzung gilt wieder voll
    assert q(owner, "SELECT member_listed FROM rudel_membership WHERE member_id = :m AND rudel_id = :r",
             m=mid, r=SCHWIMMEN) == [(True,)]
    assert not q(owner, "SELECT 1 FROM commitment WHERE occurrence_id = :o AND member_id = :m", o=occ, m=mid)


def test_grace_period_syncs_nothing_and_stays_hidden(owner, client):
    mid = make_member(owner, "sync")
    in_group(owner, mid)
    eventually(lambda: initial_sync(POWERSYNC, token_for(mid))[0].get("rudel_membership"))
    delete_account(client, mid)
    token = token_for(mid)
    try:
        for hidden in (True, False):  # die Einstellung rechnet `listed` für alle neu
            first_login.set_members(owner, hidden_until_login=hidden)
            assert q(owner, "SELECT listed FROM member WHERE id = :m", m=mid) == [(False,)]
        with owner.connect() as c:
            vis = Visibility(Dataset.load(c))
        assert not any(vis.synced(mid).values()) and not vis.is_listed(mid)
    finally:
        first_login.set_members(owner)
    eventually(lambda: not initial_sync(POWERSYNC, token)[0])


def test_last_admin_has_to_hand_over_first(owner, client):
    """Wer sein Konto schon gelöscht hat, zählt nicht mehr als Admin. In einer Transaktion, die zurückgerollt wird."""
    other = make_member(owner, "admin")
    with owner.connect() as c:
        t = c.begin()
        try:
            c.execute(text("UPDATE member SET is_club_admin = (id = ANY(:m))"), {"m": [ADA, other]})
            check_not_last_admin(c, ADA)
            c.execute(text("UPDATE member SET app_deletion_at = now() WHERE id = :m"), {"m": other})
            with pytest.raises(Problem) as e:
                check_not_last_admin(c, ADA)
            assert (e.value.status, e.value.code) == (409, "last_admin")
        finally:
            t.rollback()
    delete_account(client, other)
    r = client.post("/api/v1/commands/member.set_club_admin", json={"member_id": str(other), "admin": True},
                    headers=bearer(token_for(ADA)) | {"Idempotency-Key": str(uuid7())})
    assert r.json()["code"] == "app_deletion_pending"


# ---------------------------------------------------------------- Nach der Bedenkzeit


def test_due_and_restore_wins_under_the_lock(owner):
    mid = make_member(owner, "frist")
    with owner.connect() as c:
        t = c.begin()
        try:
            c.execute(text("UPDATE member SET app_deletion_at = now() - interval '29 days' WHERE id = :m"), {"m": mid})
            assert mid not in lifecycle.due(c, datetime.now(UTC)) and lifecycle.anonymize_member(c, mid) is None
            overdue(c, mid)
            assert mid in lifecycle.due(c, datetime.now(UTC))
            c.execute(text("UPDATE member SET app_deletion_at = NULL WHERE id = :m"), {"m": mid})
            assert lifecycle.anonymize_member(c, mid) is None  # inzwischen wiederhergestellt
            # in der Bedenkzeit ausgetreten: Es zählt, was zuerst begann
            overdue(c, mid)
            c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": mid})
            assert mid in lifecycle.due(c, datetime.now(UTC))
            before = c.execute(text("SELECT count(*) FROM app_account_block")).scalar()
            assert lifecycle.anonymize_member(c, mid) is not None
            # Eintrag trotzdem: Vielleicht war es nur ein fehlerhafter Lauf. War es der Austritt, verfällt er
            assert c.execute(text("SELECT count(*) FROM app_account_block")).scalar() == before + 1
        finally:
            t.rollback()


@pytest.mark.parametrize("erase", [True, False])
def test_anonymize_leaves_only_a_block_entry(owner, client, monkeypatch, erase):
    monkeypatch.setattr(lifecycle, "settings", dataclasses.replace(lifecycle.settings, smtp_host="mailpit"))
    mid = make_member(owner, "ende")
    old = token_for(mid)
    msg = uuid7()
    ext, address = q(owner, "SELECT external_id, email FROM member WHERE id = :m", m=mid)[0]
    with owner.begin() as c:
        c.execute(text("INSERT INTO message (id, conversation_id, author_id, body) VALUES (:id, :c, :m, 'Hallo')"),
                  {"id": msg, "c": stable("channel", SCHWIMMEN), "m": mid})
        for kind, until, lifted in (("mute", "7 days", None), ("mute", "-1 day", None), ("warning", None, None),
                                    ("block", None, None), ("block", None, "now")):
            c.execute(text("""INSERT INTO member_sanction (id, member_id, kind, reason, created_by, until, lifted_at)
                              VALUES (:id, :m, :k, 'Ton', :a, now() + CAST(:u AS interval),
                                      CAST(:l AS timestamptz))"""),
                      {"id": uuid7(), "m": mid, "k": kind, "a": ADA, "u": until, "l": lifted})
        c.execute(text("UPDATE member SET app_blocked_at = now(), app_blocked_reason = 'Ton' WHERE id = :m"),
                  {"m": mid})
    with owner.connect() as c:
        have = set(c.execute(text("SELECT id FROM app_account_block")).scalars())
    soon = datetime.now(UTC) + timedelta(hours=1)
    with owner.begin() as c:
        overdue(c, mid, erase)
        assert lifecycle.anonymize_member(c, mid)["messages_erased"] == int(erase)
        # der Worker des Stacks soll die Mail nicht vor dem Test verschicken
        c.execute(text("UPDATE goodbye_mail SET next_at = :t WHERE email = :e"), {"t": soon, "e": address})
    m = q(owner, "SELECT * FROM member WHERE id = :m", m=mid)[0]
    assert (m.status, m.display_name, m.email, m.external_id, m.app_deletion_at, m.app_blocked_reason) == (
        "inactive", "Ehemaliges Mitglied", None, None, None, None)
    assert m.anonymized_at is not None and m.deactivated_at is not None
    assert q(owner, "SELECT body FROM message WHERE id = :i", i=msg) == [("" if erase else "Hallo",)]
    rows = [r for r in q(owner, "SELECT * FROM app_account_block") if r.id not in have]
    try:
        assert len(rows) == 1
        b = rows[0]
        assert (b.ext_hash, b.mail_hashes, b.missing_since, b.released) == (ext_hash(ext), [], None, False)
        held = account_block.unseal(b.sealed)
        assert held["app_blocked_reason"] == "Ton" and held["app_blocked_at"]
        assert sorted(s["kind"] for s in held["sanctions"]) == ["block", "mute"]  # nur, was noch gilt
        # nichts, was sich mit Audit-Log oder Person abgleichen ließe: keine Zeit, kein Grund, auch nicht im Chiffrat
        assert set(b._mapping) == {"id", "key_id", "ext_hash", "mail_hashes", "sealed", "missing_since", "released"}
        assert int.from_bytes(base64.urlsafe_b64decode(b.sealed)[1:9]) == 0
        blob = json.dumps(dict(b._mapping), default=str)
        assert not any(x in blob for x in (str(mid), ext, address, "Paula", str(ADA))), "Klartext im Sperreintrag"
        # Gerät, das bis jetzt offline war: Sitzung weg, der Command wirkt nicht
        r = client.post("/api/v1/commands/profile.set_display_name", json={"display_name": "Paula"},
                        headers=bearer(old) | {"Idempotency-Key": str(uuid7())})
        assert r.status_code == 401
        # Abschlussmail: übersteht einen Ausfall, danach ist die Adresse weg
        monkeypatch.setattr(lifecycle, "send_mail", lambda _m: (_ for _ in ()).throw(OSError("aus")))
        assert lifecycle.send_goodbyes([address], soon) == 0
        assert q(owner, "SELECT next_at FROM goodbye_mail WHERE email = :e", e=address) == [
            (soon + timedelta(minutes=10),)]
        sent = []
        monkeypatch.setattr(lifecycle, "send_mail", sent.append)
        assert lifecycle.send_goodbyes([address], soon) == 0  # erst in 10 Minuten wieder
        assert lifecycle.send_goodbyes([address], soon + timedelta(minutes=10)) == 1
        assert sent[0]["To"] == address and "Mitgliedschaft im Verein" in sent[0].get_body(("plain",)).get_content()
        assert q(owner, "SELECT count(*) FROM goodbye_mail WHERE email = :e", e=address)[0][0] == 0
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM app_account_block WHERE id = ANY(:i)"), {"i": [r.id for r in rows]})
            c.execute(text("DELETE FROM goodbye_mail WHERE email = :e"), {"e": address})


@pytest.mark.parametrize("erase", [True, False])
def test_link_card_and_problem_report_go_with_the_account(owner, erase):
    """Karte und Vorschaubild (0048) hängen an der Nachricht: weg mit „Inhalte löschen“, sonst bleiben beide. Der
    Fehlerbericht (0060) und die Mitteilungen der App gehen immer. Eine Meldung kopiert die Karte nie."""
    mid, msg, img, bug = make_member(owner, "karte"), uuid7(), uuid7(), uuid7()
    with owner.begin() as c:
        c.execute(text("""INSERT INTO file (id, uploaded_by, kind, purpose, mime, size, name, key_base, variants)
                          VALUES (:f, :m, 'image', 'link_preview', 'image/webp', 10, 'vorschau.webp', :k,
                                  '["preview"]')"""), {"f": img, "m": mid, "k": f"pytest/{img}"})
        c.execute(text("""INSERT INTO message (id, conversation_id, author_id, body, link_preview)
                          VALUES (:i, :c, :m, 'https://a.example.org/x', CAST(:p AS jsonb))"""),
                  {"i": msg, "c": stable("channel", SCHWIMMEN), "m": mid, "p": json.dumps(
                      {"url": "https://a.example.org/x", "title": "Kartentitel", "image": str(img)})})
        c.execute(text("""INSERT INTO problem_report (id, member_id, note, data)
                          VALUES (:i, :m, 'Paula war es', '{}')"""), {"i": bug, "m": mid})
        c.execute(text("""INSERT INTO push_subscription (id, member_id, endpoint, p256dh, auth)
                          VALUES (:i, :m, :e, :k, :a)"""),
                  {"i": uuid7(), "m": mid, "e": f"https://push.example.org/{mid}", "k": "k" * 87, "a": "a" * 22})
    with tx(MIA) as c:
        snapshot = moderation.MessageTarget().resolve(c, MIA, msg).snapshot
    assert snapshot["body"] == "https://a.example.org/x" and "Kartentitel" not in json.dumps(snapshot, default=str)
    with owner.connect() as c:
        t = c.begin()
        try:
            files = lifecycle.build_export(c, mid)
            assert files["nachrichten.json"][0]["linkvorschau"]["title"] == "Kartentitel"
            assert [f["purpose"] for f in files["dateien.json"]] == ["link_preview"]
            assert files["fehlerberichte.json"][0]["note"] == "Paula war es"
            overdue(c, mid, erase)
            assert lifecycle.anonymize_member(c, mid) is not None
            card = c.execute(text("SELECT link_preview FROM message WHERE id = :i"), {"i": msg}).scalar()
            purge = c.execute(text("SELECT purge_after <= now() FROM file WHERE id = :f"), {"f": img}).scalar()
            assert (card, purge) == (None, True) if erase else (card["title"], purge) == ("Kartentitel", None)
            for table in ("problem_report", "push_subscription"):
                assert not c.execute(text(f"SELECT 1 FROM {table} WHERE member_id = :m"), {"m": mid}).first(), table
        finally:
            t.rollback()


def test_nothing_of_the_person_remains_in_texts_of_others(owner, client):
    """Eindeutige Marker überall, wo die Person schreibt oder genannt wird, danach die ganze Datenbank durchsucht.
    Was bleibt, steht in der App, auf /delete-account und in docs/betrieb/datenschutz.md; wer hier etwas ergänzt,
    dort auch."""
    tag = str(uuid7())[-10:]
    name, words = f"Jürgen Marke{tag}", f"inhalt{tag}"
    mid = make_member(owner, "marke")
    past = make_occurrence(owner, -50)
    commit(owner, past, mid, "going")
    msg, ride, news, report = (uuid7() for _ in range(4))
    longer, same = make_member(owner, "laenger"), make_member(owner, "gleich")
    same_msg = uuid7()
    with owner.begin() as c:
        for m, n in ((mid, name), (longer, f"{name} junior"), (same, name)):
            c.execute(text("UPDATE member SET display_name = :n, last_name = :n WHERE id = :m"), {"n": n, "m": m})
        c.execute(text("INSERT INTO message (id, conversation_id, author_id, body) VALUES (:i, :c, :m, :b)"),
                  {"i": msg, "c": stable("channel", SCHWIMMEN), "m": mid, "b": words})
        c.execute(text("UPDATE commitment SET comment = :w WHERE occurrence_id = :o"), {"w": words, "o": past})
        c.execute(text("""INSERT INTO commitment_guest (id, commitment_id, occurrence_id, host_member_id, pos, name,
                                                        note)
                          SELECT gen_random_uuid(), id, occurrence_id, member_id, 0, :w, :w FROM commitment
                          WHERE occurrence_id = :o"""), {"w": words, "o": past})
        c.execute(text("""INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, seats, note)
                          VALUES (:r, :o, :m, now() - interval '2 days', :w, 3, :w)"""),
                  {"r": ride, "o": past, "m": mid, "w": words})
        # bleibt, solange der Auftraggeber nichts anderes entscheidet
        c.execute(text("""INSERT INTO news_post (id, author_id, title, body, audience, published)
                          VALUES (:i, :m, :w, :w, 'club', false)"""), {"i": news, "m": mid, "w": f"news-{words}"})
        c.execute(text("""INSERT INTO report (id, target_type, target_id, target_author_id, reporter_id, reason, scope,
                                              snapshot)
                          VALUES (:i, 'message', :t, :m, :r, 'insult', 'club', CAST(:s AS jsonb))"""),
                  {"i": report, "t": msg, "m": mid, "r": TOM, "s": json.dumps({"body": f"beleg-{words}"})})
        # Nachricht einer anderen Person gleichen Namens: Ihre Meldung bleibt
        c.execute(text("INSERT INTO message (id, conversation_id, author_id, body) VALUES (:i, :c, :m, 'Hallo')"),
                  {"i": same_msg, "c": stable("channel", SCHWIMMEN), "m": same})
        c.execute(text("""INSERT INTO notification (id, member_id, type, title, message_id)
                          VALUES (gen_random_uuid(), :t, 'pytest', :a, :i)"""),
                  {"t": TOM, "a": f"{name} schreibt", "i": same_msg})
        bells = [(f"{name} hat dich erwähnt", None), ("Neuigkeit", f"{name}: Termin"), (f"Von {name} junior", None)]
        for title, body in bells:
            c.execute(text("""INSERT INTO notification (id, member_id, type, title, body)
                              VALUES (gen_random_uuid(), :t, 'pytest', :a, :b)"""), {"t": TOM, "a": title, "b": body})
        # Die Zusammenfassung wartet noch: Den Inhalt verschickter leert der Worker nebenbei (digest.housekeeping)
        for rule, status, body in (("pytest", "sent", name),
                                   ("digest", "pending", json.dumps({"items": [{"text": f"{name}: Hallo"}]}))):
            c.execute(text("""INSERT INTO notification_delivery (id, member_id, rule_key, channel, title, body, status,
                                                                 not_before, bundle_title)
                              VALUES (gen_random_uuid(), :t, :r, 'mail', :n, :b, :s, now() + interval '1 day', :n)"""),
                      {"t": TOM, "r": rule, "n": f"Neue Nachricht von {name}", "b": body, "s": status})
    r = client.post("/api/v1/me/deletion-request", json={"erase_messages": True, "note": words},
                    headers=bearer(token_for(mid)))
    assert r.status_code == 200
    eventually(lambda: q(owner, """SELECT 1 FROM notification WHERE member_id = :a
                                   AND title || coalesce(body, '') LIKE :n""", a=ADA, n=f"%{name}%"))
    delete_account(client, mid)
    with owner.begin() as c:
        overdue(c, mid)
        assert lifecycle.anonymize_member(c, mid) is not None

    found: dict[str, set[str]] = {}
    with owner.connect() as c:
        for table in c.execute(text("""SELECT table_name FROM information_schema.tables
                                       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'""")).scalars().all():
            for row in c.execute(text(f"""SELECT to_jsonb(x)::text FROM "{table}" x WHERE to_jsonb(x)::text LIKE :t
                                          OR replace(to_jsonb(x)::text, '\\', '') LIKE :u"""),
                                 {"t": f"%{tag}%", "u": f"%Marke{tag}%"}).scalars():
                if not any(x in row for x in (f"{name} junior", str(same), str(same_msg))):
                    found.setdefault(table, set()).add(row)
    try:
        assert set(found) == {"news_post", "report"}, found
        assert all(name not in row and f"Marke{tag}" not in row for rows in found.values() for row in rows)
        mine = q(owner, "SELECT title, body FROM notification WHERE type = 'pytest' AND member_id = :t", t=TOM)
        assert set(mine) == {(f"{name} schreibt", None), ("Ehemaliges Mitglied hat dich erwähnt", None),
                             ("Neuigkeit", "Ehemaliges Mitglied: Termin"), (f"Von {name} junior", None)}
        # die Zusage und die Zahl der Gäste bleiben, ohne Text
        assert q(owner, "SELECT member_id, status, comment FROM commitment WHERE occurrence_id = :o", o=past) == [
            (mid, "going", None)]
        assert q(owner, "SELECT name, note FROM commitment_guest WHERE occurrence_id = :o", o=past) == [("Gast", None)]
        digest = q(owner, """SELECT body FROM notification_delivery WHERE rule_key = 'digest' AND member_id = :t
                             AND title = 'Neue Nachricht von Ehemaliges Mitglied'""", t=TOM)[0][0]
        assert json.loads(digest) == {"items": [{"text": "Ehemaliges Mitglied: Hallo"}]}
    finally:
        with owner.begin() as c:
            for sql in ("DELETE FROM notification WHERE type = 'pytest'",
                        "DELETE FROM notification_delivery WHERE rule_key = 'pytest'",
                        """DELETE FROM notification_delivery WHERE rule_key = 'digest'
                           AND title = 'Neue Nachricht von Ehemaliges Mitglied'""",
                        "DELETE FROM app_account_block WHERE ext_hash = :x",
                        "DELETE FROM goodbye_mail WHERE email LIKE 'pytest.marke.%'"):
                c.execute(text(sql), {"x": ext_hash(f"PY-{mid}")} if ":x" in sql else {})
            c.execute(text("DELETE FROM report WHERE id = :r"), {"r": report})
            c.execute(text("DELETE FROM news_post WHERE id = :n"), {"n": news})


def _render(locale: str, key: str, **names: str) -> str:
    return re.sub(r"\{(\w+)\}", lambda x: names.get(x[1], "3. Mai"), i18n.template(locale, key))


def _slots():
    return [(rule, col, key, var, loc) for rule, cols in forget_name.SLOTS.items() for col, slots in cols.items()
            for key, var in slots for loc in ("de", "en")]


def test_single_word_name_is_replaced_only_where_the_app_inserts_it(owner):
    """„Mai“ und „Training“ sind gültige Anzeigenamen; Titel und Texte anderer bleiben, eingesetzte Namen gehen."""
    foreign = [("event_new", "Neues Training: Kraulen", "Das Training am Montag, 3. Mai"),
               ("news_new", "Neuigkeit: Mai-Lauf", "Ole: Training im Mai: wer kommt?"),
               ("carpool_new", "Neue Mitfahrt", "Training: Ole fährt Sa., 3. Mai ab Mai-Platz, voll"),
               ("chat_message", "Ole in Training", "Training: Mai"),
               ("direct_message", "Neue Nachricht von Mai Muster", "Mai"),
               ("reminder", "Erinnerung: Mai", "Training")]
    for name in ("Mai", "Training"):
        with owner.connect() as c:
            t = c.begin()
            try:
                me = uuid7()
                c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, status)
                                  VALUES (:i, :n, 'Nele', 'Neumond', 'active')"""), {"i": me, "n": name})
                want = {}

                def add(rule, title, body=None, expected=None, c=c, want=want):
                    for table, col in (("notification", "type"), ("notification_delivery", "rule_key")):
                        i, extra = uuid7(), table == "notification_delivery"
                        c.execute(text(f"""INSERT INTO {table} (id, member_id, {col}, title, body
                                             {", channel, status, bundle_title" if extra else ""})
                                           VALUES (:i, :t, :r, :a, :b {", 'mail', 'sent', :u" if extra else ""})"""),
                                  {"i": i, "t": TOM, "r": rule, "a": title, "b": body} 
                                  | ({"u": None} if extra else {}))
                        want[i] = expected or (title, body)

                for rule, title, body in foreign:
                    add(rule, title, body)
                gone = "Ehemaliges Mitglied"
                for rule, col, key, var, loc in _slots():
                    before, after = (_render(loc, key, **{var: n}) for n in (name, gone))
                    if col == "title":
                        add(rule, before, "3. Mai", expected=(after, "3. Mai"))
                    elif col == "body":  # mit Anhang wie dem Grund einer Absage, wo der Name nicht am Ende steht
                        tail = "" if before.endswith(name) else " – Training"
                        add(rule, "Training", before + tail, expected=("Training", after + tail))
                add("direct_message", "Neue Nachricht von Nele Neumond", "Nele Neumond, Mai",
                    expected=(f"Neue Nachricht von {gone}", f"{gone}, Mai"))
                bundle, digest = uuid7(), uuid7()
                sections = {"news": [{"title": name, "text": f"{name}: Hallo", "author": name,
                                      "url": "/news/1"}],
                            "rides": [{"title": name, "driver": name, "url": "/events/1"}],
                            "unread": [{"title": f"Direktnachricht von {name}", "author": name, "text": name,
                                        "url": "/chats/1"},
                                       {"title": name, "author": "Ole", "text": name, "url": "/chats/2"}]}
                raw = json.dumps({"freq": "daily", "sections": sections})
                for i, rule, body, title in ((bundle, "direct_message", None, "{n} neue Nachrichten von " + name),
                                             (digest, "digest", raw, None)):
                    c.execute(text("""INSERT INTO notification_delivery (id, member_id, rule_key, channel, status,
                                                                         title, body, bundle_title)
                                      VALUES (:i, :t, :r, 'mail', 'sent', 'Training', :b, :u)"""),
                              {"i": i, "t": TOM, "r": rule, "b": body, "u": title})

                forget_name.forget_name(c, me, {name, "Nele Neumond"})
                got = {r.id: (r.title, r.body) for r in c.execute(text("""
                    SELECT id, title, body FROM notification WHERE id = ANY(:i)
                    UNION ALL SELECT id, title, body FROM notification_delivery WHERE id = ANY(:i)"""),
                    {"i": list(want)})}
                assert got == want
                assert c.execute(text("SELECT title, bundle_title FROM notification_delivery WHERE id = :i"),
                                 {"i": bundle}).one() == ("Training", "{n} neue Nachrichten von " + gone)
                for item in (sections["news"][0], sections["unread"][0]):
                    item["author"] = gone
                sections["rides"][0]["driver"] = gone
                sections["unread"][0]["title"] = f"Direktnachricht von {gone}"
                assert json.loads(c.execute(text("SELECT body FROM notification_delivery WHERE id = :i"),
                                            {"i": digest}).scalar_one())["sections"] == sections
            finally:
                t.rollback()


def test_every_template_with_a_name_is_known():
    """Neue Benachrichtigung mit dem Namen einer Person: in `forget_name.SLOTS` eintragen."""
    known = {key for _, _, key, _, _ in _slots()}
    for loc in ("de", "en"):
        catalog = json.loads((Path(clubforge.__file__).parent / f"locales/{loc}/notify.json").read_text())
        used = {f"notify.{k}" for k, v in catalog.items() if re.search(r"\{(author|driver|who)\}", json.dumps(v))}
        assert used <= known, used - known
    assert set(forget_name.SLOTS) <= set(BY_KEY)


def test_block_times_are_rounded_to_the_day(owner):
    """Zurückgeholt: Genaue Zeiten der Sperren führten über das Audit-Log zur anonymisierten Kennung."""
    with owner.connect() as c:
        t = c.begin()
        try:
            old, new, ext = uuid7(), uuid7(), f"PY-{uuid7()}"
            for i in (old, new):
                c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, status)
                                  VALUES (:i, 'Paula', 'Paula', 'Probe', 'active')"""), {"i": i})
            c.execute(text("""UPDATE member SET app_blocked_at = '2026-05-03 14:23:45.678+02',
                                app_blocked_reason = 'Ton'
                              WHERE id = :i"""), {"i": old})
            c.execute(text("""INSERT INTO member_sanction (id, member_id, kind, reason, created_by, created_at, until)
                              VALUES (gen_random_uuid(), :m, 'mute', 'Ton', :a, '2026-05-03 14:23:45.678+02',
                                      now() + interval '9 days')"""), {"m": old, "a": ADA})
            assert account_block.create(c, old, ext)
            bid = c.execute(text("SELECT id FROM app_account_block WHERE ext_hash = :x"),
                            {"x": ext_hash(ext)}).scalar_one()
            account_block.give_back(c, bid, new)
            row = c.execute(text("""
                SELECT m.app_blocked_at = date_trunc('day', o.app_blocked_at) AS blocked,
                       s.created_at = date_trunc('day', p.created_at) AS since,
                       s.until = date_trunc('day', s.until) AND s.until > p.until
                         AND s.until <= p.until + interval '1 day' AS until
                FROM member m, member o, member_sanction s, member_sanction p
                WHERE m.id = :n AND o.id = :o AND s.member_id = :n AND p.member_id = :o"""), {"n": new, "o": old}).one()
            assert row == (True, True, True)
        finally:
            t.rollback()


def test_mail_at_the_start_goes_to_every_address(owner, client):
    """Falls jemand anders am entsperrten Gerät war: Die Person erfährt es sofort und weiß, bis wann es zurückgeht."""
    mid = make_member(owner, "mail")
    first = q(owner, "SELECT email FROM member WHERE id = :m", m=mid)[0][0]
    second = f"zweite.{first}"
    with owner.begin() as c:
        c.execute(text("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                          VALUES (gen_random_uuid(), :m, :e, 'other', 2)"""), {"m": mid, "e": second})
    at = delete_account(client, mid)
    for address in (first, second):
        mail_ = mail_to(address, 30)
        assert at.astimezone(TZ).strftime("%d.%m.%Y") in mail_["Subject"] + mail_["Text"]
        assert "Konto wiederherstellen" in " ".join(mail_["Text"].split()) and "Paula" not in mail_["Text"]
    eventually(lambda: not q(owner, "SELECT 1 FROM goodbye_mail WHERE email = ANY(:e)", e=[first, second]))
    # noch nicht verschickt und schon wiederhergestellt: dann keine Mail mehr; fremde Zeilen bleiben
    other = f"fremd.{first}"
    with owner.begin() as c:
        for e in (first, other):
            c.execute(text("""INSERT INTO goodbye_mail (id, kind, email, locale, started_at, next_at)
                              VALUES (gen_random_uuid(), 'started', :e, 'de', now(), now() + interval '1 hour')"""),
                      {"e": e})
    client.post("/api/v1/me/app-deletion/restore", headers=bearer(token_for(mid)))
    assert q(owner, "SELECT email FROM goodbye_mail WHERE email = ANY(:e)", e=[first, other]) == [(other,)]
    with owner.begin() as c:
        c.execute(text("DELETE FROM goodbye_mail WHERE email = :e"), {"e": other})


def test_one_failing_person_does_not_stop_the_others(owner, monkeypatch, caplog):
    bad, good = make_member(owner, "kaputt"), make_member(owner, "heil")
    real_cancel, real_anon, calls = lifecycle.cancel_future, lifecycle.anonymize_member, []

    def cancel(conn, mid, *a):
        calls.append(mid)
        if mid == bad:
            conn.execute(text("SELECT 1 / 0"))
        return real_cancel(conn, mid, *a)

    occ = make_occurrence(owner, 90)
    monkeypatch.setattr(lifecycle, "cancel_future", cancel)
    commit(owner, occ, bad, "going")
    commit(owner, occ, good, "going")
    monkeypatch.setattr(lifecycle, "_retry_at", {})
    with owner.connect() as c:
        t = c.begin()
        try:
            c.execute(text("UPDATE member SET app_deletion_at = now() WHERE id = ANY(:m)"), {"m": [bad, good]})
            monkeypatch.setattr(lifecycle, "engine", _Nested(c))
            assert lifecycle.cancel_deleted(only=[bad, good]) == 1 and sorted(calls) == sorted([bad, good])
            assert lifecycle.cancel_deleted(only=[bad, good]) == 0 and len(calls) == 2  # erst in 10 Minuten wieder
            assert c.execute(text("SELECT member_id FROM commitment WHERE occurrence_id = :o"),
                             {"o": occ}).scalars().all() == [bad]

            def anonymize(conn, mid, now=None):
                if mid == bad:
                    raise RuntimeError("kaputt")
                return real_anon(conn, mid, now)

            overdue(c, bad)
            overdue(c, good)
            monkeypatch.setattr(lifecycle, "anonymize_member", anonymize)
            monkeypatch.setattr(lifecycle, "delete_zitadel_accounts", lambda _z: 0)
            assert lifecycle.anonymize_due(only=[bad, good]) == 1
            assert "1 von 2 fälligen Personen nicht anonymisiert" in caplog.text
            assert c.execute(text("SELECT id FROM member WHERE id = ANY(:m) AND anonymized_at IS NULL"),
                             {"m": [bad, good]}).scalars().all() == [bad]
        finally:
            t.rollback()


class _Nested:
    """Engine-Ersatz: Jede „Transaktion“ ist ein Savepoint in der des Tests, der laufende Worker sieht nichts davon."""

    def __init__(self, conn):
        self.conn = conn

    def begin(self):
        @contextmanager
        def cm():
            with self.conn.begin_nested():
                yield self.conn
        return cm()

    def connect(self):
        return self.begin()


def test_avatar_is_hidden_during_the_grace_period(owner, client, api_engine):
    mid = make_member(owner, "bild")
    with owner.begin() as c:
        _, aid = privacy.attach(c, mid, "member", mid, purpose="avatar")

    def visible() -> tuple:
        with owner.connect() as c:
            v = Visibility(Dataset.load(c))
        # RLS direkt: Die Datei-Routen antworten ohne S3 mit 503
        with api_engine.begin() as c:
            c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(TOM)})
            rls = c.execute(text("SELECT count(*) FROM attachment WHERE id = :a"), {"a": aid}).scalar_one()
        return (q(owner, "SELECT aud_club FROM attachment WHERE id = :a", a=aid)[0][0], v.attachment(TOM, aid),
                aid in v.synced(TOM)["attachment"], rls == 1)

    def synced() -> bool:
        return str(aid) in initial_sync(POWERSYNC, token_for(TOM))[0].get("attachment", {})

    assert visible() == (True,) * 4
    eventually(synced)
    delete_account(client, mid)
    assert visible() == (False,) * 4
    eventually(lambda: not synced())
    client.post("/api/v1/me/app-deletion/restore", headers=bearer(token_for(mid)))
    assert visible() == (True,) * 4
    eventually(synced)


# ---------------------------------------------------------------- Abgleich, rein über plan()


def kinds(p) -> list[str]:
    return [c["kind"] for c in p.conflicts]


def ops(p) -> dict:
    return {c.record.external_id if c.record else c.member_id: c.op for c in p.changes}


def by_ext(ext: str, **kw) -> Block:
    return Block(uuid7(), ext_hash=ext_hash(ext), **kw)


def by_mail(*addresses: str, **kw) -> Block:
    return Block(uuid7(), mail_hashes=frozenset(mail_hash(a) for a in addresses), **kw)


def test_plan_skips_blocked_people_without_naming_them():
    b, m = by_ext("x1"), by_mail("alt@example.org", "zwei@example.org")
    p = plan({}, [rec("x1", emails=("neu@example.org",)), rec("x2", emails=("zwei@example.org",)),
                  rec("x3", emails=("drei@example.org",))], {}, [b, m])
    assert ops(p) == {"x3": "new"} and p.conflicts == [] and p.suppressed == 2 and p.expired == []
    assert p.learned == {m.id: "x2"}  # ab jetzt zählt die externe ID, eine neue Adresse ändert nichts mehr
    assert "x1" not in json.dumps(member_sync.report(p, {}), default=str)


def test_plan_never_guesses_with_shared_addresses():
    m = by_mail("familie@example.org")
    p = plan({}, [rec("x1", emails=("familie@example.org",)), rec("x2", emails=("familie@example.org",))], {}, [m])
    assert ops(p) == {} and kinds(p) == ["account_block"] * 2 and p.learned == {} and p.expired == []
    # Bestandsmitglied ohne externe ID mit derselben Adresse: weder verknüpft noch deaktiviert
    alive = cur(1, None, emails=("familie@example.org",))
    p = plan({alive.id: alive}, [rec("x1", emails=("familie@example.org",))], {}, [m])
    assert p.changes == [] and kinds(p) == ["account_block"]
    # schon verknüpfte Angehörige stört der Eintrag nicht
    linked = cur(1, "x1", emails=("familie@example.org",), last="Nachx1")
    p = plan({linked.id: linked}, [rec("x1", emails=("familie@example.org",)),
                                   rec("x2", emails=("familie@example.org",))], {}, [m])
    assert p.changes == [] and p.learned == {m.id: "x2"} and "account_block" not in kinds(p)


def test_plan_block_expires_when_the_person_is_gone():
    """Erst nach 30 Tagen ohne die Person: Ein einzelner Lauf ohne sie löscht weder Eintrag noch Sperren."""
    def after(records, days):
        p = plan({}, records, {}, [b := by_ext("x1", missing_days=days)])
        return [name for name in ("missing", "present", "expired") if getattr(p, name) == [b.id]]

    left = [rec("x1", active=False), rec("x2")]
    for records in ([rec("x2")], left):
        assert [after(records, d) for d in (None, 0, 29, 30)] == [["missing"]] * 3 + [["expired"]]
    assert after([rec("x1"), rec("x2")], 45) == ["present"]  # wieder da: Die Frist beginnt von vorn
    for records in ([], [rec("x1", active=False)]):  # leere Quelle sagt nichts
        assert after(records, 45) == []


def test_plan_changed_address_without_external_id_is_not_recognised():
    """Grenze des Verfahrens: Wer ohne externe ID gelöscht hat und noch vor dem ersten Abgleich danach alle Adressen
    ändert, gilt als neue Person."""
    m = by_mail("alt@example.org")
    p = plan({}, [rec("x1", emails=("neu@example.org",))], {}, [m])
    assert ops(p) == {"x1": "new"} and p.missing == [m.id]


def test_plan_released_person_comes_back():
    b = by_ext("x1", released=True)
    p = plan({}, [rec("x1", emails=("a@example.org",))], {}, [b])
    assert ops(p) == {"x1": "new"} and p.returning == {p.changes[0].member_id: b.id} and p.suppressed == 0
    # von Hand wieder angelegt (CLI) und dann freigegeben: verknüpft statt doppelt
    alive = cur(1, None, emails=("a@example.org",))
    p = plan({alive.id: alive}, [rec("x1", emails=("a@example.org",), n=1)], {}, [b])
    assert ops(p) == {"x1": "update"} and p.returning == {alive.id: b.id}


def test_plan_after_secret_key_change_holds_new_people_back():
    b = dataclasses.replace(by_ext("x1"), readable=False)
    known = cur(1, "x9", emails=("n@example.org",), last="Alt")
    p = plan({known.id: known}, [rec("x1"), rec("x2"), rec("x9", emails=("n@example.org",))], {}, [b])
    assert ops(p) == {"x9": "update"}  # Bestand läuft weiter
    assert p.held_back == 2 and p.expired == [] and kinds(p) == ["account_block"]


# ---------------------------------------------------------------- Abgleich in der Wegwerf-Datenbank


def run_py(db: str, code: str, **env) -> str:
    r = subprocess.run(["python", "-c", code], env=msrc._env(db) | env, capture_output=True, text=True, cwd="/app")
    assert r.returncode == 0, f"{r.stdout}\n{r.stderr}"
    return r.stdout.strip()


ANONYMIZE = "from clubforge import lifecycle; print(lifecycle.anonymize_due())"


@needs_db
def test_delete_and_sync_end_to_end(ms_db, ms):
    """Der ganze Weg mit echtem Abgleich: Bedenkzeit, Anonymisierung, keine Neuanlage, Rückkehr mit Sperre."""
    base = [f"{i};Vor{i};Nach{i};aktiv;2020;{mail(f'm{i}')};;" for i in range(1, 30)]

    def sync(first: str | None) -> dict:
        rows = msrc.csv_rows(*base, *([first] if first else []))
        status, stats, _ = msrc.run_csv(ms_db, ms, rows, dry_run=False)
        assert status == "ok"
        return stats

    def people(ext: str = "900") -> list:
        return q(ms, """SELECT id, app_deletion_at, app_blocked_reason, status, last_name FROM member
                        WHERE external_id = :x""", x=ext)

    with ms.begin() as c:
        c.execute(text("UPDATE member_source SET kind = 'csv' WHERE id = 1"))
    row = f"900;Paula;Probe;aktiv;2020;{mail('paula')};;"
    assert sync(row)["new"] == 30
    paula = people()[0].id
    other = q(ms, "SELECT id FROM member WHERE external_id = '1'")[0][0]
    with ms.begin() as c:
        c.execute(text("UPDATE member SET app_deletion_at = now() - interval '1 day' WHERE id = :m"), {"m": paula})
    # Abgleich in der Bedenkzeit: ändert Daten, stellt aber nichts wieder her
    assert sync(row.replace("Probe", "Neu"))["updated"] == 1
    p = people()[0]
    assert p.last_name == "Neu" and p.app_deletion_at is not None and p.status == "active"
    # fehlt und kommt wieder: weiter in der Bedenkzeit
    sync(None)
    assert people()[0].status == "inactive"
    sync(row)
    assert (people()[0].status, people()[0].app_deletion_at is not None) == ("active", True)

    with ms.begin() as c:
        c.execute(text("""UPDATE member SET app_deletion_at = now() - interval '31 days', app_blocked_at = now(),
                            app_blocked_reason = 'Ton' WHERE id = :m"""), {"m": paula})
        c.execute(text("""INSERT INTO member_sanction (id, member_id, kind, reason, created_by, until)
                          VALUES (:i, :m, 'mute', 'Ton', :o, now() + interval '9 days')"""),
                  {"i": uuid7(), "m": paula, "o": other})
    assert run_py(ms_db, ANONYMIZE) == "1"
    # neue Adresse hilft nicht, die externe ID zählt; ein Probelauf ändert am Eintrag nichts
    assert msrc.run_csv(ms_db, ms, msrc.csv_rows(*base), dry_run=True)[0] == "ok"
    moved = row.replace(mail("paula"), mail("paula-neu"))
    s = sync(moved)
    assert (s["new"], s["suppressed"], people()) == (0, 1, [])

    # Schlüssel gewechselt: Eintrag bleibt, niemand Neues kommt dazu, bis ein Admin entscheidet
    content = msrc.csv_rows(*base, moved)
    rid = uuid7()
    with ms.begin() as c:
        c.execute(text("""INSERT INTO sync_run (id, source, dry_run, trigger, input, input_hash)
                          VALUES (:id, 'csv', false, 'manual', :i, 'x')"""), {"id": rid, "i": content})
    run_py(ms_db, f"from uuid import UUID; from clubforge import member_sync; member_sync.execute(UUID('{rid}'))",
           CF_SECRET_KEY="QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWY=")
    s = q(ms, "SELECT stats FROM sync_run WHERE id = :id", id=rid)[0][0]
    assert (s["new"], s["held_back"], people()) == (0, 1, [])
    assert q(ms, "SELECT count(*) FROM app_account_block")[0][0] == 1

    # zurückgeholt: neu angelegt, die Sperren gelten weiter
    with ms.begin() as c:
        c.execute(text("UPDATE app_account_block SET released = true"))
    assert sync(moved)["new"] == 1
    back = people()[0]
    assert back.id != paula and back.app_deletion_at is None and back.app_blocked_reason == "Ton"
    assert q(ms, "SELECT kind, reason FROM member_sanction WHERE member_id = :m", m=back.id) == [("mute", "Ton")]
    assert q(ms, "SELECT count(*) FROM app_account_block")[0][0] == 0

    # noch einmal gelöscht, dann aus dem Verein: der Eintrag verfällt mit dem Austritt
    with ms.begin() as c:
        c.execute(text("UPDATE member SET app_deletion_at = now() - interval '31 days' WHERE id = :m"), {"m": back.id})
    assert run_py(ms_db, ANONYMIZE) == "1"
    assert q(ms, "SELECT count(*) FROM app_account_block")[0][0] == 1
    assert sync(None)["blocks_expired"] == 0
    assert q(ms, "SELECT missing_since IS NOT NULL FROM app_account_block") == [(True,)]
    # ein Lauf ohne sie war ein Fehler in der Quelle: weiter nicht angelegt, die Frist beginnt von vorn
    assert sync(moved)["suppressed"] == 1
    assert q(ms, "SELECT missing_since FROM app_account_block") == [(None,)]
    sync(None)
    with ms.begin() as c:
        c.execute(text("UPDATE app_account_block SET missing_since = current_date - 30"))
    assert sync(None)["blocks_expired"] == 1
    assert q(ms, "SELECT count(*) FROM app_account_block")[0][0] == 0


# ---------------------------------------------------------------- Verwaltung


@needs_db
def test_second_to_last_admins_cannot_leave_together(ms_db, ms):
    """Zwei Vereins-Admins löschen gleichzeitig: Die zweite wartet auf die erste und bekommt `last_admin`."""
    a, b = uuid7(), uuid7()
    with ms.begin() as c:
        c.execute(text("UPDATE member SET is_club_admin = false WHERE is_club_admin"))
        for m in (a, b):
            c.execute(text("""INSERT INTO member (id, display_name, first_name, last_name, status, is_club_admin)
                              VALUES (:i, 'Paula Probe', 'Paula', 'Probe', 'active', true)"""), {"i": m})

    def leave(m: UUID) -> str:
        try:
            with ms.begin() as c:
                check_not_last_admin(c, m)
                c.execute(text("UPDATE member SET app_deletion_at = now() WHERE id = :m"), {"m": m})
        except Problem as e:
            return e.code
        return "ok"

    try:
        with ThreadPoolExecutor(1) as pool:
            with ms.begin() as c:
                check_not_last_admin(c, a)
                c.execute(text("UPDATE member SET app_deletion_at = now() WHERE id = :m"), {"m": a})
                second = pool.submit(leave, b)
                time.sleep(1)
                assert not second.done(), "wartet nicht auf die Zeilen der Admins"
            assert second.result(20) == "last_admin"
    finally:
        with ms.begin() as c:
            for sql in ("DELETE FROM rudel_membership WHERE member_id = ANY(:m)",
                        "DELETE FROM member WHERE id = ANY(:m)"):
                c.execute(text(sql), {"m": [a, b]})


# ---------------------------------------------------------------- Zusammenspiel mit Prüfung und Anwesenheit


def test_reviews_go_to_the_club_when_the_only_group_admin_left(owner):
    mid = make_member(owner, "leitung")
    in_group(owner, mid)
    scope = text("SELECT cf_report_scope(:m, :r)")
    with owner.connect() as c:
        t = c.begin()
        try:
            c.execute(text("""UPDATE rudel_membership SET role = CASE WHEN member_id = :m THEN 'admin' ELSE 'member' END
                              WHERE rudel_id = :r"""), {"m": mid, "r": SCHWIMMEN})
            assert c.execute(scope, {"m": MIA, "r": SCHWIMMEN}).scalar() == "rudel"
            c.execute(text("UPDATE member SET app_deletion_at = now() WHERE id = :m"), {"m": mid})
            assert c.execute(scope, {"m": MIA, "r": SCHWIMMEN}).scalar() == "club"
        finally:
            t.rollback()


def test_erase_takes_images_under_review_and_the_report_can_be_closed(owner, client):
    """„Inhalte löschen“ wartet nicht auf die Moderation: gemeldete und wartende Bilder gehen sofort. Die Meldung behält
    ihren Beleg ohne Bild und lässt sich weiter entscheiden."""
    mid, msg, rid = make_member(owner, "pruefung"), uuid7(), uuid7()
    files = {}
    with owner.begin() as c:
        have = set(c.execute(text("SELECT id FROM app_account_block")).scalars())
        c.execute(text("INSERT INTO message (id, conversation_id, author_id, body) VALUES (:id, :c, :m, 'Hallo')"),
                  {"id": msg, "c": stable("channel", SCHWIMMEN), "m": mid})
        for state in ("reported", "pending"):
            fid, aid = privacy.attach(c, mid, "message", msg)
            c.execute(text("UPDATE attachment SET kind = 'image', review_state = :s WHERE id = :a"),
                      {"s": state, "a": aid})
            files[state] = fid
        c.execute(text("""INSERT INTO report (id, target_type, target_id, target_author_id, conversation_id,
                                              reporter_id, reason, scope, snapshot)
                          VALUES (:i, 'message', :t, :m, :c, :o, 'other',
                                  'club', '{"body": "Hallo"}')"""),
                  {"i": rid, "t": msg, "m": mid, "c": stable("channel", SCHWIMMEN), "o": OLE})
        overdue(c, mid)
        assert lifecycle.anonymize_member(c, mid) is not None
    try:
        assert q(owner, "SELECT count(*) FROM attachment WHERE created_by = :m", m=mid)[0][0] == 0
        assert q(owner, "SELECT bool_and(purge_after <= now()) FROM file WHERE id = ANY(:f)",
                 f=list(files.values()))[0][0]
        assert q(owner, "SELECT status, snapshot->>'body' FROM report WHERE id = :i", i=rid) == [("open", "Hallo")]
        assert client.get(f"/api/v1/reports/{rid}", headers=bearer(token_for(ADA))).status_code == 200
        r = client.post("/api/v1/commands/report.decide",
                        json={"report_id": str(rid), "remove": {"reason": "Ton"}},
                        headers=bearer(token_for(ADA)) | {"Idempotency-Key": str(uuid7())})
        assert r.status_code in (200, 202) and r.json()["ok"], r.text
        assert q(owner, "SELECT status FROM report WHERE id = :i", i=rid) == [("actioned",)]
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM app_account_block WHERE NOT id = ANY(:h)"), {"h": list(have)})
            c.execute(text("DELETE FROM goodbye_mail WHERE email LIKE 'pytest.pruefung.%'"))
            c.execute(text("DELETE FROM audit_log WHERE target_id = :t"), {"t": msg})


@pytest.mark.parametrize("erase", [True, False])
def test_attendance_during_and_after_the_grace_period(owner, erase):
    mid = make_member(owner, "dabei")
    in_group(owner, mid)
    old, fresh, other = (make_occurrence(owner, -h) for h in (5, 6, 7))

    def mark(c, occ, present=True):
        return attendance.attendance_set(c, ADA, attendance.AttendanceSet(occurrence_id=occ, member_id=mid,
                                                                          present=present))

    with owner.connect() as c:
        t = c.begin()
        try:
            for occ in (old, other):
                assert mark(c, occ)["present"] is True
            c.execute(text("UPDATE member SET app_deletion_at = now() WHERE id = :m"), {"m": mid})
            with pytest.raises(Problem) as e:
                mark(c, fresh)
            assert e.value.code == "not_in_audience"
            time.sleep(0.01)
            assert mark(c, other, False)["present"] is False  # Berichtigen geht weiter
            assert c.execute(text("SELECT count(*) FROM attendance WHERE member_id = :m"), {"m": mid}).scalar() == 2
            overdue(c, mid, erase)
            assert lifecycle.anonymize_member(c, mid) is not None
            for table in ("attendance", "attendance_withdrawn"):
                assert not c.execute(text(f"SELECT 1 FROM {table} WHERE member_id = :m"), {"m": mid}).first()
            totals = {r.id: (r.present, r.absent) for r in c.execute(
                text("SELECT id, present, absent FROM attendance_total WHERE id = ANY(:o)"), {"o": [old, other]})}
            assert totals == {old: (1, 0), other: (0, 1)}
            with pytest.raises(Problem):
                mark(c, old)
        finally:
            t.rollback()


def test_migration_down_restores_the_functions_and_up_again(empty_db):
    """0050 ersetzt Funktionen und Trigger anderer Migrationen; der Rückweg bringt genau deren Stand zurück."""
    name, dsn = empty_db

    def state() -> set:
        with psycopg.connect(dsn) as c:
            return set(c.execute("""
                SELECT pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') FROM pg_proc p
                WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'cf\\_%' AND p.prokind = 'f'
                UNION ALL SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal""").fetchall())

    alembic(name, "upgrade", "0051")
    before = state()
    alembic(name, "upgrade", "head")
    after = state()
    with psycopg.connect(dsn) as c:
        c.execute("INSERT INTO member (id, display_name, first_name, last_name, app_deletion_at) "
                  "VALUES (%s, 'B', 'B', 'B', now())", (uuid7(),))
    alembic(name, "downgrade", "0051")
    assert state() == before
    alembic(name, "upgrade", "head")
    assert state() == after != before
    alembic(name, "downgrade", "0047")
    alembic(name, "upgrade", "head")
    assert state() == after


def test_admin_releases_by_identifier(owner, client):
    tag = str(uuid7())
    ids = [uuid7() for _ in range(3)]
    with owner.begin() as c:
        for i, key, ext, mails in ((ids[0], account_block.key_id(), ext_hash(f"PY-{tag}"), []),
                                   (ids[1], account_block.key_id(), None, [mail_hash(f"{tag}@example.org")]),
                                   (ids[2], "alter-schluessel", "egal", [])):
            c.execute(text("""INSERT INTO app_account_block (id, key_id, ext_hash, mail_hashes)
                              VALUES (:i, :k, :x, :m)"""), {"i": i, "k": key, "x": ext, "m": mails})
    base, ada = "/api/v1/admin/app-accounts", bearer(token_for(ADA))
    try:
        for method, path in (("GET", base), ("POST", f"{base}/release"), ("POST", f"{base}/discard-unreadable")):
            r = client.request(method, path, headers=bearer(token_for(MIA)),
                               json={"identifier": "x"} if method == "POST" else None)
            assert r.status_code == 403, path
        n = client.get(base, headers=ada).json()
        assert n["blocked"] >= 2 and n["unreadable"] >= 1
        assert client.post(f"{base}/release", json={"identifier": "gibt-es-nicht"}, headers=ada).status_code == 404
        for value in (f" PY-{tag} ", f"{tag.upper()}@Example.org"):
            assert client.post(f"{base}/release", json={"identifier": value}, headers=ada).json() == {"released": 1}
        assert client.get(base, headers=ada).json()["released"] >= 2
        assert client.post(f"{base}/discard-unreadable", headers=ada).json()["discarded"] >= 1
        assert not q(owner, "SELECT 1 FROM app_account_block WHERE id = :i", i=ids[2])
        # das Protokoll nennt weder Kennung noch Adresse
        assert not q(owner, "SELECT 1 FROM audit_log WHERE CAST(after AS text) || coalesce(note, '') LIKE :t",
                     t=f"%{tag}%")
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM app_account_block WHERE id = ANY(:i)"), {"i": ids})
