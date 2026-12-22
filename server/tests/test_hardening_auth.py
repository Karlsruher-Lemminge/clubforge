"""Härtung von Anmeldung, Sitzungen und Schlüsseln (Review 2026-10, Bereich B und G1)."""

import os

import pytest
from cryptography.fernet import Fernet
from sqlalchemy import text

from clubforge import ical, keys, mail
from clubforge.auth import SESSION_COOKIE, Principal, create_session, issue_access_token
from clubforge.errors import Problem
from clubforge.ids import uuid7

from .conftest import PERSONAS


def bearer(t: str) -> dict:
    return {"Authorization": f"Bearer {t}"}


# ---------------------------------------------------------------- Sitzungen


def test_token_endpoint_needs_cookie_not_bearer(client):
    """Aus einem abgegriffenen Access-Token lässt sich keine Kette neuer Tokens machen."""
    sid, raw = create_session(PERSONAS["mia"], "web")
    t, _ = issue_access_token(Principal(PERSONAS["mia"], sid))
    r = client.get("/api/v1/auth/token", headers=bearer(t))
    assert r.status_code == 403 and r.json()["code"] == "cookie_required", r.text
    r = client.get("/api/v1/auth/token", cookies={SESSION_COOKIE: raw})
    assert r.status_code == 200 and r.json()["member_id"] == str(PERSONAS["mia"])


def test_expired_session_rejects_access_token(client, owner):
    """Bearer-Tokens gelten nur, solange die Sitzung nicht abgelaufen ist (Leerlauf und Höchstdauer)."""
    for column in ("expires_at", "max_expires_at"):
        sid, _ = create_session(PERSONAS["ole"], "native", device="pytest")
        t, _ = issue_access_token(Principal(PERSONAS["ole"], sid))
        assert client.get("/api/v1/me", headers=bearer(t)).status_code == 200
        with owner.begin() as c:
            c.execute(text(f"UPDATE session SET {column} = now() - interval '1 minute' WHERE id = :id"), {"id": sid})
        r = client.get("/api/v1/me", headers=bearer(t))
        assert r.status_code == 401 and r.json()["code"] == "session_revoked", (column, r.text)


def test_refresh_reuse_older_than_one_rotation_revokes(client):
    _, raw0 = create_session(PERSONAS["ole"], "native", device="pytest")
    raw1 = client.post("/api/v1/auth/refresh", json={"refresh_token": raw0}).json()["refresh_token"]
    raw2 = client.post("/api/v1/auth/refresh", json={"refresh_token": raw1}).json()["refresh_token"]
    r = client.post("/api/v1/auth/refresh", json={"refresh_token": raw0})  # zwei Rotationen alt
    assert r.status_code == 401 and r.json()["code"] == "session_revoked"
    r = client.post("/api/v1/auth/refresh", json={"refresh_token": raw2})
    assert r.status_code == 401 and r.json()["code"] == "session_revoked"


def test_native_redeem_limits_field_lengths(client):
    r = client.post("/api/v1/auth/native/redeem",
                    json={"code": "x", "code_verifier": "v" * 50, "device_name": "d" * 1000})
    assert r.status_code == 422


# ---------------------------------------------------------------- Kalender-Abo, Abmelde-Link


def test_unknown_ical_tokens_do_not_fill_rate_limit_table():
    before = set(ical._hits)
    for _ in range(20):
        r = ical.feed(f"erfunden-{uuid7()}")
        assert r.status_code == 404
    assert set(ical._hits) <= before


def test_unsubscribe_token_with_non_ascii_is_400():
    for bad in ("äöü.ß", "abc.ä", "."):
        with pytest.raises(Problem) as e:
            mail.read_unsubscribe_token(bad)
        assert e.value.status == 400


# ---------------------------------------------------------------- Schlüssel


def test_secret_key_is_checked():
    for bad in ("", "kurz", "x" * 44):
        with pytest.raises(RuntimeError):
            keys.check_secret_key(bad)
    keys.check_secret_key(Fernet.generate_key().decode())


def test_derived_fernet_key_differs_per_purpose():
    a, b = keys.derived_fernet_key("oidc-cookie"), keys.derived_fernet_key("anderes")
    assert a != b and Fernet(a) and a.decode() != keys.settings.secret_key


def test_key_creation_survives_leftover_temp_file(tmp_path):
    (tmp_path / "k.tmp").write_bytes(b"halb")  # Rest eines abgestürzten Starts (alte Namensform)
    path = tmp_path / "k.pem"
    assert keys._load_or_create(path, lambda: b"neu") == b"neu"
    assert keys._load_or_create(path, lambda: b"anders") == b"neu"
    assert sorted(p.name for p in tmp_path.iterdir()) == ["k.pem", "k.tmp"]


@pytest.mark.skipif(os.geteuid() == 0, reason="root schreibt auch in schreibgeschützte Verzeichnisse")
def test_key_missing_on_read_only_dir(tmp_path):
    ro = tmp_path / "ro"
    ro.mkdir()
    ro.chmod(0o500)
    try:
        with pytest.raises(keys.KeyMissing):
            keys._load_or_create(ro / "k.pem", lambda: b"neu")
    finally:
        ro.chmod(0o700)
