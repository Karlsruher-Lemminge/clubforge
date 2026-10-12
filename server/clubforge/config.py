import os
from dataclasses import dataclass, field
from urllib.parse import quote


def _env(name: str, default: str | None = None) -> str:
    value = os.environ.get(name, default)
    if value is None:
        raise RuntimeError(f"Umgebungsvariable {name} fehlt")
    return value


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

    @property
    def db_url(self) -> str:
        return (
            f"postgresql+psycopg://{quote(self.db_user)}:{quote(self.db_password)}"
            f"@{self.db_host}:5432/{self.db_name}"
        )


settings = Settings()
