import os
from dataclasses import dataclass, field
from urllib.parse import quote


def _env(name: str, default: str | None = None) -> str:
    value = os.environ.get(name, default)
    if value is None:
        raise RuntimeError(f"Umgebungsvariable {name} fehlt")
    return value


def _ttl(value: str | None) -> int | None:
    if not value:
        return None
    if int(value) not in (1, 7, 30, 90, 365):
        raise RuntimeError("CF_DM_DEFAULT_TTL_DAYS muss 1, 7, 30, 90 oder 365 sein")
    return int(value)


@dataclass(frozen=True)
class Settings:
    db_host: str = field(default_factory=lambda: _env("CF_DB_HOST", "postgres"))
    db_name: str = field(default_factory=lambda: _env("CF_DB_NAME", "clubforge"))
    db_user: str = field(default_factory=lambda: _env("CF_DB_USER", "cf_api"))
    db_password: str = field(default_factory=lambda: _env("CF_DB_PASSWORD", ""))
    public_url: str = field(default_factory=lambda: _env("CF_PUBLIC_URL", "https://localhost:8443"))
    sync_url: str = field(default_factory=lambda: _env("CF_SYNC_URL", "https://localhost:8444"))
    oidc_bootstrap: str = field(default_factory=lambda: _env("CF_OIDC_BOOTSTRAP", "/zitadel/bootstrap/oidc.json"))
    secret_key: str = field(default_factory=lambda: _env("CF_SECRET_KEY", ""))
    key_dir: str = field(default_factory=lambda: _env("CF_KEY_DIR", "/keys"))
    access_token_ttl_s: int = 300
    session_idle_days: int = 30
    session_max_days: int = 180
    tz: str = "Europe/Berlin"
    # Standard-Frist für neue Direktnachrichten in Tagen (F-CHAT-09 AK1); leer = aus
    dm_default_ttl_days: int | None = field(default_factory=lambda: _ttl(os.environ.get("CF_DM_DEFAULT_TTL_DAYS")))

    # Web Push (VAPID): Kontakt im Claim `sub` (mailto: oder https://), Standard ist die öffentliche Adresse
    vapid_subject: str = field(default_factory=lambda: _env("CF_VAPID_SUBJECT", ""))
    # Mail (SMTP); ohne Host wird keine Mail versendet (Aufträge werden verworfen, Grund `mail_off`)
    smtp_host: str = field(default_factory=lambda: _env("CF_SMTP_HOST", ""))
    smtp_port: int = field(default_factory=lambda: int(_env("CF_SMTP_PORT", "1025")))
    smtp_user: str = field(default_factory=lambda: _env("CF_SMTP_USER", ""))
    smtp_password: str = field(default_factory=lambda: _env("CF_SMTP_PASSWORD", ""))
    smtp_security: str = field(default_factory=lambda: _env("CF_SMTP_SECURITY", "none"))  # none | starttls | ssl
    mail_from: str = field(
        default_factory=lambda: _env("CF_MAIL_FROM", "Karlsruher Lemminge <noreply@karlsruher-lemminge.de>"))
    club_name: str = field(default_factory=lambda: _env("CF_CLUB_NAME", "Karlsruher Lemminge"))

    @property
    def db_url(self) -> str:
        return (
            f"postgresql+psycopg://{quote(self.db_user)}:{quote(self.db_password)}"
            f"@{self.db_host}:5432/{self.db_name}"
        )


settings = Settings()


def push_extra_hosts() -> frozenset[str]:
    """Zusätzlich erlaubte Push-Ziele (`host:port`, durch Komma getrennt). Nur für Tests mit einem eigenen Empfänger;
    wird bei jedem Aufruf gelesen, damit Tests die Umgebung setzen können."""
    return frozenset(h.strip().lower() for h in os.environ.get("CF_PUSH_EXTRA_HOSTS", "").split(",") if h.strip())
