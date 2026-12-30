"""Google Meet anlegen (`meet.py`): Google ist hier ein Fake im Testprozess, kein Test ruft einen fremden Dienst."""

import json
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import httpx
import jwt
import pytest
from sqlalchemy import text

from clubforge import meet
from clubforge.errors import Problem

from .conftest import PERSONAS, token_for

ADA, TOM, MIA = PERSONAS["ada"], PERSONAS["tom"], PERSONAS["mia"]
LINK = "https://meet.google.com/abc-defg-hij"
CLIENT = {"client_id": "pytest-client.apps.example", "client_secret": "pytest-geheim"}


class Google:
    def __init__(self):
        self.calls, self.scope, self.refresh, self.space = [], f"openid email {meet.SCOPE}", 200, [200]

    def __call__(self, r: httpx.Request) -> httpx.Response:
        body = r.content.decode()
        self.calls.append((str(r.url), body, r.headers.get("authorization")))
        if str(r.url) == meet.TOKEN_URL:
            if "grant_type=refresh_token" in body:
                return httpx.Response(self.refresh, json={"access_token": f"at-{len(self.calls)}", "expires_in": 3600}
                                      if self.refresh == 200 else {"error": "invalid_grant"})
            idt = jwt.encode({"email": "verein@example.org"}, "x" * 32, algorithm="HS256")
            return httpx.Response(200, json={"access_token": "at", "refresh_token": "rt-geheim", "scope": self.scope,
                                             "id_token": idt})
        if str(r.url) == meet.SPACES_URL:
            code = self.space.pop(0) if len(self.space) > 1 else self.space[0]
            return httpx.Response(code, json={"meetingUri": LINK} if code == 200 else
                                  {"error": {"message": "Meet API has not been used"}})
        return httpx.Response(200)

    def of(self, url):
        return [c for c in self.calls if c[0] == url]


@pytest.fixture()
def google(owner, monkeypatch):
    def wipe():
        with owner.begin() as c:
            c.execute(text("DELETE FROM meet_account"))
            c.execute(text("DELETE FROM meet_space"))
        meet._tokens.clear()

    fake = Google()
    monkeypatch.setattr(meet, "http", lambda: httpx.Client(transport=httpx.MockTransport(fake)))
    # Die Sperre hält den Worker des Stacks heraus (meet_cohosts.loop), sonst fragte er mit diesem Konto bei Google an
    with owner.connect().execution_options(isolation_level="AUTOCOMMIT") as lock:
        lock.execute(text("SELECT pg_advisory_lock(hashtext('meet_cohosts'))"))
        wipe()
        yield fake
        wipe()
        lock.execute(text("SELECT pg_advisory_unlock(hashtext('meet_cohosts'))"))


def who(member):
    return SimpleNamespace(member_id=member)


def begin(member=ADA, **kw):
    r = meet.connect(meet.ConnectIn(**(kw or CLIENT)), who(member))
    cookie = r.headers["set-cookie"]
    return json.loads(r.body)["url"], cookie.split("=", 1)[1].split(";", 1)[0], cookie


def finish(cookie, state, code="c", error=""):
    r = meet.callback(SimpleNamespace(cookies={meet.COOKIE: cookie}), code, state, error)
    return urlsplit(r.headers["location"]).query


def connected():
    url, cookie, _ = begin()
    assert finish(cookie, parse_qs(urlsplit(url).query)["state"][0]) == "connected=1"


def refused(fn, *a):
    with pytest.raises(Problem) as e:
        fn(*a)
    return e.value.code


def test_verbinden_verlangt_nur_eigene_treffen_und_speichert_verschluesselt(google, owner):
    url, cookie, raw = begin()
    q = parse_qs(urlsplit(url).query)
    assert q["scope"] == [f"openid email {meet.SCOPE}"] and q["access_type"] == ["offline"]
    assert q["code_challenge_method"] == ["S256"] and q["redirect_uri"] == [meet.redirect_uri()]
    assert "HttpOnly" in raw and "Secure" in raw and "samesite=lax" in raw.lower() and "pytest-geheim" not in raw + url
    assert finish(cookie, "falsch") == "error=invalid_state" and finish("", q["state"][0]) == "error=invalid_state"
    assert finish(cookie, q["state"][0], "", "access_denied") == "error=meet_denied"
    assert not google.calls
    assert finish(cookie, q["state"][0]) == "connected=1"
    with owner.connect() as c:
        row = str(c.execute(text("SELECT to_jsonb(a) FROM meet_account a")).scalar_one())
        log = str(c.execute(text("""SELECT after FROM audit_log WHERE action = 'meet.connect'
                                    ORDER BY at DESC LIMIT 1""")).scalar_one())
    assert "pytest-geheim" not in row and "rt-geheim" not in row and "geheim" not in log
    s = meet.status(who(ADA))
    assert s["connected"] and s["email"] == "verein@example.org" and "geheim" not in str(s)


def test_ohne_zustimmung_zum_anlegen_wird_nichts_gespeichert(google):
    google.scope = "openid email"
    url, cookie, _ = begin()
    assert finish(cookie, parse_qs(urlsplit(url).query)["state"][0]) == "error=meet_scope_missing"
    assert not meet.status(who(ADA))["connected"]


def test_wer_darf(google, client, owner, api_engine):
    with owner.connect() as c:  # irgendwer ohne das Recht, in einer Gruppe Termine anzulegen
        mia = c.execute(text("""SELECT m.id FROM member m WHERE m.listed AND NOT EXISTS (
            SELECT 1 FROM rudel_membership rm WHERE rm.member_id = m.id
              AND cf_has_capability(m.id, rm.rudel_id, 'EVENT_CREATE')) AND NOT EXISTS (
            SELECT 1 FROM member_role r WHERE r.member_id = m.id) ORDER BY m.id LIMIT 1""")).scalar_one()
    for call in (lambda: meet.status(who(TOM)), lambda: begin(TOM), lambda: meet.disconnect(who(TOM))):
        assert refused(call) == "forbidden"
    assert refused(meet.create, who(ADA)) == "meet_unavailable"  # nichts verbunden
    connected()
    assert meet.available(who(TOM)) == {"available": True} and meet.available(who(mia)) == {"available": False}
    assert refused(meet.create, who(mia)) == "meet_unavailable"
    assert not google.of(meet.SPACES_URL)
    with api_engine.connect() as c:  # wer anlegen darf, liest die Tabelle trotzdem nicht
        c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(TOM)})
        assert c.execute(text("SELECT count(*) FROM meet_account")).scalar_one() == 0
    r = client.get("/api/v1/admin/meet", headers={"Authorization": f"Bearer {token_for(MIA)}"})
    assert r.status_code == 403
    assert client.post("/api/v1/meet").status_code == 401


def test_anlegen_ohne_anklopfen_und_mit_einem_token(google):
    connected()
    assert meet.create(who(TOM)) == {"url": LINK} and meet.create(who(ADA)) == {"url": LINK}
    spaces = google.of(meet.SPACES_URL)
    assert len(spaces) == 2 and json.loads(spaces[0][1])["config"]["accessType"] == "OPEN"
    assert sum("refresh_token" in c[1] for c in google.of(meet.TOKEN_URL)) == 1
    google.space = [401, 200]  # Token widerrufen, bevor es ablief
    assert meet.create(who(TOM)) == {"url": LINK}


def test_fehler_von_google_sieht_nur_die_verwaltung(google):
    connected()
    google.space = [403]
    with pytest.raises(Problem) as e:
        meet.create(who(TOM))
    assert e.value.code == "meet_refused" and "has not been used" not in (e.value.detail or "")
    assert "has not been used" in meet.status(who(ADA))["last_error"]
    google.space = [200]
    meet.create(who(TOM))
    assert meet.status(who(ADA))["last_error"] is None
    meet._tokens.clear()
    google.refresh = 400
    assert refused(meet.create, who(TOM)) == "meet_disconnected"


def test_tageslimit(google, monkeypatch):
    connected()
    monkeypatch.setattr(meet, "PER_DAY", 2)
    meet.create(who(TOM)), meet.create(who(TOM))
    assert refused(meet.create, who(TOM)) == "meet_limit"
    assert meet.create(who(ADA)) == {"url": LINK}


def test_trennen_widerruft(google):
    connected()
    assert meet.disconnect(who(ADA)).status_code == 204
    assert [c[1] for c in google.of(meet.REVOKE_URL)] == ["token=rt-geheim"]
    assert not meet.status(who(ADA))["connected"] and meet.available(who(ADA)) == {"available": False}
