"""Seed-Thema triathlon in einer Wegwerf-Datenbank (Migrationen von Grund auf, Seed im Unterprozess, ohne S3), mit
Überlagerungsdatei. Prüft Grundzahlen über zwei Jahre, die Texte und dass die Überlagerung wirkt. Braucht
CF_ADMIN_DB_PASSWORD (Postgres-Superuser); ohne wird übersprungen."""

import json
import os
import subprocess
import uuid

import psycopg
import pytest

from clubforge import seed_triathlon as tri
from clubforge.config import settings
from clubforge.seed import PERSONAS

ADMIN_PW = os.environ.get("CF_ADMIN_DB_PASSWORD")
pytestmark = pytest.mark.skipif(not ADMIN_PW, reason="CF_ADMIN_DB_PASSWORD fehlt")
OVERLAY = {
    "club": {"name": "Ausdauer Probestadt e. V.", "short_name": "AP"},
    "terms": {"group": {"one": "Trainingsgruppe", "other": "Trainingsgruppen", "gender": "f"}},
    "groups": {"langlauf": {"name": "Nordisch", "description": "Skilanglauf und Rollski."}},
    "places": {"hallenbad": {"name": "Stadtbad Probestadt", "address": "Badweg 2, 12345 Probestadt"}},
    "competitions": [{"title": "Probestädter Nachtlauf", "date": "2025-09-12", "time": "20:00", "duration_min": 120,
                      "location": "Altstadt Probestadt", "groups": ["lauf", "triathlon"],
                      "description": "Rundkurs mit Stirnlampe."}],
    "texts": {"topic_ttl": "Absagen kurzfristig", "info_verein": "Wir laufen, schwimmen und fahren Rad."},
}
BAD = "(pytest|e2e|testverein|fiktiv)"


@pytest.fixture(scope="module")
def db(tmp_path_factory):
    name = f"cf_tri_{uuid.uuid4().hex[:8]}"
    dsn = f"host={settings.db_host} user=postgres password={ADMIN_PW}"
    with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
        c.execute(f'CREATE DATABASE "{name}" OWNER cf_owner')
    try:
        with psycopg.connect(f"{dsn} dbname={name}", autocommit=True) as c:
            c.execute("CREATE EXTENSION IF NOT EXISTS pg_search")
        overlay = tmp_path_factory.mktemp("seed") / "verein.json"
        overlay.write_text(json.dumps(OVERLAY, ensure_ascii=False), encoding="utf-8")
        env = {**os.environ, "CF_DB_NAME": name, "CF_DB_USER": settings.db_user, "CF_DB_PASSWORD": settings.db_password,
               "CF_SEED_THEME": "triathlon", "CF_SEED_DATA": str(overlay), "CF_S3_ENDPOINT": ""}
        for args in (["alembic", "upgrade", "head"], ["python", "-m", "clubforge.seed"]):
            r = subprocess.run(args, env=env, capture_output=True, text=True, cwd="/app")
            assert r.returncode == 0, f"{args}: {r.stdout}\n{r.stderr}"
        with psycopg.connect(f"{dsn} dbname={name}") as conn:
            yield conn
    finally:
        with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
            c.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


def one(conn, sql: str, *args):
    return conn.execute(sql, args).fetchone()[0]


def test_groups_and_members(db):
    names = {r[0] for r in db.execute("SELECT name FROM rudel")}
    expected = {g.name for k, g in tri.GROUPS.items() if k != "langlauf"} | {"Nordisch"}
    assert expected <= names
    assert one(db, "SELECT visibility FROM rudel WHERE slug = 'vorstand'") == "private"
    assert 150 <= one(db, "SELECT count(*) FROM member") <= 250
    assert one(db, "SELECT count(*) FROM member WHERE email NOT LIKE '%%@example.org'") == 0
    # Testpersonen: Onboarding erledigt, Regeln bestätigt, jede in vielen Gruppen (Vorführung)
    assert one(db, "SELECT count(*) FROM member m LEFT JOIN member_setting s ON s.member_id = m.id "
                   "WHERE s.onboarded_at IS NULL") == 0
    assert one(db, "SELECT count(*) FROM member m WHERE NOT EXISTS (SELECT 1 FROM rules_acceptance a "
                   "WHERE a.member_id = m.id)") == 0
    groups = {r[0]: r[1] for r in db.execute("""SELECT m.email, array_agg(r.slug) FROM rudel_membership rm
                                                JOIN rudel r ON r.id = rm.rudel_id JOIN member m ON m.id = rm.member_id
                                                WHERE m.email IN (SELECT unnest(%s::text[])) GROUP BY m.email""",
                                             [[e for e, _, _ in PERSONAS.values()]])}
    assert set(groups) == {e for e, _, _ in PERSONAS.values()}
    assert all(len(g) >= 6 for g in groups.values()), groups
    # Beitrittsanfragen der Fixtures: Eva offen, Ole abgelehnt, also beide nicht in „wettkampf“
    assert "wettkampf" not in groups[PERSONAS["eva"][0]] and "wettkampf" not in groups[PERSONAS["ole"][0]]


def test_two_years_of_trainings(db):
    span = db.execute("""SELECT min(start_at) < now() - interval '700 days', max(start_at) > now() + interval '60 days'
                         FROM occurrence o JOIN event e ON e.id = o.event_id WHERE e.rrule IS NOT NULL""").fetchone()
    assert span == (True, True)
    # Loipe nur im Winter, Freiwasser nur im Sommer
    months = {r[0] for r in db.execute("""SELECT DISTINCT extract(month FROM o.original_local_date)::int
                                          FROM occurrence o JOIN event e ON e.id = o.event_id
                                          WHERE e.title = 'Loipentraining'""")}
    assert months and months <= {12, 1, 2}
    months = {r[0] for r in db.execute("""SELECT DISTINCT extract(month FROM o.original_local_date)::int
                                          FROM occurrence o JOIN event e ON e.id = o.event_id
                                          WHERE e.title = 'Freiwasserschwimmen'""")}
    assert months and months <= {6, 7, 8}
    assert one(db, """SELECT count(*) FROM occurrence WHERE in_window <> (start_at >= now() - interval '30 days'
                      AND start_at < now() + interval '12 months')""") == 0
    going = one(db, """SELECT avg(s.going) FROM occurrence_stats s JOIN occurrence o ON o.id = s.id
                       JOIN event e ON e.id = o.event_id
                       WHERE e.title = 'Schwimmtraining' AND o.start_at < now() AND o.cancelled_at IS NULL""")
    assert 4 <= going <= 16
    assert one(db, "SELECT count(*) FROM occurrence WHERE cancel_reason LIKE 'Weihnachtspause%%'") > 0


def test_competitions(db):
    assert one(db, "SELECT count(*) FROM event WHERE title LIKE 'Landesliga Triathlon%%'") >= 8
    assert one(db, "SELECT count(*) FROM event WHERE title LIKE '2. Triathlon-Bundesliga%%'") >= 6
    assert one(db, "SELECT count(*) FROM ride r JOIN occurrence o ON o.id = r.occurrence_id "
                   "JOIN event e ON e.id = o.event_id WHERE e.title LIKE '%%Ligawettkampf%%'") > 0
    loc, groups = db.execute("""SELECT e.location, array_agg(r.slug ORDER BY r.slug) FROM event e
                                JOIN event_rudel er ON er.event_id = e.id JOIN rudel r ON r.id = er.rudel_id
                                WHERE e.title = 'Probestädter Nachtlauf' GROUP BY e.location""").fetchone()
    assert (loc, groups) == ("Altstadt Probestadt", ["lauf", "triathlon"])


def test_messages_old_and_new(db):
    old, new = db.execute("SELECT count(*) FILTER (WHERE NOT in_window), count(*) FILTER (WHERE in_window) "
                          "FROM message").fetchone()
    assert old > 2000 and new > 300
    assert one(db, "SELECT count(*) FROM message WHERE in_window <> (created_at >= now() - interval '90 days')") == 0
    assert one(db, "SELECT count(*) FROM message WHERE created_at < now() - interval '700 days'") > 0
    assert one(db, "SELECT count(DISTINCT conversation_id) FROM message m JOIN conversation c "
                   "ON c.id = m.conversation_id WHERE c.kind = 'channel'") >= 12
    assert one(db, "SELECT count(*) FROM news_post WHERE published_at < now() - interval '365 days'") >= 8
    assert one(db, "SELECT count(*) FROM poll WHERE closed_at IS NOT NULL") >= 6
    assert one(db, "SELECT count(*) FROM message WHERE body ~ '\\{[a-z]+\\}'") == 0


def test_no_test_vocabulary(db):
    hits = db.execute(f"""
        SELECT 'message', body FROM message WHERE body ~* '{BAD}'
        UNION ALL SELECT 'event', title FROM event
          WHERE concat(title, description, location) ~* '{BAD}'
        UNION ALL SELECT 'rudel', name FROM rudel WHERE concat(name, description) ~* '{BAD}'
        UNION ALL SELECT 'news', title FROM news_post WHERE concat(title, body) ~* '{BAD}'
        UNION ALL SELECT 'poll', question FROM poll WHERE question ~* '{BAD}'
        UNION ALL SELECT 'option', label FROM poll_option WHERE label ~* '{BAD}'
        UNION ALL SELECT 'topic', subject FROM conversation WHERE subject ~* '{BAD}'
        UNION ALL SELECT 'place', name FROM place WHERE concat(name, address) ~* '{BAD}'
        UNION ALL SELECT 'rules', body FROM club_rules WHERE concat(body, contact) ~* '{BAD}'
        UNION ALL SELECT 'setting', key FROM club_setting WHERE value::text ~* '{BAD}'
        UNION ALL SELECT 'profile', field FROM member_profile_field WHERE value::text ~* '{BAD}'""").fetchall()
    assert hits == []


def test_overlay_applied(db):
    brand = one(db, "SELECT value FROM club_setting WHERE key = 'brand'")
    assert brand == {"name": "Ausdauer Probestadt e. V.", "short_name": "AP"}
    assert one(db, "SELECT value->'group'->>'one' FROM club_setting WHERE key = 'terms'") == "Trainingsgruppe"
    assert one(db, "SELECT description FROM rudel WHERE slug = 'langlauf'") == "Skilanglauf und Rollski."
    assert one(db, "SELECT address FROM place WHERE name = 'Stadtbad Probestadt'") == "Badweg 2, 12345 Probestadt"
    assert one(db, "SELECT count(*) FROM event e JOIN place p ON p.id = e.place_id "
                   "WHERE p.name = 'Stadtbad Probestadt' AND e.location = 'Stadtbad Probestadt'") > 0
    assert one(db, "SELECT count(*) FROM conversation WHERE subject = 'Absagen kurzfristig'") == 1
    pages = one(db, "SELECT value FROM club_setting WHERE key = 'info_pages'")["pages"]
    assert pages[0]["body"] == "Wir laufen, schwimmen und fahren Rad."
    # Integrationen bleiben aus wie in einem echten Verein (Standard-Seed schaltet sie für die Tests ein)
    assert one(db, "SELECT count(*) FROM club_setting WHERE key = 'modules' AND value ? 'integrations'") == 0
