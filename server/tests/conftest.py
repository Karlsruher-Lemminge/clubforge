import os
import random
import time
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from sqlalchemy import create_engine, text

from clubforge.auth import Principal, create_session, issue_access_token
from clubforge.config import settings
from clubforge.ids import stable

from .replication import wait_replicated

API = os.environ.get("CF_API_URL", "http://api:8000")
POWERSYNC = os.environ.get("CF_POWERSYNC_URL", "http://powersync:8080")


def member_id(email: str) -> UUID:
    return stable("member", email)


PERSONAS = {k: member_id(f"{k}.{v}@example.org") for k, v in
            {"ada": "admin", "tom": "trainer", "mia": "mitglied", "pia": "privat", "ole": "offline",
             "eva": "extern"}.items()}


@pytest.fixture(scope="session", autouse=True)
def signing_key_ready():
    """Vor allen Tests: Den Signaturschlüssel legt die API beim ersten Bedarf an, hier ist /keys nur lesbar. Darum JWKS
    abrufen und warten, bis die Datei da ist; sonst scheitert token_for im ersten Test auf einem frischen Stack."""
    path = Path(settings.key_dir) / "signing-ed25519.pem"
    deadline = time.monotonic() + 60
    while not path.exists():
        try:
            httpx.get(f"{API}/api/v1/auth/jwks.json", timeout=5)
        except httpx.HTTPError:
            pass  # API startet noch
        if path.exists():
            break
        if time.monotonic() > deadline:
            pytest.exit(f"Signaturschlüssel {path} fehlt auch nach dem Abruf von {API}/api/v1/auth/jwks.json", 1)
        time.sleep(0.5)


@pytest.fixture(scope="session")
def owner():
    """Verbindung als Schema-Eigentümer (umgeht RLS) – nur für Vorbereitung und Erwartungswerte."""
    return create_engine(settings.db_url)


@pytest.fixture(scope="session", autouse=True)
def powersync_ready(owner):
    """Vor allen Tests: PowerSync hat alles repliziert, was bis jetzt in der Datenbank steht. Direkt nach dem Seed hängt
    die Replikation in CI minutenlang hinterher, und Syncs liefern dann z. B. noch gar keine club_setting-Zeilen."""
    try:
        wait_replicated(owner)
    except TimeoutError as e:
        pytest.exit(str(e), 1)


@pytest.fixture(scope="session")
def api_engine():
    """Verbindung als cf_api – unterliegt RLS."""
    url = settings.db_url.replace(f"{settings.db_user}:", "cf_api:", 1).replace(
        settings.db_password, os.environ["CF_API_DB_PASSWORD"], 1)
    return create_engine(url)


def token_for(m: UUID) -> str:
    sid, _ = create_session(m, "native", device="pytest", platform="test")
    return issue_access_token(Principal(m, sid))[0]


@pytest.fixture(scope="session")
def client():
    return httpx.Client(base_url=API, timeout=30)


@pytest.fixture(scope="session")
def sample_members(owner) -> list[UUID]:
    with owner.connect() as c:
        ids = [r.id for r in c.execute(text("SELECT id FROM member WHERE status = 'active' ORDER BY id"))]
    rnd = random.Random(7)
    return list(PERSONAS.values()) + rnd.sample([i for i in ids if i not in PERSONAS.values()], 14)
