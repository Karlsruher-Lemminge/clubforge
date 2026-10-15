"""Geheimnisse in der Datenbank verschlüsseln (Fernet mit CF_SECRET_KEY, wie iCal-Tokens und Zitadel-Refresh-Tokens)."""

from cryptography.fernet import Fernet

from .config import settings


def _fernet() -> Fernet:
    return Fernet(settings.secret_key.encode())


def encrypt(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode()


def decrypt(value: str) -> str:
    return _fernet().decrypt(value.encode()).decode()
