"""Verantwortliche als Co-Hosts (`meet_cohosts.py`, F-EVT-19 AK7). Google ist ein Fake mit eigenem Gedächtnis.
Die Sperre hält den Worker des Stacks heraus, solange hier ein Konto verbunden ist."""

import json

import httpx
import pytest
from sqlalchemy import text

from clubforge import meet, meet_cohosts

from .conftest import PERSONAS, token_for
from .test_events import _own_series as _own_series
from .test_events import cmd, create, fields, generation, next_weekday, occurrences
from .test_meet import who
from .test_meeting import schwimmen as schwimmen

ADA, TOM, MIA = PERSONAS["ada"], PERSONAS["tom"], PERSONAS["mia"]
CODE, OTHER = "qaa-test-aaq", "qbb-test-bbq"
LINK = f"https://meet.google.com/{CODE}"
MODERATED = "config.moderation,config.moderationRestrictions"


class Google:
    def __init__(self):
        self.members, self.refuse, self.down, self.patched, self.n = {}, set(), False, [], 0

    def __call__(self, r: httpx.Request) -> httpx.Response:
        url, body = str(r.url).split("?")[0], r.content.decode()
        if url == meet.TOKEN_URL:
            return httpx.Response(200, json={"access_token": "at", "expires_in": 3600})
        if self.down:
            return httpx.Response(503)
        path = url.removeprefix(meet.SPACES_URL + "/")
        if r.method == "GET" and "/" not in path:
            return httpx.Response(200, json={"name": f"spaces/S{path}"}) if path == CODE else httpx.Response(403)
        if r.method == "PATCH":
            self.patched.append((path, r.url.params["updateMask"], json.loads(body)["config"]))
            return httpx.Response(200, json={})
        if r.method == "GET":
            return httpx.Response(200, json={"members": [{"name": n, "email": e, "role": "COHOST"}
                                                         for n, e in self.members.items()]})
        if r.method == "DELETE":
            return httpx.Response(200 if self.members.pop(f"spaces/{path}", None) else 404, json={})
        new = json.loads(body)
        assert new["role"] == "COHOST" and path == f"S{CODE}/members"
        if new["email"] in self.refuse:
            return httpx.Response(400, json={"error": {"message": "no account"}})
        if new["email"] in self.members.values():
            return httpx.Response(409, json={"error": {"message": "exists"}})
        self.n += 1
        self.members[f"spaces/{path}/m{self.n}"] = new["email"]
        return httpx.Response(200, json={"name": f"spaces/{path}/m{self.n}"})

    @property
    def emails(self):
        return sorted(self.members.values())


@pytest.fixture()
def google(owner, monkeypatch):
    fake = Google()
    monkeypatch.setattr(meet, "http", lambda: httpx.Client(transport=httpx.MockTransport(fake)))
    with owner.connect().execution_options(isolation_level="AUTOCOMMIT") as lock:
        lock.execute(text("SELECT pg_advisory_lock(hashtext('meet_cohosts'))"))

        def wipe():
            lock.execute(text("DELETE FROM meet_account"))
            lock.execute(text("DELETE FROM meet_room"))
            # Termine aus dem Test davor liegen bis zum Ende des Moduls
            lock.execute(text("UPDATE event SET meeting = NULL WHERE meeting->>'url' ~ :c"), {"c": f"{CODE}|{OTHER}"})
            meet._tokens.clear()

        wipe()
        lock.execute(text("""INSERT INTO meet_account (id, client_id, client_secret_enc, refresh_token_enc, email)
                             VALUES (:i, 'pytest', :s, :r, 'verein@verein.example')"""),
                     {"i": meet.ACCOUNT, "s": meet._enc("s"), "r": meet._enc("r")})
        yield fake
        wipe()
        lock.execute(text("SELECT pg_advisory_unlock(hashtext('meet_cohosts'))"))


@pytest.fixture()
def mail(owner):
    with owner.connect() as c:
        return {m: c.execute(text("""SELECT email_normalized FROM member_email WHERE member_id = :m
                                     ORDER BY priority LIMIT 1"""), {"m": m}).scalar_one() for m in (ADA, TOM, MIA)}


def sync():
    for _ in range(20):
        if not meet_cohosts.sync_once():
            return
    raise AssertionError("kommt nicht zur Ruhe")


def update(client, owner, eid, new):
    r = cmd(client, token_for(ADA), "event.update",
            {"event_id": str(eid), "generation": generation(owner, eid), "fields": new})
    assert r.status_code == 202, r.text


def test_folgt_den_verantwortlichen(google, client, owner, schwimmen, mail):
    kw = {"meeting": {"url": LINK}}
    eid, _ = create(client, owner, schwimmen, responsible_ids=[str(TOM)], **kw)
    sync()
    assert google.emails == [mail[TOM]]
    assert [(p, m, c["moderation"]) for p, m, c in google.patched] == [(f"S{CODE}", MODERATED, "ON")]
    assert "HOSTS_ONLY" not in str(google.patched)

    update(client, owner, eid, fields(schwimmen, next_weekday(2), responsible_ids=[str(TOM), str(MIA)], **kw))
    sync()
    assert google.emails == sorted([mail[TOM], mail[MIA]])
    update(client, owner, eid, fields(schwimmen, next_weekday(2), responsible_ids=[str(MIA)], **kw))
    sync()
    assert google.emails == [mail[MIA]]

    # Vertretung für einen einzelnen Termin
    occ = occurrences(owner, eid)[0].id
    r = cmd(client, token_for(ADA), "occurrence.set_responsibles",
            {"occurrence_id": str(occ), "member_ids": [str(TOM)]})
    assert r.status_code == 202, r.text
    sync()
    assert google.emails == sorted([mail[TOM], mail[MIA]])

    assert cmd(client, token_for(ADA), "event.delete", {"event_id": str(eid)}).status_code == 202
    sync()
    assert google.emails == []
    with owner.connect() as c:
        assert not c.execute(text("SELECT 1 FROM meet_room WHERE code = :c"), {"c": CODE}).first()


def test_fremder_link_bleibt_unberuehrt(google, client, owner, schwimmen):
    create(client, owner, schwimmen, responsible_ids=[str(TOM)],
           meeting={"url": f"https://meet.google.com/{OTHER}"})
    sync()
    assert google.emails == [] and google.patched == []
    with owner.connect() as c:
        assert c.execute(text("SELECT space FROM meet_room WHERE code = :c"), {"c": OTHER}).one() == (None,)


def test_ablehnung_sieht_die_verwaltung_und_wird_wiederholt(google, client, owner, api_engine, schwimmen, mail):
    google.refuse = {mail[TOM]}
    create(client, owner, schwimmen, responsible_ids=[str(TOM), str(MIA)], meeting={"url": LINK})
    sync()
    assert google.emails == [mail[MIA]]
    assert [(e["email"], e["error"]) for e in meet.status(who(ADA))["cohost_errors"]] == \
        [(mail[TOM], "Google: no account")]
    with api_engine.begin() as c:
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
        assert not c.execute(text("SELECT 1 FROM meet_cohost")).first()
    google.refuse = set()
    sync()
    assert google.emails == [mail[MIA]]  # nicht bei jedem Lauf
    with owner.begin() as c:
        c.execute(text("UPDATE meet_cohost SET tried_at = now() - interval '7 hours' WHERE error IS NOT NULL"))
        c.execute(text("UPDATE meet_account SET connected_at = now() - interval '1 day'"))
    sync()
    assert google.emails == sorted([mail[TOM], mail[MIA]]) and meet.status(who(ADA))["cohost_errors"] == []


def test_stoerung_und_schon_eingetragen(google, client, owner, schwimmen, mail):
    create(client, owner, schwimmen, responsible_ids=[str(TOM)], meeting={"url": LINK})
    google.down = True
    with pytest.raises(meet_cohosts.Unavailable):
        meet_cohosts.sync_once()
    google.down, google.members = False, {f"spaces/S{CODE}/members/alt": mail[TOM]}
    sync()
    with owner.connect() as c:
        row = c.execute(text("SELECT name, error FROM meet_cohost WHERE code = :c"), {"c": CODE}).one()
    assert row == (f"spaces/S{CODE}/members/alt", None)


def test_getrennt_vergisst_alles(google, client, owner, schwimmen):
    create(client, owner, schwimmen, responsible_ids=[str(TOM)], meeting={"url": LINK})
    sync()
    with owner.begin() as c:
        c.execute(text("DELETE FROM meet_account"))
    assert meet_cohosts.sync_once() == 0
    with owner.connect() as c:
        assert not c.execute(text("SELECT 1 FROM meet_cohost")).first()
