"""Versionsauskunft: eine Quelle (VERSION), Manifest und /api/v1/version zeigen dasselbe. Ohne Datenbank."""

import re
import tomllib
from pathlib import Path

from fastapi.testclient import TestClient

from clubforge import manifest, version
from clubforge.config import SERVER_VERSION, settings
from clubforge.main import app

SERVER = Path(__file__).resolve().parent.parent


def test_version_endpoint_is_public_and_matches_manifest():
    r = TestClient(app).get("/api/v1/version")
    assert r.status_code == 200
    body = r.json()
    assert set(body) == {"version", "build", "migration", "min_app_version"}
    assert body["version"] == SERVER_VERSION
    assert body["min_app_version"] == settings.club.min_app_version
    assert re.fullmatch(r"\d+\.\d+\.\d+", body["version"])
    assert manifest.build_manifest(settings, {"issuer": "https://x.example.org", "native": {"client_id": "c"}})[
        "server_version"] == body["version"]


def test_migration_head_is_newest_revision():
    newest = max(p.name[:4] for p in (SERVER / "alembic" / "versions").glob("[0-9]*.py"))
    assert version.migration_head() == newest


def test_version_matches_pyproject_when_not_overridden():
    from clubforge._version import VERSION

    project = tomllib.loads((SERVER / "pyproject.toml").read_text())["project"]["version"]
    assert VERSION == project
