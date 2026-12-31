"""Verlauf der Einstellungen (`config_history.py`): festhalten, vergleichen, zurücknehmen und verschlüsselte Kopie.

Läuft in einer Wegwerf-Datenbank, weil der Worker des Stacks dieselbe Tabelle schreibt. Google ist ein Fake im
Testprozess; ver- und entschlüsselt wird mit dem echten `age` und einem hier erzeugten Schlüssel."""

import json
import os
import re
import subprocess
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import httpx
import pytest
from sqlalchemy import text

from clubforge import club_admin, club_config, config_history, db, drive, google_groups, notify_recipients
from clubforge.config_history import SECTIONS, CopyFailed, CopyIn, Undo, UndoConfirmed
from clubforge.errors import Problem
from clubforge.ids import uuid7

from .config_history_tables import IGNORED_COLUMNS, NOT_SETTINGS
from .test_documents import Google
from .test_google_groups import Club, eng, role_engine  # noqa: F401

NIGHT = datetime(2027, 1, 10, 2, 30, tzinfo=UTC)  # 3:30 Uhr in Berlin
GEHEIM = "nur-fuer-den-test-geheim"


def who(member):
    return SimpleNamespace(member_id=member)


class History(Club):
    """Verein mit Uhr: Jeder Stand ist eine Nacht später"""

    now = NIGHT

    def night(self):
        self.now += timedelta(days=1)
        return config_history.snapshot_once(self.now)

    def changes(self, snapshot) -> list[dict]:
        return json.loads(json.dumps(config_history.detail(snapshot, who(self.admin))["changes"], default=str))

    def do(self, fn, cmd):
        with db.tx(self.admin) as conn:
            return fn(conn, self.admin, cmd)

    def setting(self, key, value):
        self.do(club_config.config_set, club_config.ConfigSet(key=key, value=value))

    def value(self, key):
        r = self.sql("SELECT value FROM club_setting WHERE key = :k", k=key)
        return r[0].value if r else None

    def preview(self, snapshot, section, key, field=None, member=None):
        return config_history.preview(snapshot, Undo(section=section, key=str(key), field=field),
                                      who(member or self.admin))

    def undo(self, snapshot, section, key, field=None, confirm=None, member=None):
        confirm = confirm or self.preview(snapshot, section, key, field)["confirm"]
        return config_history.undo(snapshot, UndoConfirmed(section=section, key=str(key), field=field,
                                                           confirm=confirm), who(member or self.admin))

    def copy(self):
        return self.sql("SELECT * FROM config_backup")[0]


TABLES = """config_snapshot, club_setting, club_role, place, department, rudel, google_group_map, google_groups_config,
            service_account, webhook_subscription, screen, web_calendar, drive_account, club_rules, domain_event,
            audit_log, member_role, member_source, member"""


@pytest.fixture
def club(eng, monkeypatch):  # noqa: F811
    worker = role_engine(eng, "cf_worker", os.environ["CF_WORKER_DB_PASSWORD"])
    api = role_engine(eng, "cf_api", os.environ["CF_API_DB_PASSWORD"])
    monkeypatch.setattr("clubforge.db.engine", api)
    monkeypatch.setattr("clubforge.config_history.engine", worker)
    c = History(eng, worker, api)
    yield c
    c.sql(f"TRUNCATE {TABLES} CASCADE")
    c.sql("DELETE FROM auth_provider WHERE id <> 'email'")
    c.sql("DELETE FROM config_backup; INSERT INTO config_backup (id) VALUES (1)")
    worker.dispose()
    api.dispose()


def problem(e) -> tuple[int, str]:
    return e.value.status, e.value.code


# ---------------------------------------------------------------- Was festgehalten wird

# Spalten der erfassten Tabellen, die bewusst fehlen: Laufzeit, Zeitstempel, wer es war
RUNTIME = {"id", "created_at", "updated_at", "created_by", "updated_by"}


def columns(eng) -> dict[str, set[str]]:  # noqa: F811
    with eng.connect() as c:
        rows = c.execute(text("""SELECT c.relname, a.attname FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
                                 WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND a.attnum > 0
                                   AND NOT a.attisdropped""")).all()
    out: dict[str, set[str]] = {}
    for t, a in rows:
        out.setdefault(t, set()).add(a)
    return out


def used(table: str) -> str:
    """Alle Abfragen, die diese Tabelle lesen"""
    return " ".join(s.sql for s in SECTIONS.values() if re.search(rf"(FROM|JOIN) {table}\b", s.sql))


def test_every_table_is_assigned(eng):  # noqa: F811
    every = columns(eng)
    read = {t for t in every if used(t)}
    assert not read & NOT_SETTINGS
    assert set(every) - read == NOT_SETTINGS, "Neue Tabelle: in config_history.SECTIONS aufnehmen oder ausnehmen"
    for table in read:
        missing = {c for c in every[table] if not re.search(rf"\b{c}\b", used(table))} - RUNTIME
        assert missing == set(IGNORED_COLUMNS.get(table, ())), f"{table}: neue Spalte aufnehmen oder ausnehmen"


def test_secret_columns_only_as_mark(eng):  # noqa: F811
    for table, cols in columns(eng).items():
        for c in cols:
            if not re.search(r"_enc$|_hash$|secret|token", c) or c == "secret_set_at":
                continue
            sql = used(table)
            # Außerhalb der Prüfmarke kommt die Spalte nicht als Wert vor
            rest = sql.replace(config_history._mark(c), "")
            rest = re.sub(rf"{c} IS (NOT )?NULL", "", rest)
            assert not re.search(rf"\b{c}\b", rest), f"{table}.{c}"


def test_no_secret_in_snapshot_file_or_answer(club, monkeypatch):
    enc = google_groups._fernet().encrypt(GEHEIM.encode()).decode()
    club.sql("""INSERT INTO google_groups_config (id, enabled, service_account_enc, client_email)
                VALUES (:i, true, :s, 'dienst@example.org')""", i=google_groups.CONFIG_ID, s=enc)
    club.sql("""INSERT INTO auth_provider (id, type, label, issuer, client_id, client_secret_enc, enabled)
                VALUES ('verein', 'oidc', 'Verein', 'https://login.example.org', 'cid', :s, true)""", s=enc)
    acc = uuid7()
    club.sql("INSERT INTO service_account (id, name, scopes) VALUES (:i, 'Website', '{}')", i=acc)
    club.sql("""INSERT INTO webhook_subscription (id, account_id, url, secret_enc, event_types)
                VALUES (:i, :a, :u, :s, '{member.joined}')""",
             i=uuid7(), a=acc, u=f"https://hooks.example.org/x/{GEHEIM}", s=enc)
    first = config_history.snapshot_once(club.now)
    club.sql("UPDATE google_groups_config SET service_account_enc = :s", s=enc + "neu")
    club.sql("UPDATE webhook_subscription SET url = :u", u=f"https://hooks.example.org/y/{GEHEIM}")
    second = club.night()
    texts = [r.data for r in club.sql("SELECT data::text AS data FROM config_snapshot")]
    texts += [config_history.download(s, who(club.admin)).body.decode() for s in (first, second)]
    texts.append(json.dumps(club.changes(second)))
    assert not any(x in t for t in texts for x in (GEHEIM, enc))
    assert "hooks.example.org" in texts[0]
    by = {c["section"]: c for c in club.changes(second)}
    assert by["google_groups"]["fields"] == [
        {"field": "service_account", "before": {"secret": True}, "after": {"secret": True}, "revert": "secret"}]
    assert by["webhooks"]["fields"][0]["field"] == "address"
    with pytest.raises(Problem) as e:
        club.preview(second, "google_groups", google_groups.CONFIG_ID, "service_account")
    assert problem(e) == (409, "not_revertable")


def test_private_groups_stay_nameless(club):
    config_history.snapshot_once(club.now)
    club.group("Vertraulicher Kreis")
    s = club.night()
    [c] = club.changes(s)
    assert (c["section"], c["kind"], c["name"]) == ("groups", "added", [])
    assert "Vertraulicher" not in club.sql("SELECT data::text AS d FROM config_snapshot ORDER BY at DESC")[0].d


def test_new_row_only_on_change_and_at_night(club):
    # Vor drei Uhr gilt noch die Nacht davor
    assert config_history.last_night(datetime(2027, 1, 10, 1, 30, tzinfo=UTC)).day == 9
    assert config_history.snapshot_once(club.now)
    assert config_history.snapshot_once(club.now + timedelta(hours=5)) is None
    assert club.night() is None  # nichts geändert
    club.role("Pressewart:in")
    assert config_history.snapshot_once(club.now + timedelta(hours=1)) is None  # erst wieder nachts
    config_history.now(who(club.admin))  # oder wenn jemand darum bittet
    assert config_history.snapshot_once(club.now + timedelta(hours=2))
    assert club.copy().requested_at is None


def test_old_snapshots_go_but_latest_stays(club):
    config_history.snapshot_once(club.now)
    club.now += timedelta(days=800)
    assert club.night() is None and len(club.sql("SELECT 1 FROM config_snapshot")) == 1
    club.role()
    assert club.night() and len(club.sql("SELECT 1 FROM config_snapshot")) == 1


def test_missing_log_entry_is_marked(club):
    config_history.snapshot_once(club.now)
    club.sql("INSERT INTO club_role (id, name) VALUES (:i, 'Ohne Eintrag')", i=uuid7())
    club.do(club_admin.role_create, club_admin.RoleCreate(id=uuid7(), name="Mit Eintrag"))
    club.sql("UPDATE audit_log SET at = :t", t=club.now + timedelta(hours=1))
    club.group("Laufen", "open")  # Gruppen stehen nicht immer im Protokoll: keine Angabe
    s = club.night()
    by = {c["name"][0]: c for c in club.changes(s)}
    assert by["Ohne Eintrag"]["unlogged"] and not by["Mit Eintrag"]["unlogged"] and not by["Laufen"]["unlogged"]
    assert by["Mit Eintrag"]["actor"] == "ada"
    assert club.sql("SELECT unlogged, changes FROM config_snapshot WHERE id = :i", i=s)[0] == (1, 3)


def test_change_saved_while_recording_counts_as_logged(club):
    config_history.snapshot_once(club.now)
    club.do(club_admin.role_create, club_admin.RoleCreate(id=uuid7(), name="Knapp"))
    club.sql("UPDATE audit_log SET at = :t", t=club.now - timedelta(seconds=2))
    [c] = club.changes(club.night())
    assert not c["unlogged"] and c["actor"] == "ada"


# ---------------------------------------------------------------- Rechte


def test_only_club_admins(club):
    s = config_history.snapshot_once(club.now)
    mia = club.member("mia")
    u = Undo(section="roles", key="x")
    for call in (lambda p: config_history.overview(p), lambda p: config_history.detail(s, p),
                 lambda p: config_history.download(s, p), lambda p: config_history.now(p),
                 lambda p: config_history.preview(s, u, p),
                 lambda p: config_history.undo(s, UndoConfirmed(section="roles", key="x", confirm="0" * 64), p),
                 lambda p: config_history.set_backup(CopyIn(target="none"), p)):
        with pytest.raises(Problem) as e:
            call(who(mia))
        assert problem(e) == (403, "forbidden")
    with club.api.begin() as c:  # auch ohne die Prüfung im Code
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(mia)})
        assert c.execute(text("SELECT count(*) FROM config_snapshot")).scalar() == 0
        assert c.execute(text("SELECT count(*) FROM config_backup")).scalar() == 0
        assert c.execute(text("UPDATE config_backup SET target = 'none'")).rowcount == 0


@pytest.mark.parametrize("sql", ["DELETE FROM config_snapshot", "UPDATE config_snapshot SET digest = 'x'",
                                 "INSERT INTO config_snapshot (id, at, digest, data) SELECT id, at, digest, data "
                                 "FROM config_snapshot"])
def test_api_cannot_rewrite_history(club, sql):
    with pytest.raises(Exception, match="permission denied"), club.api.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(club.admin)})
        c.execute(text(sql))


# ---------------------------------------------------------------- Zurücknehmen


def test_setting_goes_back_field_by_field(club):
    club.setting("chats", {"dm_history_for_new": False})
    club.setting("members", {"hidden_until_login": False, "no_mail_until_login": False})
    config_history.snapshot_once(club.now)
    club.setting("members", {"hidden_until_login": True, "no_mail_until_login": False})
    s = club.night()
    club.setting("members", {"hidden_until_login": True, "no_mail_until_login": True})  # danach, bleibt
    p = club.preview(s, "settings", "members", "hidden_until_login")
    assert (p["now"], p["target"], p["done"], p["changed_since"]) == (True, False, False, False)
    club.undo(s, "settings", "members", "hidden_until_login", p["confirm"])
    assert club.value("members") == {"hidden_until_login": False, "no_mail_until_login": True}
    log = club.sql("SELECT action, note FROM audit_log WHERE at > now() - interval '1 hour' ORDER BY id DESC LIMIT 2")
    assert {tuple(x) for x in log} == {("config.undo", "settings/members/hidden_until_login"), ("config.set", None)}
    assert club.copy().requested_at is not None
    with pytest.raises(Problem) as e:  # gilt schon wieder
        club.undo(s, "settings", "members", "hidden_until_login")
    assert problem(e) == (409, "stale")


def test_new_setting_goes_back_to_default(club):
    config_history.snapshot_once(club.now)
    club.setting("chats", {"dm_history_for_new": True})
    s = club.night()
    club.undo(s, "settings", "chats", "dm_history_for_new")
    assert club.value("chats") is None


def test_undo_needs_the_current_confirmation(club):
    rid = club.role("Kasse")
    config_history.snapshot_once(club.now)
    club.sql("UPDATE club_role SET name = 'Finanzen' WHERE id = :i", i=rid)
    s = club.night()
    p = club.preview(s, "roles", rid, "name")
    with pytest.raises(ValueError):  # ohne Bestätigung nimmt der Server die Anfrage nicht an
        UndoConfirmed(section="roles", key=str(rid), field="name")
    with pytest.raises(Problem) as e:
        club.undo(s, "roles", rid, "name", "0" * 64)
    assert problem(e) == (409, "stale")
    ben = club.member("ben", admin=True)
    with pytest.raises(Problem) as e:  # die Bestätigung einer anderen Person zählt nicht
        club.undo(s, "roles", rid, "name", p["confirm"], member=ben)
    assert problem(e) == (409, "stale")
    club.sql("UPDATE club_role SET name = 'Schatzamt' WHERE id = :i", i=rid)
    with pytest.raises(Problem) as e:  # veraltet
        club.undo(s, "roles", rid, "name", p["confirm"])
    assert problem(e) == (409, "stale")
    assert club.sql("SELECT name FROM club_role")[0].name == "Schatzamt"
    p = club.preview(s, "roles", rid, "name")
    assert p["changed_since"] and p["now"] == "Schatzamt"
    club.undo(s, "roles", rid, "name", p["confirm"])
    assert club.sql("SELECT name FROM club_role")[0].name == "Kasse"


def test_deleted_role_and_map_come_back(club):
    rid = club.role("Presse", "presse@example.org")
    config_history.snapshot_once(club.now)
    club.do(club_admin.role_delete, club_admin.RoleRef(id=rid))
    s = club.night()
    by = {c["section"]: c for c in club.changes(s)}
    assert by["roles"]["revert"] == "yes" and by["google_group_map"]["name"][0] == "presse@example.org"
    assert by["google_group_map"]["unlogged"] is False  # ging mit der Rolle
    key = by["google_group_map"]["key"]
    with pytest.raises(Problem) as e:  # erst die Rolle
        club.undo(s, "google_group_map", key)
    assert problem(e) == (404, "not_found")
    club.undo(s, "roles", rid)
    club.undo(s, "google_group_map", key)
    assert club.sql("SELECT name FROM club_role WHERE id = :i", i=rid)[0].name == "Presse"
    assert club.sql("SELECT google_email, club_role_id FROM google_group_map") == [("presse@example.org", rid)]
    again = club.night()
    added = next(c for c in club.changes(again) if c["section"] == "google_group_map")
    club.undo(again, "google_group_map", added["key"])
    assert club.sql("SELECT 1 FROM google_group_map") == []


def test_places_departments_and_groups(club):
    old, dep, grp = uuid7(), uuid7(), club.group("Laufen", "open")
    club.do(club_admin.place_create, club_admin.PlaceCreate(id=old, name="Halle", address="Weg 1"))
    club.sql("INSERT INTO department (id, name) VALUES (:i, 'Ausdauer')", i=dep)
    club.sql("INSERT INTO rudel_membership (id, rudel_id, member_id, role) VALUES (:i, :r, :m, 'admin')", i=uuid7(),
             r=grp, m=club.admin)
    config_history.snapshot_once(club.now)
    new = uuid7()
    club.do(club_admin.place_create, club_admin.PlaceCreate(id=new, name="Bad"))
    club.do(club_admin.place_archive, club_admin.PlaceRef(id=old))
    club.sql("UPDATE department SET name = 'Kondition'")
    club.sql("UPDATE rudel SET name = 'Rennen', description = 'neu' WHERE id = :i", i=grp)
    s = club.night()
    club.undo(s, "places", new)
    club.undo(s, "places", old, "archived")
    club.undo(s, "departments", dep, "name")
    club.undo(s, "groups", grp, "name")
    club.undo(s, "groups", grp, "description")
    assert club.sql("SELECT name, archived_at FROM place") == [("Halle", None)]
    assert club.sql("SELECT name FROM department")[0].name == "Ausdauer"
    assert club.sql("SELECT name, description FROM rudel") == [("Laufen", None)]


def test_sign_in_never_goes_back(club):
    club.sql("INSERT INTO auth_provider (id, type, label, enabled) VALUES ('verein', 'oidc', 'Verein', false)")
    config_history.snapshot_once(club.now)
    club.sql("UPDATE auth_provider SET label = 'Neu' WHERE id = 'verein'")
    club.sql("""INSERT INTO club_setting (id, key, value)
                VALUES (gen_random_uuid(), 'sign_in', '{"second_factor_all": true}')""")
    s = club.night()
    assert {c["fields"][0]["revert"] for c in club.changes(s)} == {"sign_in"}
    for section, key, field in (("settings", "sign_in", "second_factor_all"), ("auth_providers", "verein", "label")):
        with pytest.raises(Problem) as e:
            club.preview(s, section, key, field)
        assert problem(e) == (409, "not_revertable")
        with pytest.raises(Problem) as e:
            club.undo(s, section, key, field, "0" * 64)
        assert problem(e) == (409, "not_revertable")


# ---------------------------------------------------------------- Verschlüsselte Kopie


@pytest.fixture(scope="module")
def pair(tmp_path_factory):
    """Schlüsselpaar wie auf dem Rechner des Vereins"""
    f = tmp_path_factory.mktemp("age") / "key.txt"
    subprocess.run(["age-keygen", "-o", str(f)], check=True, capture_output=True)
    public = subprocess.run(["age-keygen", "-y", str(f)], check=True, capture_output=True, text=True).stdout.strip()
    return SimpleNamespace(file=f, public=public, secret=f.read_text().split()[-1])


def decrypt(data: bytes, pair) -> dict:
    return json.loads(subprocess.run(["age", "--decrypt", "-i", str(pair.file)], input=data, check=True,
                                     capture_output=True).stdout)


@pytest.fixture
def google(club, monkeypatch):
    fake, enc = Google(), drive.link.enc
    real = fake.out
    fake.can_delete = False
    fake.out = lambda x: (o := real(x)) | {"capabilities": o["capabilities"] | {"canTrashChildren": fake.can_delete}}
    monkeypatch.setattr(drive, "http", lambda: httpx.Client(transport=httpx.MockTransport(fake)))
    account = SimpleNamespace(client_id="c", client_secret_enc=enc("s"), refresh_token_enc=enc("rt"))
    monkeypatch.setattr(drive, "account", lambda conn: account)
    monkeypatch.setattr(drive, "_ask", lambda p, fn: fn(drive.Drive(drive.http(), account)))
    club.setting("modules", {"drive": True})
    return fake




def test_copy_goes_encrypted_to_drive(club, google, pair):
    config_history.snapshot_once(club.now)
    assert config_history.store_once() == 0  # ohne Ziel läuft nur der Verlauf
    r = config_history.set_backup(CopyIn(target="drive", recipients=[pair.public], folder_id=google.base),
                                  who(club.admin))
    assert r["folder_name"] == "Pläne" and r["can_delete"] is False and r["access"]["groups"] == ["Zeitnahme"]
    assert config_history.store_once() == 1
    [f] = google.files(google.base)
    assert f["name"].endswith(".json.age") and f["data"].startswith(b"age-encryption.org/v1")
    assert b"settings" not in f["data"]
    plain = decrypt(f["data"], pair)
    assert plain["format"] == 1 and plain["settings"]["settings"]["modules"] == {"drive": True}
    club.role("Neu")
    club.night()
    assert config_history.store_once() == 1 and len(google.files(google.base)) == 2
    assert config_history.store_once() == 0
    # nie eine vorhandene Datei ändern oder löschen
    assert not [m for m, path, _ in google.calls if m in ("PATCH", "PUT", "DELETE")]


def test_lost_answer_makes_no_second_file(club, google, pair):
    config_history.snapshot_once(club.now)
    config_history.set_backup(CopyIn(target="drive", recipients=[pair.public], folder_id=google.base), who(club.admin))
    google.fail = "lost"
    assert config_history.store_once() == 0 and club.copy().error
    club.sql("UPDATE config_backup SET next_at = NULL")
    assert config_history.store_once() == 1 and len(google.files(google.base)) == 1 and club.copy().error is None


def test_missing_copy_is_stored_again(club, google, pair):
    config_history.snapshot_once(club.now)
    config_history.set_backup(CopyIn(target="drive", recipients=[pair.public], folder_id=google.base), who(club.admin))
    config_history.store_once()
    google.files(google.base)[0]["trashed"] = True
    club.sql("UPDATE config_backup SET verified_at = now() - interval '2 days'")
    config_history.store_once()
    assert config_history.store_once() == 1 and len(google.files(google.base)) == 1


def test_new_key_gets_the_current_state(club, google, pair, tmp_path):
    config_history.snapshot_once(club.now)
    config_history.set_backup(CopyIn(target="drive", recipients=[pair.public], folder_id=google.base), who(club.admin))
    config_history.store_once()
    f = tmp_path / "zwei.txt"
    subprocess.run(["age-keygen", "-o", str(f)], check=True, capture_output=True)
    public = subprocess.run(["age-keygen", "-y", str(f)], check=True, capture_output=True, text=True).stdout.strip()
    other = google.folder("Zweiter Ort", None)
    config_history.set_backup(CopyIn(target="drive", recipients=[pair.public, public], folder_id=other),
                              who(club.admin))
    assert config_history.store_once() == 1
    [new] = google.files(other)
    assert decrypt(new["data"], pair) == decrypt(new["data"], SimpleNamespace(file=f))


def test_backup_settings_are_checked(club, google, pair):
    def refused(**kw):
        with pytest.raises(Problem) as e:
            config_history.set_backup(CopyIn(**kw), who(club.admin))
        return problem(e)

    assert refused(target="drive", recipients=[pair.secret], folder_id=google.base) == (422, "secret_key_given")
    assert refused(target="drive", folder_id=google.base) == (422, "invalid_recipient")
    wrong = pair.public[:-1] + ("q" if pair.public[-1] != "q" else "p")  # Prüfsumme stimmt nicht
    assert refused(target="drive", recipients=[wrong], folder_id=google.base) == (422, "invalid_recipient")
    assert refused(target="drive", recipients=["-o/tmp/x"], folder_id=google.base) == (422, "invalid_recipient")
    assert refused(target="drive", recipients=[pair.public]) == (422, "drive_folder_missing")
    closed = google.folder("Nur lesen", None, writable=False)
    assert refused(target="drive", recipients=[pair.public], folder_id=closed) == (422, "drive_read_only")
    assert refused(target="s3", recipients=[pair.public]) == (422, "no_backup_storage")
    club.setting("modules", {"drive": False})
    assert refused(target="drive", recipients=[pair.public], folder_id=google.base)[1] == "module_disabled"
    assert club.copy().target == "none"
    with pytest.raises(CopyFailed):
        config_history.encrypt(b"x", [])


def test_copy_to_s3(club, pair, monkeypatch):
    files = {}

    class Fake:
        def __init__(self, cfg):
            assert cfg.prefix == "clubforge-einstellungen"

        def put(self, key, data, mime):
            files[key] = data

        def exists(self, key):
            return key in files

    for k, v in {"ENDPOINT": "https://s3.example.org", "BUCKET": "b", "ACCESS_KEY": "a", "SECRET_KEY": "s",
                 "PREFIX": "clubforge-einstellungen"}.items():
        monkeypatch.setenv(f"CF_BACKUP_S3_{k}", v)
    monkeypatch.setattr(config_history.storage, "Client", Fake)
    config_history.snapshot_once(club.now)
    config_history.set_backup(CopyIn(target="s3", recipients=[pair.public]), who(club.admin))
    assert config_history.store_once() == 1
    [data] = files.values()
    assert "settings" in decrypt(data, pair)


def test_two_days_of_failure_notify_admins(club, google, pair):
    config_history.snapshot_once(club.now)
    config_history.set_backup(CopyIn(target="drive", recipients=[pair.public], folder_id=google.base), who(club.admin))
    google.fail = 500
    start = datetime.now(UTC) + timedelta(hours=1)

    def events():
        return club.sql("SELECT payload FROM domain_event WHERE type = 'ConfigBackupFailing'")

    config_history.store_once(start)
    assert club.copy().error and not events()
    config_history.store_once(start + timedelta(days=1))
    assert not events()
    config_history.store_once(start + timedelta(days=2, hours=1))
    config_history.store_once(start + timedelta(days=3))
    assert len(events()) == 1
    club.member("mia")
    with club.worker.begin() as conn:
        ctx = notify_recipients.Ctx(conn=conn, ev=SimpleNamespace(payload=events()[0].payload), now=start)
        notices = list(notify_recipients.config_backup_failing(ctx))
    assert [n.member_id for n in notices] == [club.admin]
    google.fail = None
    config_history.store_once(start + timedelta(days=4))
    c = club.copy()
    assert (c.error, c.failing_since, c.noticed_at) == (None, None, None)
