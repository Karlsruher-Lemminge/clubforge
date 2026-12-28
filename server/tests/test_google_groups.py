"""Google-Gruppen (`google_groups.py`) gegen eine nachgebaute Directory API im Testprozess, nie gegen Google.

Der Abgleich läuft in einer Wegwerf-Datenbank mit eigenen Personen und Gruppen: Der Worker des Stacks sieht sie nicht,
und kein Test muss dort etwas einschalten. Im Testverein laufen nur die REST-Tests, ohne eingeschalteten Abgleich.
"""

import json
import os
import subprocess
import uuid
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, unquote

import httpx
import jwt
import psycopg
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from sqlalchemy import create_engine, text

from clubforge import club_admin, gcal, google_groups, member_sync, rudel
from clubforge.config import settings
from clubforge.errors import Problem
from clubforge.google_groups import GroupError, collect, too_many
from clubforge.ids import stable, uuid7

from .conftest import PERSONAS, token_for

ADMIN_PW = os.environ.get("CF_ADMIN_DB_PASSWORD")
KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PEM = KEY.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                        serialization.NoEncryption()).decode()
SA = {"type": "service_account", "client_email": "gruppen@verein-fiktiv.iam.gserviceaccount.com", "private_key": PEM,
      "private_key_id": "k1"}
HELFER = "helfer@example.org"
NOW = datetime(2030, 5, 1, 12, tzinfo=UTC)


def user(name: str, gid: str | None = None) -> dict:
    return {"kind": "admin#directory#member", "id": gid or f"g-{name}", "email": f"{name}@example.org", "type": "USER",
            "role": "MEMBER", "status": "ACTIVE"}


def nested(email: str) -> dict:
    return {"id": f"id-{email}", "email": email, "type": "GROUP", "role": "MEMBER"}


class FakeDirectory:
    """Token-Endpunkt (prüft das JWT) und `members.list`. `fail[gruppe] = (Status, Grund)` erzwingt Fehler."""

    def __init__(self) -> None:
        self.groups: dict[str, list[dict]] = {}
        self.fail: dict[str, tuple[int, str]] = {}
        self.raw: dict[str, httpx.Response] = {}
        self.page = 200
        self.token_status = 200
        self.calls: list[str] = []
        self.scopes: list[str] = []
        self.listed: list[dict] = []

    def handle(self, r: httpx.Request) -> httpx.Response:
        if r.url.path == "/token":
            if self.token_status != 200:
                return httpx.Response(self.token_status, json={"error": "invalid_grant"})
            form = {k: v[0] for k, v in parse_qs(r.content.decode()).items()}
            claims = jwt.decode(form["assertion"], KEY.public_key(), algorithms=["RS256"],
                                audience="https://google.example.org/token")
            self.scopes.append(claims["scope"].rsplit("/", 1)[1])
            assert "sub" not in claims  # keine domainweite Delegierung
            return httpx.Response(200, json={"access_token": "ya29.fake", "expires_in": 3600})
        assert r.method == "GET" and r.headers["Authorization"] == "Bearer ya29.fake"
        if r.url.path == "/groups":
            assert r.url.params["domain"] == "example.org"
            start = int(r.url.params.get("pageToken", 0))
            more = {"nextPageToken": str(start + self.page)} if start + self.page < len(self.listed) else {}
            return httpx.Response(200, json={"kind": "admin#directory#groups", **more,
                                             "groups": self.listed[start:start + self.page]})
        group = unquote(r.url.raw_path.decode().split("?")[0].split("/")[2]).removeprefix("id-")
        self.calls.append(group)
        if group in self.raw:
            return self.raw[group]
        if group in self.fail:
            status, reason = self.fail[group]
            return httpx.Response(status, json={"error": {"code": status, "message": f"Grund: {reason}",
                                                          "errors": [{"reason": reason}]}})
        if group not in self.groups:
            return httpx.Response(404, json={"error": {"code": 404, "message": "Resource Not Found: groupKey",
                                                       "errors": [{"reason": "notFound"}]}})
        start = int(r.url.params.get("pageToken", 0))
        members = self.groups[group][start:start + self.page]
        body: dict = {"kind": "admin#directory#members", "etag": "x"}
        if members:
            body["members"] = members
        if start + self.page < len(self.groups[group]):
            body["nextPageToken"] = str(start + self.page)
        return httpx.Response(200, json=body)

    def client(self, kind=google_groups.Client) -> google_groups.Client:
        return kind(gcal.parse_service_account(json.dumps(SA)), "https://google.example.org/token",
                                    "https://google.example.org",
                                    httpx.Client(transport=httpx.MockTransport(self.handle)))


@pytest.fixture
def google() -> FakeDirectory:
    return FakeDirectory()


# ---------------------------------------------------------------- Lesen bei Google


def test_reads_every_page_and_nested_groups(google):
    google.page = 2
    google.groups = {HELFER: [user("a"), user("b"), user("c"), nested("innen@example.org")],
                     "innen@example.org": [user("c"), user("d"), nested("tiefer@example.org")],
                     "tiefer@example.org": [user("e"), nested("innen@example.org")]}  # Kreis
    got = collect(google.client(), HELFER)
    assert got.problem is None
    assert {m for _, m in got.people} == {f"{n}@example.org" for n in "abcde"}
    assert google.calls.count("innen@example.org") == 2  # zwei Seiten, trotz Kreis nur einmal gelesen


@pytest.mark.parametrize("entry, code", [
    (nested("fremd@example.net"), "nested_unreadable"),
    ({"id": "C1", "type": "CUSTOMER"}, "whole_domain"),
    ({"id": "x", "email": "x@example.org", "type": "EXTERNAL"}, "unknown_member"),
    ({"type": "USER"}, "unknown_member")])
def test_gaps_are_reported_and_the_rest_counts(google, entry, code):
    google.groups = {HELFER: [user("a"), entry]}
    got = collect(google.client(), HELFER)
    assert got.problem is not None and got.problem.code == code
    assert got.people == {("g-a", "a@example.org")}


@pytest.mark.parametrize("status, reason, code", [
    (403, "forbidden", "forbidden"), (403, "accessNotConfigured", "api_disabled"), (404, "notFound", "not_found"),
    (400, "invalid", "refused")])
def test_errors_of_one_group(google, status, reason, code):
    google.fail[HELFER] = (status, reason)
    with pytest.raises(GroupError) as e:
        collect(google.client(), HELFER)
    assert e.value.code == code and reason in (e.value.detail or "")


@pytest.mark.parametrize("status, reason", [(403, "quotaExceeded"), (403, "userRateLimitExceeded"), (429, "x"),
                                            (503, "backendError")])
def test_limits_and_outages_concern_everything(google, status, reason):
    google.fail[HELFER] = (status, reason)
    with pytest.raises(gcal.GcalUnavailable):
        collect(google.client(), HELFER)


@pytest.mark.parametrize("answer", [httpx.Response(200, text="<html>"), httpx.Response(200, json=[]),
                                    httpx.Response(200, json={}),
                                    httpx.Response(200, json={"kind": "admin#directory#members", "members": "x"}),
                                    httpx.Response(200, json={"kind": "admin#directory#members", "members": [],
                                                              "nextPageToken": "immer"})])
def test_a_strange_answer_is_never_an_empty_group(google, answer):
    google.raw[HELFER] = answer
    with pytest.raises(GroupError) as e:
        collect(google.client(), HELFER)
    assert e.value.code == "bad_response"


def test_brake():
    assert not too_many(0, 10, 0)
    assert too_many(1, 1, 0)  # niemand mehr erkannt
    assert not too_many(2, 3, 1)
    assert too_many(3, 4, 1) and too_many(3, 11, 8)
    assert not too_many(3, 12, 9)
    assert too_many(26, 100, 74) and not too_many(25, 100, 75)


def test_directory_lists_names_and_counts(google):
    google.page = 1
    google.listed = [{"email": "Wart@Example.org", "name": "wart", "directMembersCount": "5", "id": "1"},
                     {"email": HELFER, "name": "Helfer", "description": "geheim"}, {"name": "ohne Adresse"}]
    assert google.client(google_groups.Directory).groups("example.org") == [
        {"email": HELFER, "name": "Helfer", "members": None},
        {"email": "wart@example.org", "name": "wart", "members": 5}]
    assert google.scopes == ["admin.directory.group.readonly"]


# ---------------------------------------------------------------- Abgleich (Wegwerf-Datenbank)


@pytest.fixture(scope="module")
def eng():
    if not ADMIN_PW:
        pytest.skip("CF_ADMIN_DB_PASSWORD fehlt")
    name = f"cf_gg_{uuid.uuid4().hex[:8]}"
    dsn = f"host={settings.db_host} user=postgres password={ADMIN_PW}"
    with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
        c.execute(f'CREATE DATABASE "{name}" OWNER cf_owner')
    try:
        with psycopg.connect(f"{dsn} dbname={name}", autocommit=True) as c:
            c.execute("CREATE EXTENSION IF NOT EXISTS pg_search")
            for part in ("GRANT USAGE ON SCHEMA public TO cf_api, cf_worker, cf_powersync",
                         "ALTER DEFAULT PRIVILEGES FOR ROLE cf_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, "
                         "DELETE ON TABLES TO cf_api, cf_worker",
                         "ALTER DEFAULT PRIVILEGES FOR ROLE cf_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES "
                         "TO cf_api, cf_worker",
                         "ALTER DEFAULT PRIVILEGES FOR ROLE cf_owner IN SCHEMA public GRANT EXECUTE ON FUNCTIONS "
                         "TO cf_api, cf_worker"):
                c.execute(part)
        env = {**os.environ, "CF_DB_NAME": name, "CF_DB_USER": settings.db_user, "CF_DB_PASSWORD": settings.db_password}
        for args in (["upgrade", "head"], ["downgrade", "0107"], ["upgrade", "head"]):  # auch der Rückweg
            r = subprocess.run(["alembic", *args], env=env, capture_output=True, text=True, cwd="/app")
            assert r.returncode == 0, r.stderr
        e = create_engine(settings.db_url.replace(f"/{settings.db_name}", f"/{name}"))
        yield e
        e.dispose()
    finally:
        with psycopg.connect(f"{dsn} dbname=postgres", autocommit=True) as c:
            c.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')


def role_engine(eng, role: str, password: str):
    return create_engine(eng.url.set(username=role, password=password))


class Club:
    """Kleiner Verein in der Wegwerf-Datenbank; gearbeitet wird als cf_worker bzw. cf_api, geprüft als Eigentümer."""

    def __init__(self, eng, worker, api) -> None:
        self.eng, self.worker, self.api = eng, worker, api
        self.admin = self.member("ada", admin=True)

    def sql(self, sql: str, **p):
        with self.eng.begin() as c:
            r = c.execute(text(sql), p)
            return r.all() if r.returns_rows else []

    def member(self, name: str, *mails: str, status: str = "active", admin: bool = False) -> uuid.UUID:
        mid = uuid7()
        self.sql("""INSERT INTO member (id, display_name, first_name, last_name, status, is_club_admin, first_login_at)
                    VALUES (:i, :n, :n, 'Beispiel', :s, :a, now())""", i=mid, n=name, s=status, a=admin)
        for prio, mail in enumerate(mails or (f"{name}@example.org",), 1):
            self.sql("""INSERT INTO member_email (id, member_id, email_normalized, source, priority)
                        VALUES (:i, :m, :e, 'primary', :p)""", i=uuid7(), m=mid, e=mail, p=prio)
        return mid

    def group(self, name: str = "Helferteam", visibility: str = "private", kind: str = "normal",
              department: uuid.UUID | None = None) -> uuid.UUID:
        rid = uuid7()
        self.sql("""INSERT INTO rudel (id, name, slug, visibility, kind, department_id)
                    VALUES (:i, :n, :s, :v, :k, :d)""", i=rid, n=name, s=str(rid), v=visibility, k=kind, d=department)
        return rid

    def join(self, rid, mid, source: str = "manual", role: str = "member") -> None:
        self.sql("INSERT INTO rudel_membership (id, rudel_id, member_id, role, source) VALUES (:i, :r, :m, :o, :s)",
                 i=stable("rudel_membership", rid, mid), r=rid, m=mid, o=role, s=source)

    def map(self, rid, email: str = HELFER) -> uuid.UUID:
        mid = uuid7()
        self.sql("INSERT INTO google_group_map (id, google_email, rudel_id) VALUES (:i, :e, :r)", i=mid, e=email, r=rid)
        return mid

    def role(self, name: str = "Sportwart:in", email: str | None = None) -> uuid.UUID:
        rid = uuid7()
        self.sql("INSERT INTO club_role (id, name) VALUES (:i, :n)", i=rid, n=name)
        if email:
            self.sql("INSERT INTO google_group_map (id, google_email, club_role_id) VALUES (:i, :e, :r)", i=uuid7(),
                     e=email, r=rid)
        return rid

    def holders(self, role) -> dict:
        return dict(tuple(r) for r in self.sql("SELECT member_id, source FROM member_role WHERE club_role_id = :r",
                                               r=role))

    def enable(self) -> None:
        enc = google_groups._fernet().encrypt(json.dumps(gcal.parse_service_account(json.dumps(SA))).encode()).decode()
        self.sql("""INSERT INTO google_groups_config (id, enabled, service_account_enc, client_email)
                    VALUES (:i, true, :s, :e)""", i=google_groups.CONFIG_ID, s=enc, e=SA["client_email"])

    def people(self, rid) -> dict:
        return {m: (role, source) for m, role, source in self.sql(
            "SELECT member_id, role, source FROM rudel_membership WHERE rudel_id = :r", r=rid)}

    def state(self, map_id):
        return self.sql("SELECT * FROM google_group_map WHERE id = :i", i=map_id)[0]

    def config(self):
        return self.sql("SELECT * FROM google_groups_config")[0]

    def events(self, rid) -> list[tuple[str, str]]:
        return [(t, p.get("source")) for t, p in self.sql(
            "SELECT type, payload FROM domain_event WHERE aggregate_id = :r ORDER BY seq", r=rid)]


@pytest.fixture
def club(eng, monkeypatch):
    worker = role_engine(eng, "cf_worker", os.environ["CF_WORKER_DB_PASSWORD"])
    api = role_engine(eng, "cf_api", os.environ["CF_API_DB_PASSWORD"])
    for mod in ("google_groups", "db"):
        monkeypatch.setattr(f"clubforge.{mod}.engine", worker)
    c = Club(eng, worker, api)
    yield c
    c.sql("""TRUNCATE google_group_map, google_groups_config, rudel_membership, rudel_join_request, member_email,
             member_identity, email_owner, club_role, member_role, member_department, session, domain_event,
             audit_log, rudel, department, member CASCADE""")
    c.sql("DELETE FROM auth_provider WHERE id = 'google'")
    worker.dispose()
    api.dispose()


def run(club: Club, google: FakeDirectory, now: datetime = NOW) -> int:
    """Ein Lauf, der fällig ist"""
    club.sql("UPDATE google_groups_config SET next_at = NULL")
    return google_groups.sync_once(now, client=google.client())


def test_joins_and_leaves_with_google(club, google):
    rid, jo, kim = club.group(), club.member("jo"), club.member("kim")
    mid = club.map(rid)
    google.groups = {HELFER: [user("jo"), user("kim"), user("fremd")]}
    club.sql("INSERT INTO rudel_join_request (id, rudel_id, member_id) VALUES (:i, :r, :m)", i=uuid7(), r=rid, m=jo)
    assert google_groups.sync_once(NOW, client=google.client()) == 0  # ohne Einrichtung nichts
    club.enable()
    assert run(club, google) == 1
    assert club.people(rid) == {jo: ("member", "google"), kim: ("member", "google")}
    s = club.state(mid)
    assert (s.status, s.google_members, s.matched, s.unmatched, s.added, s.removed) == ("ok", 3, 2, 1, 2, 0)
    assert club.sql("SELECT status FROM rudel_join_request")[0].status == "approved"
    google.groups[HELFER] = [user("kim")]
    run(club, google)
    assert club.people(rid) == {kim: ("member", "google")} and club.state(mid).removed == 1
    assert club.events(rid) == [("RudelMemberJoined", "google")] * 2 + [("RudelMemberLeft", "google")]
    log = club.sql("SELECT actor_id, after FROM audit_log WHERE action = 'google_groups.applied' ORDER BY at")
    assert [(x.actor_id, x.after["added"], x.after["removed"]) for x in log] == [(None, 2, 0), (None, 0, 1)]
    assert str(jo) not in json.dumps([x.after for x in log])


def test_existing_members_and_roles_stay(club, google):
    rid = club.group()
    hand, boss, promoted, kim = (club.member(n) for n in ("hand", "boss", "promoted", "kim"))
    club.join(rid, hand)
    club.join(rid, boss, role="admin")
    club.join(rid, promoted, source="google", role="admin")
    mid = club.map(rid)
    club.enable()
    google.groups = {HELFER: [user("hand"), user("boss"), user("kim")]}
    run(club, google)
    expected = {hand: ("member", "manual"), boss: ("admin", "manual"), promoted: ("admin", "google"),
                kim: ("member", "google")}
    assert club.people(rid) == expected and club.state(mid).kept_admins == 1
    google.groups[HELFER] = [user("kim")]  # von Hand Aufgenommene bleiben auch ohne Google
    run(club, google)
    assert club.people(rid) == expected


def test_roles_follow_google_next_to_a_group(club, google):
    """Eine Google-Gruppe, zwei Ziele: Von Hand Vergebenes bleibt, die Bremse gilt auch hier"""
    rid, role = club.group(), club.role(email=HELFER)
    club.map(rid)
    jo, kim, hand = club.member("jo"), club.member("kim"), club.member("hand")
    club.sql("INSERT INTO member_role (id, member_id, club_role_id) VALUES (:i, :m, :r)", i=uuid7(), m=hand, r=role)
    club.enable()
    google.groups = {HELFER: [user("jo"), user("kim"), user("fremd")]}
    assert run(club, google) == 2 and google.calls == [HELFER]  # einmal gelesen
    assert set(google.scopes) == {"admin.directory.group.member.readonly"}
    assert club.holders(role) == {jo: "google", kim: "google", hand: "manual"}
    assert set(club.people(rid)) == {jo, kim}
    assert run(club, google) == 2 and len(club.sql("SELECT 1 FROM audit_log WHERE action = 'member.set_roles'")) == 2
    google.groups[HELFER] = [user("kim")]
    run(club, google)
    assert club.holders(role) == {kim: "google", hand: "manual"}
    log = club.sql("SELECT actor_id, before, after FROM audit_log WHERE action = 'member.set_roles' ORDER BY at")
    assert tuple(log[-1]) == (None, [str(role)], [])
    google.groups[HELFER] = []
    run(club, google)
    assert club.holders(role) == {kim: "google", hand: "manual"}
    assert {s.status for s in club.sql("SELECT status FROM google_group_map")} == {"held"}


def test_role_from_google_changes_only_there(club):
    role, other = club.role(email=HELFER), club.role("Trainer:in")
    jo = club.member("jo")
    club.sql("INSERT INTO member_role (id, member_id, club_role_id, source) VALUES (:i, :m, :r, 'google')", i=uuid7(),
             m=jo, r=role)
    club.enable()

    def save(*roles):
        with as_member(club, club.admin) as c:
            club_admin.member_set_roles(c, club.admin, club_admin.MemberRoles(member_id=jo, role_ids=roles))
            c.commit()

    save(role, other)
    assert club.holders(role) == {jo: "google"} and club.holders(other) == {jo: "manual"}
    with pytest.raises(Problem) as e:
        save(other)
    assert e.value.code == "google_managed"
    club.sql("UPDATE google_groups_config SET enabled = false")
    save(other)
    assert club.holders(role) == {}


@pytest.mark.parametrize("remove", [True, False])
def test_unmap_a_role(club, remove):
    role, jo, hand = club.role(email=HELFER), club.member("jo"), club.member("hand")
    for m, source in ((jo, "google"), (hand, "manual")):
        club.sql("INSERT INTO member_role (id, member_id, club_role_id, source) VALUES (:i, :m, :r, :s)", i=uuid7(),
                 m=m, r=role, s=source)
    mid = club.sql("SELECT id FROM google_group_map")[0].id
    with as_member(club, club.admin) as c:
        gone = list(c.execute(text("SELECT cf_google_unmap(:i, :r)"), {"i": mid, "r": remove}).scalars())
        c.commit()
    assert gone == ([jo] if remove else [])
    assert club.holders(role) == ({hand: "manual"} if remove else {jo: "manual", hand: "manual"})


def test_only_active_members_with_an_account(club, google):
    rid = club.group()
    club.member("weg", status="inactive")
    gone = club.member("geloescht")
    club.sql("UPDATE member SET app_deletion_at = now() WHERE id = :m", m=gone)
    left, kim = club.member("ausgetreten"), club.member("kim")
    club.join(rid, left, source="google")
    club.sql("UPDATE member SET status = 'inactive' WHERE id = :m", m=left)
    club.map(rid)
    club.enable()
    google.groups = {HELFER: [user("weg"), user("geloescht"), user("ausgetreten"), user("kim")]}
    run(club, google)
    assert club.people(rid) == {kim: ("member", "google")}


def test_ambiguous_people_neither_join_nor_leave(club, google):
    rid = club.group()
    a, b = club.member("a", "familie@example.org"), club.member("b", "familie@example.org")
    club.join(rid, a, source="google")
    mid = club.map(rid)
    club.enable()
    google.groups = {HELFER: [user("familie")]}
    run(club, google)
    s = club.state(mid)
    assert (s.status, s.ambiguous, s.matched) == ("ok", 1, 0) and club.people(rid) == {a: ("member", "google")}
    club.sql("INSERT INTO email_owner (email_normalized, member_id) VALUES ('familie@example.org', :m)", m=b)
    run(club, google)  # festgelegt, wem die Adresse gehört: wie bei der Anmeldung
    assert club.people(rid) == {b: ("member", "google")}


def test_known_google_account_goes_before_the_address(club, google):
    rid = club.group()
    club.sql("""INSERT INTO auth_provider (id, type, template, label, issuer, client_id)
                VALUES ('google', 'oidc', 'google', 'Google', 'https://accounts.google.com', 'x')""")
    linked, other = club.member("linked", "privat@example.net"), club.member("other")
    for m, sub in ((linked, "111"), (other, "222")):
        club.sql("""INSERT INTO member_identity (id, provider, subject, member_id, origin)
                    VALUES (:i, 'google', :s, :m, 'login')""", i=uuid7(), s=sub, m=m)
    mid = club.map(rid)
    club.enable()
    # `other` hat ein anderes Google-Konto verknüpft als das in der Gruppe: Konflikt wie bei der Anmeldung
    google.groups = {HELFER: [user("irgendwer", "111"), user("other", "333")]}
    run(club, google)
    assert club.people(rid) == {linked: ("member", "google")} and club.state(mid).ambiguous == 1


@pytest.mark.parametrize("breakage", ["error", "nested", "page", "outage", "token"])
def test_nobody_leaves_without_a_complete_answer(club, google, breakage):
    rid, jo, kim = club.group(), club.member("jo"), club.member("kim")
    club.join(rid, jo, source="google")
    mid = club.map(rid)
    club.enable()
    google.groups = {HELFER: [user("kim")]}
    if breakage == "error":
        google.fail[HELFER] = (403, "forbidden")
    elif breakage == "nested":
        google.groups[HELFER].append(nested("zu@example.org"))
    elif breakage == "page":
        google.raw[HELFER] = httpx.Response(200, json={})
    elif breakage == "outage":
        google.fail[HELFER] = (503, "backendError")
    else:
        google.token_status = 400
    run(club, google)
    assert jo in club.people(rid)
    s, c = club.state(mid), club.config()
    if breakage in ("outage", "token"):
        assert s.status == "pending" and c.last_error_code == ("unreachable" if breakage == "outage" else "access")
        assert c.next_at == NOW + google_groups.RETRY and c.last_sync_at is None
    else:
        assert s.status == ("incomplete" if breakage == "nested" else "error") and s.last_ok_at is None
        assert s.error_code == {"error": "forbidden", "nested": "nested_unreadable", "page": "bad_response"}[breakage]
    assert (kim in club.people(rid)) == (breakage == "nested")  # aufnehmen geht auch mit Lücken


def test_one_broken_group_does_not_stop_the_others(club, google):
    good, bad, jo = club.group(), club.group("Andere"), club.member("jo")
    club.map(good)
    broken = club.map(bad, "kaputt@example.org")
    club.enable()
    google.groups = {HELFER: [user("jo")]}
    assert run(club, google) == 1
    assert jo in club.people(good) and club.state(broken).error_code == "not_found"
    assert club.config().last_error_code is None


@pytest.mark.parametrize("answer", ["empty", "strangers", "many"])
def test_brake_waits_for_exactly_this_confirmation(club, google, answer):
    rid = club.group()
    names = ["a", "b", "c", "d"]
    ids = [club.member(n) for n in names]
    mid = club.map(rid)
    club.enable()
    google.groups = {HELFER: [user(n) for n in names]}
    run(club, google)
    google.groups[HELFER] = {"empty": [], "strangers": [user("x"), user("y")], "many": [user("a")]}[answer]
    run(club, google)
    s = club.state(mid)
    assert s.status == "held" and s.removed == 0 and set(club.people(rid)) == set(ids)
    assert s.held_count == (3 if answer == "many" else 4)
    club.sql("UPDATE google_group_map SET approved_key = 'andere Menge'")
    run(club, google)
    assert club.state(mid).status == "held" and club.state(mid).approved_key is None
    club.sql("UPDATE google_group_map SET approved_key = held_key")
    run(club, google)
    s = club.state(mid)
    assert (s.status, s.removed, s.held_key, s.approved_key) == ("ok", 3 if answer == "many" else 4, None, None)
    assert set(club.people(rid)) == (set(ids[:1]) if answer == "many" else set())


def test_changes_during_the_run_win(club, google):
    """Zuordnung gelöst, abgeschaltet oder jemand zur Admin ernannt, während Google antwortet"""
    rid, jo = club.group(), club.member("jo")
    mid = club.map(rid)
    club.enable()
    google.groups = {HELFER: [user("jo")]}
    normal = google.handle

    def during(r):
        if r.url.path != "/token":
            club.sql("UPDATE google_groups_config SET enabled = false")
        return normal(r)

    google.handle = during  # type: ignore[method-assign]
    assert run(club, google) == 0 and club.people(rid) == {} and club.state(mid).status == "pending"
    assert jo not in club.people(rid)


def test_archived_groups_rest(club, google):
    rid, jo = club.group(), club.member("jo")
    club.join(rid, jo, source="google")
    club.sql("UPDATE rudel SET archived_at = now() WHERE id = :r", r=rid)
    club.map(rid)
    club.enable()
    google.groups = {HELFER: []}
    assert run(club, google) == 0 and jo in club.people(rid) and google.calls == []


def test_runs_hourly_after_logins_and_on_request(club, google):
    rid, jo = club.group(), club.member("jo")
    club.map(rid)
    club.enable()
    google.groups = {HELFER: []}

    def at(minutes: float) -> bool:
        n = len(google.calls)
        google_groups.sync_once(NOW + timedelta(minutes=minutes), client=google.client())
        return len(google.calls) > n

    assert at(0) and not at(1) and not at(59) and at(60)
    club.sql("""INSERT INTO session (id, member_id, kind, token_hash, created_at, expires_at, max_expires_at)
                VALUES (:i, :m, 'web', 'x', :t, :t, :t)""", i=uuid7(), m=jo, t=NOW + timedelta(minutes=61))
    assert not at(61.5) and at(62) and not at(65)  # angestoßen, aber höchstens alle zwei Minuten
    club.sql("UPDATE google_groups_config SET next_at = :t", t=NOW + timedelta(minutes=66))
    assert at(66) and not at(67)


def test_department_groups_hand_people_over(club, google):
    """Abteilung und Google führen dieselbe Gruppe: Keine Seite wirft hinaus, wer auf der anderen dazugehört"""
    dep = uuid7()
    club.sql("INSERT INTO department (id, name) VALUES (:i, 'Zeitnahme')", i=dep)
    rid = club.group("Zeitnahme", "open", "department_auto", dep)
    both, only = club.member("beide"), club.member("abteilung")
    for m in (both, only):
        club.sql("INSERT INTO member_department (id, member_id, department_id) VALUES (:i, :m, :d)",
                 i=uuid7(), m=m, d=dep)
    club.map(rid)
    club.enable()
    google.groups = {HELFER: [user("beide")]}
    with club.worker.begin() as c:
        assert member_sync.sync_department_rudel(c) == (2, 0)
    run(club, google)
    assert club.people(rid) == {both: ("member", "auto"), only: ("member", "auto")}
    club.sql("DELETE FROM member_department")
    with club.worker.begin() as c:
        assert member_sync.sync_department_rudel(c) == (0, 0)
    assert club.people(rid) == {both: ("member", "google"), only: ("member", "google")}
    assert club.config().next_at <= datetime.now(UTC)  # der nächste Lauf entscheidet gleich
    run(club, google)
    assert club.people(rid) == {both: ("member", "google")}
    club.sql("INSERT INTO member_department (id, member_id, department_id) VALUES (:i, :m, :d)",
             i=uuid7(), m=both, d=dep)
    google.groups[HELFER] = [user("fremd")]
    run(club, google)
    club.sql("UPDATE google_group_map SET approved_key = held_key")
    run(club, google)
    assert club.people(rid) == {both: ("member", "auto")}
    assert ("RudelMemberLeft", "google") in club.events(rid) and len(club.events(rid)) == 3


def as_member(club: Club, member):
    c = club.api.connect()
    c.execute(text("SELECT set_config('app.member_id', :m, false)"), {"m": str(member)})
    return c


def test_managed_memberships_change_only_in_google(club):
    rid, jo = club.group(visibility="open"), club.member("jo")
    club.join(rid, club.admin, role="admin")
    club.join(rid, jo, source="google")
    club.map(rid)
    club.enable()
    with as_member(club, jo) as c, pytest.raises(Problem) as e:
        rudel.rudel_leave(c, jo, rudel.RudelRef(rudel_id=rid))
    assert e.value.code == "google_managed"
    with as_member(club, club.admin) as c, pytest.raises(Problem) as e:
        rudel.rudel_remove_member(c, club.admin, rudel.MemberRef(rudel_id=rid, member_id=jo))
    assert e.value.code == "google_managed"
    club.sql("UPDATE google_groups_config SET enabled = false")  # ohne Abgleich gelten die üblichen Regeln
    with as_member(club, jo) as c:
        assert rudel.rudel_leave(c, jo, rudel.RudelRef(rudel_id=rid)) == {"status": "left"}


@pytest.mark.parametrize("remove", [True, False])
def test_unmap_in_a_private_group_the_admin_cannot_see(club, remove):
    rid = club.group()
    jo, hand, boss = club.member("jo"), club.member("hand"), club.member("boss")
    club.join(rid, jo, source="google")
    club.join(rid, hand)
    club.join(rid, boss, source="google", role="admin")
    mid = club.map(rid)
    call = text("SELECT cf_google_unmap(:i, :r)")
    with as_member(club, jo) as c:  # kein Vereins-Admin
        assert c.execute(call, {"i": mid, "r": True}).all() == []
        c.commit()
    assert club.state(mid) and jo in club.people(rid)
    with as_member(club, club.admin) as c:
        assert list(c.execute(call, {"i": mid, "r": remove}).scalars()) == ([jo] if remove else [])
        c.commit()
    left = {hand: ("member", "manual"), boss: ("admin", "manual")}
    assert club.people(rid) == (left if remove else {**left, jo: ("member", "manual")})
    assert club.sql("SELECT 1 FROM google_group_map") == []


# ---------------------------------------------------------------- Verwaltung (REST im Testverein, nie eingeschaltet)

URL = "/api/v1/admin/google-groups"


@pytest.fixture
def rest(owner, client):
    def clean():
        with owner.begin() as c:
            c.execute(text("DELETE FROM google_group_map"))
            c.execute(text("DELETE FROM google_groups_config"))

    clean()
    yield lambda who, method, path="", **kw: client.request(
        method, URL + path, headers={"Authorization": f"Bearer {token_for(PERSONAS[who])}"}, **kw)
    clean()


def test_only_club_admins(rest):
    mid = uuid7()
    for method, path, body in (("GET", "", None), ("PUT", "", {"enabled": True}), ("DELETE", "/key", None),
                               ("POST", "/sync", None), ("DELETE", f"/mappings/{mid}", None),
                               ("POST", "/mappings", {"google_email": HELFER, "rudel_id": str(mid)}),
                               ("POST", "/targets", {"google_email": HELFER, "role_ids": [str(mid)]}),
                               ("GET", "/directory", None), ("POST", "/preview", {"google_email": HELFER}),
                               ("POST", f"/mappings/{mid}/confirm", {"held_key": "x"})):
        assert rest("tom", method, path, json=body).status_code == 403, (method, path)


def test_admin_flow_never_returns_the_key(rest, owner):
    assert rest("ada", "PUT", json={"enabled": True}).json()["code"] == "invalid_service_account"
    assert rest("ada", "POST", "/sync").json()["code"] == "not_configured"
    assert rest("ada", "PUT", json={"service_account": json.dumps(SA)}).status_code == 200
    s = rest("ada", "GET")
    assert s.json()["configured"] and not s.json()["enabled"] and s.json()["client_email"] == SA["client_email"]
    assert "PRIVATE" not in s.text and "service_account_enc" not in s.text
    with owner.connect() as c:
        assert "PRIVATE" not in c.execute(text("SELECT service_account_enc FROM google_groups_config")).scalar()
        assert "PRIVATE" not in str(c.execute(text("SELECT before, after FROM audit_log WHERE action = "
                                                   "'google_groups.config'")).all())
    group = s.json()["groups"][0]["id"]
    assert rest("ada", "POST", "/mappings", json={"google_email": "kaputt", "rudel_id": group}).status_code == 422
    made = rest("ada", "POST", "/mappings", json={"google_email": " Helfer@Example.org ", "rudel_id": group})
    assert made.status_code == 201
    again = rest("ada", "POST", "/mappings", json={"google_email": "andere@example.org", "rudel_id": group})
    assert again.json()["code"] == "google_group_taken"
    s = rest("ada", "GET").json()
    assert [(m["google_email"], m["status"]) for m in s["mappings"]] == [(HELFER, "pending")]
    assert group not in [g["id"] for g in s["groups"]]
    mid = made.json()["id"]
    assert rest("ada", "POST", f"/mappings/{mid}/confirm", json={"held_key": "x"}).json()["code"] == "stale"
    assert rest("ada", "DELETE", f"/mappings/{mid}?members=remove").json() == {"removed": 0}
    assert rest("ada", "DELETE", f"/mappings/{mid}").status_code == 404
    assert rest("ada", "DELETE", "/key").json() == {"configured": False}


def test_targets_change_together(rest, owner):
    assert rest("ada", "GET", "/directory").json()["code"] == "not_configured"
    assert rest("ada", "PUT", json={"service_account": json.dumps(SA)}).status_code == 200
    assert rest("ada", "GET", "/directory").json()["groups"] == []  # ohne Domain fragt niemand Google
    assert rest("ada", "PUT", json={"domain": "kaputt"}).status_code == 422
    assert rest("ada", "PUT", json={"domain": "Example.org", "hidden": ["Post@example.org"]}).status_code == 200
    s = rest("ada", "GET").json()
    assert (s["domain"], s["hidden"]) == ("example.org", ["post@example.org"])
    group, role = s["groups"][0]["id"], s["roles"][0]["id"]
    body = {"google_email": HELFER, "rudel_ids": [group], "role_ids": [role]}
    assert rest("ada", "POST", "/targets", json={**body, "role_ids": [role, str(uuid7())]}).status_code == 404
    assert rest("ada", "GET").json()["mappings"] == []  # alles oder nichts
    assert rest("ada", "POST", "/targets", json=body).json() == {"removed": 0}
    s = rest("ada", "GET").json()
    assert [(m["kind"], m["target_id"]) for m in s["mappings"]] == [("group", group), ("role", role)]
    assert role not in [r["id"] for r in s["roles"]]
    again = rest("ada", "POST", "/targets", json={"google_email": "andere@example.org", "role_ids": [role]})
    assert again.json()["code"] == "google_group_taken"
    ids = [m["id"] for m in s["mappings"]]
    foreign = rest("ada", "POST", "/targets", json={"google_email": "andere@example.org", "remove": ids[:1]})
    assert foreign.status_code == 404
    assert rest("ada", "POST", "/targets", json={"google_email": HELFER, "remove": ids[1:]}).status_code == 200
    assert [m["kind"] for m in rest("ada", "GET").json()["mappings"]] == ["group"]


def test_groups_an_admin_may_assign(rest, owner):
    """Private nur, wer selbst darin ist: Sonst käme man über Google hinein. Nie „Alle Mitglieder“ oder Archiviertes"""
    ada = PERSONAS["ada"]
    with owner.connect() as c:
        foreign = c.execute(text("""SELECT id FROM rudel r WHERE visibility = 'private' AND archived_at IS NULL
                                    AND NOT EXISTS (SELECT 1 FROM rudel_membership WHERE rudel_id = r.id
                                                    AND member_id = :a) LIMIT 1"""), {"a": ada}).scalar()
        everyone = c.execute(text("SELECT id FROM rudel WHERE kind = 'all_members'")).scalar()
        archived = c.execute(text("SELECT id FROM rudel WHERE archived_at IS NOT NULL AND visibility <> 'private' "
                                  "LIMIT 1")).scalar()
    assert foreign and everyone
    offered = {g["id"] for g in rest("ada", "GET").json()["groups"]}
    for rid, status in ((foreign, 404), (everyone, 422), (archived, 422)):
        if rid is not None:
            assert str(rid) not in offered
            r = rest("ada", "POST", "/mappings", json={"google_email": HELFER, "rudel_id": str(rid)})
            assert r.status_code == status, r.text
    with owner.begin() as c:  # eine andere Admin hat sie zugeordnet: sichtbar ist die Zuordnung, nicht der Name
        c.execute(text("INSERT INTO google_group_map (id, google_email, rudel_id) VALUES (:i, :e, :r)"),
                  {"i": uuid7(), "e": HELFER, "r": foreign})
    assert rest("ada", "GET").json()["mappings"][0]["name"] is None
