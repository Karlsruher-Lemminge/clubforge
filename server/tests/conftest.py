import os
import random
from uuid import UUID

import httpx
import pytest
from sqlalchemy import create_engine, text

from clubforge.auth import Principal, create_session, issue_access_token
from clubforge.config import settings
from clubforge.ids import stable

API = os.environ.get("CF_API_URL", "http://api:8000")
POWERSYNC = os.environ.get("CF_POWERSYNC_URL", "http://powersync:8080")


def member_id(email: str) -> UUID:
    return stable("member", email)


PERSONAS = {k: member_id(f"{k}.{v}@example.org") for k, v in
            {"ada": "admin", "tom": "trainer", "mia": "mitglied", "pia": "privat", "ole": "offline",
             "eva": "extern"}.items()}


@pytest.fixture(scope="session")
def owner():
    """Verbindung als Schema-Eigentümer (umgeht RLS) – nur für Vorbereitung und Erwartungswerte."""
    return create_engine(settings.db_url)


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
