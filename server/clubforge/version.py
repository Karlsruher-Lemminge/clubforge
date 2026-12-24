"""Öffentliche Versionsauskunft (`GET /api/v1/version`): ohne Login, ohne Mitgliederdaten, ohne Datenbankzugriff."""

from functools import cache
from pathlib import Path

from fastapi import APIRouter, Response

from .config import SERVER_BUILD, SERVER_VERSION, settings
from .login_broker import AUTH_MIN_APP_VERSION
from .manifest import _version_max

router = APIRouter()

_ROOT = Path(__file__).resolve().parent.parent


@cache
def migration_head() -> str | None:
    """Neueste Migration im Image (nicht der Stand der Datenbank); `None`, wenn alembic/ fehlt."""
    try:
        from alembic.config import Config
        from alembic.script import ScriptDirectory

        cfg = Config()
        cfg.set_main_option("script_location", str(_ROOT / "alembic"))
        return ScriptDirectory.from_config(cfg).get_current_head()
    except Exception:
        return None


def version_info() -> dict:
    return {
        "version": SERVER_VERSION,
        "build": SERVER_BUILD,
        "migration": migration_head(),
        "min_app_version": _version_max(settings.club.min_app_version, AUTH_MIN_APP_VERSION),  # wie im Manifest
    }


@router.get("/api/v1/version")
def version(response: Response) -> dict:
    response.headers["Cache-Control"] = "public, max-age=60"
    response.headers["Access-Control-Allow-Origin"] = "*"
    return version_info()
