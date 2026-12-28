"""Sitzungen (SPEC-v2 § 3.5) und Suche (SPEC-v2 § 6, Spike S10)."""

import json
import os
import statistics
import time
from types import SimpleNamespace

from sqlalchemy import text

from clubforge import search
from clubforge.auth import SESSION_COOKIE, create_session
from clubforge.search import _hit, snippet

from .conftest import PERSONAS, token_for


def test_jwks_and_token_shape(client):
    jwks = client.get("/api/v1/auth/jwks.json").json()
    assert jwks["keys"][0]["alg"] == "EdDSA"


def test_refresh_rotation_and_reuse_detection(client):
    _, raw = create_session(PERSONAS["ole"], "native", device="pytest")
    r1 = client.post("/api/v1/auth/refresh", json={"refresh_token": raw})
    assert r1.status_code == 200, r1.text
    new = r1.json()["refresh_token"]
    assert new != raw
    # Antwort verloren: Das vorige Token gilt weiter, auch mehrmals, solange niemand mit dem neuen erneuert hat
    r2 = client.post("/api/v1/auth/refresh", json={"refresh_token": raw})
    r3 = client.post("/api/v1/auth/refresh", json={"refresh_token": raw})
    assert (r2.status_code, r3.status_code) == (200, 200)
    # Zwei Seiten mit derselben Sitzung (Diebstahl): Wer das überholte Token vorlegt, beendet sie für beide
    for old in (new, r3.json()["refresh_token"]):
        r = client.post("/api/v1/auth/refresh", json={"refresh_token": old})
        assert r.status_code == 401 and r.json()["code"] == "session_revoked"


def test_refresh_after_lost_answer_ends_with_the_next_rotation(client):
    _, raw = create_session(PERSONAS["ole"], "native", device="pytest")
    client.post("/api/v1/auth/refresh", json={"refresh_token": raw})  # Antwort kam nie an
    got = client.post("/api/v1/auth/refresh", json={"refresh_token": raw}).json()["refresh_token"]
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": got}).status_code == 200
    r = client.post("/api/v1/auth/refresh", json={"refresh_token": raw})
    assert r.status_code == 401 and r.json()["code"] == "session_revoked"


def test_revoked_session_rejects_access_token(client, owner):
    token = token_for(PERSONAS["ole"])
    assert client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"}).status_code == 200
    with owner.begin() as c:
        c.execute(text("UPDATE session SET revoked_at = now() WHERE member_id = :m AND revoked_at IS NULL"),
                  {"m": PERSONAS["ole"]})
    r = client.get("/api/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 401 and r.json()["code"] == "session_revoked"


def test_cookie_write_needs_csrf_header(client):
    _, raw = create_session(PERSONAS["mia"], "web")
    r = client.post("/api/v1/commands/reaction.set", cookies={SESSION_COOKIE: raw},
                    headers={"Idempotency-Key": "00000000-0000-7000-8000-000000000001"},
                    json={"message_id": "00000000-0000-7000-8000-000000000001", "emoji": "👍", "on": True})
    assert r.status_code == 403 and r.json()["code"] == "csrf"


def test_search_typo_finds_training(client):
    """„schwimen“ findet „Schwimmtraining“ (Tippfehler + Präfix + zusammengesetztes Wort)."""
    t = token_for(PERSONAS["mia"])
    r = client.get("/api/v1/search", params={"q": "schwimen"}, headers={"Authorization": f"Bearer {t}"})
    titles = [h["title"] for h in r.json()["hits"] if h["type"] == "event"]
    assert "Schwimmtraining" in titles, r.json()


def test_typo_tolerance_follows_word_length(client):
    """Kurze Wörter nur als Wortanfang, ohne Tippfehler: „rad“ findet die Radausfahrt, „zum“ und „wer“ treffen nicht
    jeden zweiten Termin (vorher galt Abstand 2 mit Präfix für fast jede Anfrage). Lange Wörter vertragen Fehler, aber
    erst, wenn genau nichts zu finden ist."""
    m, p = search.matcher([["wer"], ["baden"], ["schwimen"], ["schwimmtrainig"]], fuzzy=True)
    assert p == {"r0_0": "wer.*", "r1_0": "baden.*", "r2_0": "schwimen.*", "f2_0": "schwimen",
                 "r3_0": "schwimmtrainig.*", "f3_0": "schwimmtrainig"}
    assert m("title", "description").count(" AND ") == 3
    m, p = search.matcher([["rad", "fahrrad"]])
    assert p == {"r0_0": "rad.*", "e0_0": "rad", "r0_1": "fahrrad.*", "e0_1": "fahrrad"}
    t = token_for(PERSONAS["mia"])

    def events(q: str) -> list[str]:
        r = client.get("/api/v1/search", params={"q": q, "types": "event", "limit": 50},
                       headers={"Authorization": f"Bearer {t}"}).json()
        return [h["title"] for h in r["hits"] if h["match"] != "meaning"]

    assert any(x.startswith("Radausfahrt") for x in events("rad"))
    assert "Schwimmtraining" in events("schwimmtrainig")
    assert events("wer zum") == []


def test_every_word_must_match(client):
    """Alle Wörter müssen vorkommen (wie auf dem Gerät), in Titel oder Beschreibung; vorher reichte eines. Ohne
    Tippfehler, solange es genaue Treffer gibt: „baden“ wird gestemmt zu „bad“ und traf mit einem Fehler „Rad…“."""
    t = token_for(PERSONAS["mia"])

    def events(q: str) -> list[dict]:
        r = client.get("/api/v1/search", params={"q": q, "types": "event", "limit": 50},
                       headers={"Authorization": f"Bearer {t}"}).json()
        return [h for h in r["hits"] if h["match"] != "meaning"]

    # „Testverein“ steht in der Beschreibung fast jedes Termins, das erste Wort eines Titels nur bei wenigen: beide
    # zusammen finden nur diese (Titel und Beschreibung zählen gemeinsam)
    base = events("testverein")
    word = base[0]["title"].split()[0].lower()
    both = events(f"testverein {word}")
    assert both and len(both) < len(base), (word, both)
    assert all(word in f"{h['title']} {h['snippet']}".lower() for h in both), both
    assert not [h for h in events("baden") if h["title"].lower().startswith("rad")]

    """Ausschnitt um die Fundstelle statt des Anfangs, Schnitte an Wortgrenzen mit „…“, Leerraum zusammengezogen."""
    long = "Vorab " + "viel Text " * 30 + "Treffpunkt am Parkplatz Hohloh, bitte pünktlich. " + "danach " * 30
    s = snippet(long, ["treffpunkt"])
    assert s.startswith("… ") and s.endswith(" …") and "Treffpunkt am Parkplatz" in s
    assert len(s) <= 164 and not s[2].isspace()
    assert snippet("Kurz und\n\nknapp", ["knapp"]) == "Kurz und knapp"
    # Wortanfang wie das Präfix der Suche: „rad“ trifft nicht mitten in „Fahrrad“
    assert snippet("Fahrrad " * 40 + "Radtour", ["rad"]).endswith("Radtour")
    # ohne wörtliche Fundstelle (Tippfehler, Bedeutung) der Anfang
    assert snippet("Anfang " * 40, ["xyz"]).startswith("Anfang")


def test_search_snippet_without_marks():
    """Ausschnitte ohne Formatzeichen (F-CHAT-03 AK1); Titel und Links kennt nur Markdown-light, nicht der Chat."""
    row = SimpleNamespace(id=1, title="Training", body="# Neu\nWir _laufen_, Läufer*innen und Trainer*innen",
                          d="*Bahn* 3", author_id=None, published_at=None, created_at=None, conversation_id=1,
                          occ=None, occ_at=None, occurrence_id=None, news_id=None, name="plan.pdf", kind="pdf",
                          owner_type="message", ctx="*Plan* anbei", source_name=None)
    rest = "Wir laufen, Läufer*innen und Trainer*innen"
    assert _hit("news", row, 1, ["laufen"]).snippet == f"Neu {rest}"
    assert _hit("message", row, 1, ["laufen"]).snippet == f"# Neu {rest}"
    assert _hit("event", row, 1, ["bahn"]).snippet == "Bahn 3"
    assert _hit("file", row, 1, ["plan"]).snippet == "Plan anbei"


def test_search_message_hit_has_author_time_and_terms(client):
    """Nachrichtentreffer tragen Person und Zeit (die App zeigt Name und Unterhaltung vom Gerät), der Ausschnitt
    enthält das Wort, `terms` nennt die Wörter zum Markieren."""
    t = token_for(PERSONAS["mia"])
    r = client.get("/api/v1/search", params={"q": "Kontrollwort", "types": "message"},
                   headers={"Authorization": f"Bearer {t}"}).json()
    assert r["terms"] == ["kontrollwort"]
    words = [h for h in r["hits"] if h["match"] != "meaning"]
    assert words, r
    for h in words:
        assert h["author_id"] and h["at"].endswith("Z"), h
        assert "kontrollwort" in h["snippet"].lower(), h


def test_search_latency_p95(client):
    """NF-Ziel p95 < 300 ms (Zielserver < 100 ms). Erst aufwärmen, dann drei Runden; maßgeblich ist der Median der drei
    p95, damit eine einzelne Lastspitze nicht entscheidet. CF_SEARCH_P95_MS hebt die Grenze dort an, wo nicht die
    Zielhardware läuft (CI)."""
    limit = float(os.environ.get("CF_SEARCH_P95_MS", "300"))
    t = token_for(PERSONAS["mia"])
    words = ["schwimen", "intervalle", "treffpunkt", "radausfahrt", "loipe", "kontrollwort", "bahn", "startplatz"]

    def took(q: str) -> float:
        r = client.get("/api/v1/search", params={"q": q}, headers={"Authorization": f"Bearer {t}"})
        return r.json()["took_ms"]

    for q in words * 2:  # aufwärmen: Verbindungen, Abfragepläne, Caches
        took(q)
    rounds = [[took(q) for q in words * 12] for _ in range(3)]
    p95s = [statistics.quantiles(r, n=20)[18] for r in rounds]
    p95 = statistics.median(p95s)
    every = [x for r in rounds for x in r]
    os.makedirs("/tmp/reports", exist_ok=True)
    with open("/tmp/reports/search.json", "w") as f:
        json.dump({"p50_ms": statistics.median(every), "p95_ms": p95, "p95_rounds_ms": p95s, "n": len(every),
                   "limit_ms": limit}, f)
    assert p95 < limit, p95s


def test_logout_revokes(client):
    t = token_for(PERSONAS["eva"])
    assert client.post("/api/v1/auth/logout", headers={"Authorization": f"Bearer {t}"}).status_code == 204
    assert client.get("/api/v1/me", headers={"Authorization": f"Bearer {t}"}).status_code == 401
    time.sleep(0)


# ---------------------------------------------------------------- Fehler beim Web-Login (Mensch im Browser)


def _fehler(r):
    """Code aus der Weiterleitung auf die App-Seite; der Browser sieht nie das rohe JSON."""
    assert r.status_code == 303, r.text
    loc = r.headers["location"]
    assert loc.startswith("/login?error="), loc
    return loc.split("=", 1)[1]


def test_callback_oidc_error_redirects_without_free_text(client):
    r = client.get("/api/v1/auth/callback", params={"error": "<script>alert(1)</script>"}, follow_redirects=False)
    assert _fehler(r) == "oidc_error"  # nur der Code, nichts vom Aufrufer in der URL
    assert "script" not in r.headers["location"]


def test_callback_without_login_cookie_is_invalid_state(client):
    r = client.get("/api/v1/auth/callback", params={"code": "x", "state": "y"}, follow_redirects=False)
    assert _fehler(r) == "invalid_state"  # z. B. nach dem Zurück-Knopf


def test_callback_with_wrong_state_is_invalid_state(client):
    from clubforge.login_broker import _flow_fernet

    cookie = _flow_fernet().encrypt(json.dumps({"p": "zitadel", "s": "richtig", "n": "n", "v": "v",
                                                "c": {"k": "web"}}).encode()).decode()
    r = client.get("/api/v1/auth/callback", params={"code": "x", "state": "falsch"}, cookies={"cf_oidc": cookie},
                   follow_redirects=False)
    assert _fehler(r) == "invalid_state"


def test_login_error_redirect_maps_codes():
    from urllib.parse import unquote

    from clubforge.login_broker import LOGIN_ERRORS, login_error_redirect

    for code in LOGIN_ERRORS:
        r = login_error_redirect(code)
        assert r.status_code == 303 and unquote(r.headers["location"]) == f"/login?error={code}"
    # unbekannte Codes (und damit jeder Freitext) werden zu einem festen Code
    assert login_error_redirect("irgendwas; <b>").headers["location"] == "/login?error=login_failed"
    r = login_error_redirect("not_member")
    assert "cf_oidc" in r.headers["set-cookie"]  # Login-Vorgang ist beendet


def test_member_matching_errors_become_login_errors(owner):
    from clubforge.errors import Problem
    from clubforge.login_broker import ProviderCfg, login_error_redirect, resolve_member

    p = ProviderCfg(id="zitadel", type="oidc", template="zitadel", label="Z", icon="key", issuer="https://x",
                    client_id="c", secret=None, scopes="openid", extra_params={}, link_by_email=True,
                    allowed_domains=[], required_claims={}, settings={}, enabled=True, position=0)
    try:
        resolve_member(p, {"sub": "unbekannt-sub", "email": "niemand@example.org", "email_verified": False})
        raise AssertionError("erwartet email_not_verified")
    except Problem as e:
        assert login_error_redirect(e.code).headers["location"] == "/login?error=email_not_verified"
    try:
        resolve_member(p, {"sub": "unbekannt-sub", "email": "niemand@example.org", "email_verified": True})
        raise AssertionError("erwartet not_member")
    except Problem as e:
        assert login_error_redirect(e.code).headers["location"] == "/login?error=not_member"
    finally:  # die Ablehnung steht für die Admins in sync_conflict (F-ADM-04)
        with owner.begin() as c:
            c.execute(text("DELETE FROM sync_conflict WHERE kind = 'login_rejected' AND key = 'unbekannt-sub'"))


def test_native_session_errors_stay_problem_json(client):
    r = client.post("/api/v1/auth/refresh", json={"refresh_token": "kaputt"})
    assert r.status_code == 401 and r.headers["content-type"].startswith("application/problem+json")


# ---------------------------------------------------------------- Abmelden beim Anbieter (RP-initiated Logout)


def test_end_session_url(monkeypatch):
    from urllib.parse import parse_qs, urlsplit

    from clubforge import login_broker as lb

    assert lb.end_session_url(None) is None
    assert lb.end_session_url("ohne-weg") is None
    cfg = SimpleNamespace(issuer="https://login.example.org", client_id="web-client")
    monkeypatch.setattr(lb, "usable", lambda pid, kind=None: cfg)
    monkeypatch.setattr(lb, "discovery", lambda _i: {"end_session_endpoint": "https://login.example.org/oidc/v1/end_session"})
    url = lb.end_session_url("zitadel|hint.jwt.token")
    q = parse_qs(urlsplit(url).query)
    assert url.startswith("https://login.example.org/oidc/v1/end_session?")
    assert q["id_token_hint"] == ["hint.jwt.token"]
    assert q["post_logout_redirect_uri"] == [lb.settings.public_url + "/"]
    assert q["client_id"] == ["web-client"]
    monkeypatch.setattr(lb, "discovery", lambda _i: {})
    assert lb.end_session_url("zitadel|hint.jwt.token") is None


def test_limit_grows_up_to_max(client):
    """„Weitere laden“ hebt `limit` in Schritten an; mehr als `MAX_LIMIT` je Art gibt es nicht."""
    t = token_for(PERSONAS["mia"])

    def n(limit: int) -> int:
        r = client.get("/api/v1/search", params={"q": "Kontrollwort", "types": "message", "limit": limit},
                       headers={"Authorization": f"Bearer {t}"}).json()
        return len([h for h in r["hits"] if h["match"] != "meaning"])

    assert n(20) == 20 and 20 < n(40) <= 40
    assert n(1000) <= search.MAX_LIMIT

