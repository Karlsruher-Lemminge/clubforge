import os
from dataclasses import dataclass, field
from urllib.parse import quote

from ._version import VERSION
from .terms import Group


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


# Version aus VERSION (set-version.sh); der Image-Build kann CF_VERSION/CF_BUILD setzen (im Container kein Repo)
SERVER_VERSION = os.environ.get("CF_VERSION") or VERSION
SERVER_BUILD = os.environ.get("CF_BUILD") or None


def _csv(value: str) -> tuple[str, ...]:
    return tuple(v.strip() for v in value.split(",") if v.strip())


def _default_mail_from() -> str:
    url = _env("CF_PUBLIC_URL", "https://localhost:8443")
    host = url.split("://", 1)[-1].split("/", 1)[0].split(":", 1)[0]
    name = _env("CF_CLUB_NAME", "") or _env("CLUB_NAME", "") or "Clubforge"
    return f"{name} <noreply@{host}>"


FONT_SET_IDS = ("fjalla-lato", "bigshoulders-barlow")
DEFAULT_FONT = "fjalla-lato"
# Schrift der Instanz aus deploy/branding (club_font.py); gilt nur, solange die Dateien dort liegen
CUSTOM_FONT = "custom"


def _choice(value: str | None, allowed: tuple[str, ...], default: str) -> str:
    return value if value in allowed else default


CLUBFORGE_INK = "#1b1714"  # Tinte der clubforge-Marke (CLUBFORGE_COLORS in packages/core/src/theme.ts)


@dataclass(frozen=True)
class Club:
    """Vereinsmarke fürs Instanz-Manifest (SPEC-plattform § 5.1). Ohne Angaben gilt die clubforge-Marke (Tinte, Ember;
    `CLUBFORGE_COLORS` in packages/core/src/theme.ts); Vereinsfarben kommen nur über CLUB_* oder den Admin-Bereich.
    Logo-Pfade mit „/“ am Anfang gelten relativ zur öffentlichen Adresse."""

    name: str = field(default_factory=lambda: os.environ.get("CLUB_NAME") or "Clubforge")
    short_name: str = field(
        default_factory=lambda: os.environ.get("CLUB_SHORT_NAME") or os.environ.get("CLUB_NAME") or "Clubforge")
    logo: str = field(default_factory=lambda: os.environ.get("CLUB_LOGO") or "")
    logo_light: str = field(default_factory=lambda: os.environ.get("CLUB_LOGO_LIGHT") or "")
    favicon: str = field(default_factory=lambda: os.environ.get("CLUB_FAVICON") or "")
    primary: str = field(default_factory=lambda: os.environ.get("CLUB_PRIMARY") or "#d9540c")
    dark: str = field(default_factory=lambda: os.environ.get("CLUB_DARK") or CLUBFORGE_INK)
    accent: str = field(default_factory=lambda: os.environ.get("CLUB_ACCENT") or "#f26a1b")
    signal: str = field(default_factory=lambda: os.environ.get("CLUB_SIGNAL") or "#d9540c")
    primary_dark: str = field(default_factory=lambda: os.environ.get("CLUB_PRIMARY_DARK") or "")
    # Leer: `manifest.header_dark` leitet sie aus `dark` ab
    header_dark: str = field(default_factory=lambda: os.environ.get("CLUB_HEADER_DARK") or "")
    signal_dark: str = field(default_factory=lambda: os.environ.get("CLUB_SIGNAL_DARK")
                             or os.environ.get("CLUB_SIGNAL") or "#f26a1b")
    # Schriftpaar und Farbschema (Startwerte, der Admin-Bereich überschreibt sie); unbekannte Werte gelten als Standard
    font: str = field(default_factory=lambda: _choice(os.environ.get("CLUB_FONT"), (*FONT_SET_IDS, CUSTOM_FONT),
                                                      DEFAULT_FONT))
    scheme: str = field(default_factory=lambda: _choice(os.environ.get("CLUB_SCHEME"), ("choice", "dark", "light"),
                                                        "choice"))
    # Start bei `choice` für alle, die selbst nichts gewählt haben (SPEC-darstellung F-DAR-02 AK4)
    scheme_default: str = field(default_factory=lambda: _choice(os.environ.get("CLUB_SCHEME_DEFAULT"),
                                                                ("system", "dark", "light"), "system"))
    group_one: str = field(default_factory=lambda: os.environ.get("CLUB_GROUP_ONE") or "")
    group_other: str = field(default_factory=lambda: os.environ.get("CLUB_GROUP_OTHER") or "")
    group_gender: str = field(default_factory=lambda: os.environ.get("CLUB_GROUP_GENDER") or "")
    group_compound: str = field(default_factory=lambda: os.environ.get("CLUB_GROUP_COMPOUND") or "")
    min_app_version: str = field(default_factory=lambda: os.environ.get("CF_MIN_APP_VERSION") or "0.1.0")
    # Startwert der Modulschalter (club_config.MODULES); ohne Angabe alle an, danach gilt der Admin-Bereich
    modules: tuple[str, ...] = field(default_factory=lambda: _csv(os.environ.get("CF_MODULES") or ""))

    @property
    def env_group(self) -> Group:
        """Startwert aus CLUB_GROUP_* (gilt, solange der Admin-Bereich keinen Begriff gesetzt hat); ohne Angabe der
        neutrale Standard „Gruppe“. Ein eigener Begriff ohne Mehrzahl oder Geschlecht gilt als gleichlautend und
        sächlich."""
        if not self.group_one:
            return Group(compound_override=self.group_compound)
        gender = self.group_gender if self.group_gender in ("m", "f", "n") else "n"
        return Group(self.group_one, self.group_other or self.group_one, gender, self.group_compound)

    @property
    def group(self) -> Group:
        """Begriff des Vereins für Gruppen samt Artikeln (für Texte, die der Server selbst schreibt): aus der
        Vereinskonfiguration, sonst der Startwert."""
        from . import club_config

        return club_config.term("group", club_config.cached(), self)


@dataclass(frozen=True)
class S3:
    """Object Storage für Anhänge (SPEC.md § 8.7), S3-kompatibel (Hetzner, VaultS3). Ohne Endpunkt gibt es keine
    Anhänge; alles andere läuft unverändert. `presign`: Clients erreichen den Endpunkt selbst (Hetzner), Downloads gehen
    per vorsignierter URL direkt dorthin; sonst (VaultS3 im internen Netz) reicht die API die Dateien durch."""

    endpoint: str = field(default_factory=lambda: os.environ.get("CF_S3_ENDPOINT", "").rstrip("/"))
    region: str = field(default_factory=lambda: os.environ.get("CF_S3_REGION") or "us-east-1")
    bucket: str = field(default_factory=lambda: os.environ.get("CF_S3_BUCKET", ""))
    access_key: str = field(default_factory=lambda: os.environ.get("CF_S3_ACCESS_KEY", ""))
    secret_key: str = field(default_factory=lambda: os.environ.get("CF_S3_SECRET_KEY", ""))
    prefix: str = field(default_factory=lambda: os.environ.get("CF_S3_PREFIX", "").strip("/"))
    presign: bool = field(default_factory=lambda: os.environ.get("CF_S3_PRESIGN", "true").lower() not in ("0", "false",
                                                                                                         "no"))

    @property
    def enabled(self) -> bool:
        return bool(self.endpoint and self.bucket and self.access_key and self.secret_key)


def backup_s3() -> S3:
    """Speicher für die Kopie der Einstellungen (config_history.py): der von `deploy/backup.sh`, eigenes Präfix"""
    env = lambda k: os.environ.get(f"CF_BACKUP_S3_{k}", "")  # noqa: E731
    return S3(endpoint=env("ENDPOINT").rstrip("/"), region=env("REGION") or "us-east-1", bucket=env("BUCKET"),
              access_key=env("ACCESS_KEY"), secret_key=env("SECRET_KEY"), prefix=env("PREFIX").strip("/"),
              presign=False)


def backup_s3_on() -> bool:
    """Für die API: Sie erfährt nur, dass es den Speicher gibt, die Zugangsdaten hat allein der Worker"""
    return backup_s3().enabled or os.environ.get("CF_BACKUP_S3") == "true"


@dataclass(frozen=True)
class Embeddings:
    """Semantische Suche (F-SRCH-02, SPEC-v2 § 6): Vektoren von einem Dienst im eigenen Netz (Compose-Dienst
    `embeddings`, `deploy/embeddings.sh`, oder ein text-embeddings-inference mit derselben Schnittstelle `POST /embed`).
    Ohne `CF_EMBEDDINGS_URL` gibt es nur die Volltextsuche. Inhalte gehen nie an Dritte (SPEC.md § 10)."""

    url: str = field(default_factory=lambda: os.environ.get("CF_EMBEDDINGS_URL", "").strip().rstrip("/"))
    # Name des Modells an den Vektoren: ändert er sich, rechnet der Worker alles neu
    model: str = field(default_factory=lambda: (os.environ.get("CF_EMBEDDINGS_MODEL") or "").strip()
                       or "multilingual-e5-small")
    # Treffer nur über die Bedeutung: Kosinus-Abstand höchstens `max_distance` und höchstens `margin` hinter dem besten
    # sichtbaren Treffer. Beides hängt vom Modell ab; e5 liegt eng beieinander (passend 0,11–0,17, Rauschen ab 0,18).
    max_distance: float = field(default_factory=lambda: float(os.environ.get("CF_EMBEDDINGS_MAX_DISTANCE") or "0.175"))
    margin: float = field(default_factory=lambda: float(os.environ.get("CF_EMBEDDINGS_MARGIN") or "0.03"))
    timeout_s: float = 2.0

    @property
    def enabled(self) -> bool:
        return bool(self.url)


@dataclass(frozen=True)
class Maps:
    """Kartenkacheln (SPEC.md § 8.8): eine PMTiles-Datei (Protomaps-Basemap) samt Schriften und Symbolen, selbst
    gehostet unter `/maps/` (Caddy, Volume `maps-data`, `deploy/maps.sh`). Ohne `CF_MAPS_PMTILES` zeigt die App Strecken
    als Linie ohne Hintergrund. Nur Pfade mit „/“ am Anfang (relativ zur öffentlichen Adresse): Kacheln von einem
    fremden Server gäben dort die IP-Adressen der Mitglieder preis; volle URLs schalten die Karte ab (`problem`)."""

    pmtiles: str = field(default_factory=lambda: os.environ.get("CF_MAPS_PMTILES", "").strip())
    assets: str = field(default_factory=lambda: (os.environ.get("CF_MAPS_ASSETS") or "/maps").rstrip("/"))
    build: str = field(default_factory=lambda: os.environ.get("CF_MAPS_BUILD", "").strip())

    @property
    def problem(self) -> str | None:
        for name, v in (("CF_MAPS_PMTILES", self.pmtiles), ("CF_MAPS_ASSETS", self.assets)):
            if v and (not v.startswith("/") or v.startswith("//")):
                return f"{name} muss ein Pfad auf dem eigenen Server sein (/…), keine URL: {v}"
        return None

    @property
    def enabled(self) -> bool:
        return bool(self.pmtiles) and self.problem is None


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
    # Ab so vielen verschiedenen Meldungen ist ein Inhalt bis zur Entscheidung für alle zugeklappt (F-CHAT-08 AK8);
    # 0 schaltet das ab
    report_review_threshold: int = field(default_factory=lambda: int(_env("CF_REPORT_REVIEW_THRESHOLD", "3")))
    # Anfragen je angemeldeter Person und Minute, davon 1/5 Suchen und 1/10 Nachrichten (app_limits.py); 0 = aus
    app_rate_limit: int = field(default_factory=lambda: int(_env("CF_APP_RATE_LIMIT", "600")))
    # Integrationen von außen (SPEC-plattform § 4.4): Anfragen je Token und Minute
    integration_rate_limit: int = field(default_factory=lambda: int(_env("CF_INTEGRATION_RATE_LIMIT", "120")))

    club: Club = field(default_factory=Club)
    s3: S3 = field(default_factory=S3)
    maps: Maps = field(default_factory=Maps)
    embeddings: Embeddings = field(default_factory=Embeddings)
    native_redirect_override: str = field(default_factory=lambda: _env("CF_NATIVE_REDIRECT_URI", ""))
    # Compose-Profile der Instanz (compose.yaml reicht COMPOSE_PROFILES durch). None außerhalb von Compose: dann
    # entscheiden die Dateien im Volume zitadel-bootstrap
    compose_profiles: str | None = field(default_factory=lambda: os.environ.get("CF_COMPOSE_PROFILES"))

    @property
    def zitadel_enabled(self) -> bool:
        """Zitadel ist optional (Profil `zitadel`, SPEC-anmeldung § 7)."""
        if self.compose_profiles is None:
            return True
        return "zitadel" in {p.strip() for p in self.compose_profiles.split(",")}

    @property
    def host(self) -> str:
        """Hostname der öffentlichen Adresse ohne Port."""
        return self.public_url.split("://", 1)[1].split("/", 1)[0].split(":", 1)[0]

    @property
    def native_redirect_uri(self) -> str:
        """Rückleitung der nativen App; je Instanz eindeutig, damit die App den Verein zum Login erkennt."""
        return self.native_redirect_override or f"org.clubforge.app:/oauth/{self.host}"

    # Web Push (VAPID): Kontakt im Claim `sub` (mailto: oder https://), Standard ist https://<host> (ohne Port: py_vapid
    # lehnt URLs mit Port ab)
    vapid_subject: str = field(default_factory=lambda: _env("CF_VAPID_SUBJECT", ""))
    # Push-Gateway (SPEC-plattform § 7.1, SPEC-desktop § 2.3): Dort holt die Desktop-App Web Push ab. Das Manifest
    # meldet es, `push.endpoint_allowed` erlaubt Endpunkte auf seinem Host. Leer = aus (keine Desktop-Mitteilungen).
    push_gateway: str = field(default_factory=lambda: _env("CF_PUSH_GATEWAY", "").rstrip("/"))
    # Herkunft der Desktop-App (Tauri: macOS `tauri://localhost`, Windows `http://tauri.localhost`) für CORS ohne
    # Cookies; die Web-App läuft über denselben Ursprung und braucht keins
    desktop_origins: tuple[str, ...] = field(
        default_factory=lambda: _csv(_env("CF_DESKTOP_ORIGINS", "tauri://localhost,http://tauri.localhost")))
    # Mail (SMTP); ohne Host wird keine Mail versendet (Aufträge werden verworfen, Grund `mail_off`)
    smtp_host: str = field(default_factory=lambda: _env("CF_SMTP_HOST", ""))
    smtp_port: int = field(default_factory=lambda: int(_env("CF_SMTP_PORT", "1025")))
    smtp_user: str = field(default_factory=lambda: _env("CF_SMTP_USER", ""))
    smtp_password: str = field(default_factory=lambda: _env("CF_SMTP_PASSWORD", ""))
    smtp_security: str = field(default_factory=lambda: _env("CF_SMTP_SECURITY", "none"))  # none | starttls | ssl
    # Absender: ohne Angabe „<Vereinsname> <noreply@<Host der öffentlichen Adresse>>“
    mail_from: str = field(default_factory=lambda: _env("CF_MAIL_FROM", "") or _default_mail_from())
    club_name: str = field(default_factory=lambda: _env("CF_CLUB_NAME", "") or _env("CLUB_NAME", "") or "Clubforge")
    # Datenschutz (SPEC.md § 10, Manifest `legal`): eigene Seiten des Vereins; leer = die Seiten dieses Servers
    # (/privacy mit Standardtext, /delete-account). Kontakt und Anschrift füllen die Platzhalter im Standardtext.
    # Nur Startwerte: Was die Verwaltung unter `legal` speichert, geht je Feld vor (club_config.legal).
    legal_privacy_url: str = field(default_factory=lambda: _env("CF_LEGAL_PRIVACY_URL", ""))
    legal_imprint_url: str = field(default_factory=lambda: _env("CF_LEGAL_IMPRINT_URL", ""))
    legal_account_deletion_url: str = field(default_factory=lambda: _env("CF_LEGAL_ACCOUNT_DELETION_URL", ""))
    privacy_contact: str = field(default_factory=lambda: _env("CF_PRIVACY_CONTACT", ""))
    club_address: str = field(default_factory=lambda: _env("CF_CLUB_ADDRESS", ""))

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


def webhook_extra_hosts() -> frozenset[str]:
    """Zusätzlich erlaubte Webhook-Ziele (`host:port`, auch per http) aus `CF_WEBHOOK_EXTRA_HOSTS`. Nur für Tests mit
    einem eigenen Empfänger, nie in Produktion setzen: es hebelt den Schutz vor internen Zielen aus."""
    return frozenset(h.strip().lower() for h in os.environ.get("CF_WEBHOOK_EXTRA_HOSTS", "").split(",") if h.strip())


def plugin_internal_hosts() -> frozenset[str]:
    """Dienste von Plugins, die als Container neben clubforge laufen (`host:port`), aus `CF_PLUGIN_INTERNAL_HOSTS` (IDs
    mit Komma). Schreibt nur deploy/plugin.sh; in der Verwaltung lässt sich das nicht ändern."""
    ids = (x.strip() for x in os.environ.get("CF_PLUGIN_INTERNAL_HOSTS", "").split(","))
    return frozenset(f"plugin-{x}:8080" for x in ids if x)


def link_preview_extra_hosts() -> frozenset[str]:
    """Wie `webhook_extra_hosts` für die Linkvorschau: `host:port`, auch per http. Nur für Tests, nie in Produktion."""
    return frozenset(h.strip().lower() for h in os.environ.get("CF_LINK_PREVIEW_EXTRA_HOSTS", "").split(",")
                     if h.strip())


def oauth_extra_hosts() -> frozenset[str]:
    """Wie `webhook_extra_hosts` für die Selbstauskunft von Assistenten (personal/oauth.py). Nur für Tests."""
    return frozenset(h.strip().lower() for h in os.environ.get("CF_OAUTH_EXTRA_HOSTS", "").split(",") if h.strip())


def oidc_extra_hosts() -> frozenset[str]:
    """Wie `webhook_extra_hosts` für Apps, die clubforge als Anmeldedienst nutzen (oidc/): Adressen der App und Ziel der
    Abmeldung, auch per http. Nur für Tests."""
    return frozenset(h.strip().lower() for h in os.environ.get("CF_OIDC_EXTRA_HOSTS", "").split(",") if h.strip())
