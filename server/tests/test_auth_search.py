"""Sitzungen (SPEC-v2 § 3.5) und Suche (SPEC-v2 § 6, Spike S10)."""

import json
import os
import statistics
import time

from sqlalchemy import text

from clubforge.auth import create_session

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
    # altes Token erneut vorgelegt → Sitzung gilt als kompromittiert und wird beendet
    r2 = client.post("/api/v1/auth/refresh", json={"refresh_token": raw})
    assert r2.status_code == 401 and r2.json()["code"] == "session_revoked"
    r3 = client.post("/api/v1/auth/refresh", json={"refresh_token": new})
    assert r3.status_code == 401 and r3.json()["code"] == "session_revoked"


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
    r = client.post("/api/v1/commands/reaction.set", cookies={"cf_session": raw},
                    headers={"Idempotency-Key": "00000000-0000-7000-8000-000000000001"},
                    json={"message_id": "00000000-0000-7000-8000-000000000001", "emoji": "👍", "on": True})
    assert r.status_code == 403 and r.json()["code"] == "csrf"


def test_search_typo_finds_training(client):
    """„schwimen“ findet „Schwimmtraining“ (Tippfehler + Präfix + zusammengesetztes Wort)."""
    t = token_for(PERSONAS["mia"])
    r = client.get("/api/v1/search", params={"q": "schwimen"}, headers={"Authorization": f"Bearer {t}"})
    titles = [h["title"] for h in r.json()["hits"] if h["type"] == "event"]
    assert "Schwimmtraining" in titles, r.json()


def test_search_latency_p95(client):
    t = token_for(PERSONAS["mia"])
    took = []
    for q in ["schwimen", "intervalle", "treffpunkt", "radausfahrt", "loipe", "kontrollwort", "bahn", "startplatz"] * 8:
        r = client.get("/api/v1/search", params={"q": q}, headers={"Authorization": f"Bearer {t}"})
        took.append(r.json()["took_ms"])
    p95 = statistics.quantiles(took, n=20)[18]
    os.makedirs("/tmp/reports", exist_ok=True)
    with open("/tmp/reports/search.json", "w") as f:
        json.dump({"p50_ms": statistics.median(took), "p95_ms": p95, "n": len(took)}, f)
    assert p95 < 300  # Ziel auf dem Zielserver < 100 ms; auf dem Pi nur Richtwert


def test_logout_revokes(client):
    t = token_for(PERSONAS["eva"])
    assert client.post("/api/v1/auth/logout", headers={"Authorization": f"Bearer {t}"}).status_code == 204
    assert client.get("/api/v1/me", headers={"Authorization": f"Bearer {t}"}).status_code == 401
    time.sleep(0)
