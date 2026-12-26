"""Linkvorschau im Chat: Titel, Beschreibung und Bild zum ersten https-Link einer Nachricht (`message.link_preview`).

- **Consumer** `link_previews` (MessagePosted, MessageEdited) legt nur einen Auftrag in `link_preview_job` an. Geholt
  wird in eigenen Fäden des Workers (`loop`), nie beim Senden und nie vom Gerät aus: Die fremde Seite sieht den Server
  des Vereins, nicht die Mitglieder. Modul `link_previews`, standardmäßig an.
- **Kein Ergebnis, keine Karte:** Fehler, Anmeldeseiten, Seiten ohne Titel und überschrittene Grenzen enden still.
- **Schutz:** netguard.py (nur https auf 443, nur öffentliche Adressen), jede Weiterleitung erneut geprüft, eine Frist
  über alles, Größengrenzen, keine Cookies. Adressen, die nach Einmal- oder Zugangslink aussehen, werden nie
  abgerufen: Schon der Abruf könnte sie verbrauchen (`risky`).
- **Anzeige:** Die Karte nennt die Domain des Links aus der Nachricht, nicht die nach Weiterleitungen. Sonst könnte
  eine Seite dem Server ein anderes Ziel zeigen als den Mitgliedern.
- **Bild:** neu kodiert als WebP im eigenen Speicher (`file.purpose = 'link_preview'`); ohne S3 nur Text. Trigger
  (0048) leeren die Karte und merken das Bild zum Löschen vor, sobald die Nachricht gelöscht, entfernt oder abgelaufen
  ist.
- **Gemeldet** (0061): Ab der ersten Meldung der Nachricht trägt die Karte `held`; nur die Autor:in sieht sie weiter.
- **Wortfilter:** Steht auf der Seite ein gesperrtes Wort, gibt es keine Karte.
- **Entfernt** die Autor:in die Karte (`message.remove_preview`), bleibt `{"url", "off": true}` stehen, damit sie beim
  Bearbeiten der Nachricht nicht wiederkommt.
"""

import json
import logging
import re
import threading
import time
import zlib
from collections import deque
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from urllib.parse import parse_qsl, urldefrag, urljoin, urlsplit
from uuid import UUID

import httpcore
import httpx
from sqlalchemy import Connection, text

from . import club_config, files, netguard, wordfilter
from .config import link_preview_extra_hosts, settings
from .db import engine
from .errors import Problem
from .ids import uuid7
from .markdown import bare_urls

log = logging.getLogger("clubforge.link_preview")

THREADS = 2  # eine langsame Seite hält die anderen Vorschauen nicht auf
TOTAL_S = 5.0  # je Link über alles: Weiterleitungen, Seite und Bild
MAX_REDIRECTS = 3
MAX_HTML = 512 * 1024  # so viel vom Anfang der Seite wird gelesen, die Angaben stehen im Kopf
MAX_IMAGE = 5 * 1024 * 1024
MIN_IMAGE_PX = 64  # kleiner sind Zählpixel und Symbole
MAX_TITLE, MAX_DESCRIPTION, MAX_SITE = 200, 300, 80
MEMBER_LIMIT, SITE_LIMIT = (20, 10 * 60), (10, 60)  # Abrufe je Person bzw. je Zielseite, Sekunden
JOB_STALE, JOB_MAX_AGE, JOB_ATTEMPTS = "2 minutes", "1 hour", 3
USER_AGENT = "Mozilla/5.0 (compatible; clubforge-link-preview/1)"
_dns = ThreadPoolExecutor(max_workers=4, thread_name_prefix="preview-dns")  # getrennt von den Webhooks


class NoPreview(Exception):
    """Für diesen Link gibt es keine Karte; der Grund steht nur im Debug-Log."""


# ---------------------------------------------------------------- Auswahl des Links

RISKY_PARAMS = {"auth", "code", "confirm", "confirmation", "invitation", "invite", "jwt", "key", "magic", "nonce",
                "otp", "pass", "passwd", "pin", "pwd", "reset", "sas", "session", "sessionid", "sid", "sig", "ticket",
                "verify"}
RISKY_PARAM_PARTS = ("token", "secret", "password", "passwort", "signature", "apikey", "api_key", "api-key",
                     "credential", "onetime")
RISKY_PATH = {"abmelden", "activate", "aktivieren", "bestaetigen", "confirm", "invitation", "invite", "logout", "magic",
              "magic-link", "magiclink", "optout", "opt-out", "password-reset", "reset", "reset-password", "signout",
              "unsubscribe", "verify"}
LOGIN_HOSTS = ("accounts.", "auth.", "consent.", "idp.", "login.", "signin.", "sso.")
LOGIN_PATH = {"anmelden", "anmeldung", "auth", "authorize", "log-in", "login", "login.php", "oauth", "oauth2", "saml",
              "servicelogin", "sign-in", "sign_in", "signin", "sso", "wp-login.php"}


def _segments(path: str) -> set[str]:
    return {p for p in path.lower().split("/") if p}


def first_link(body: str) -> str | None:
    """Der erste https-Link, geschrieben wie in der Nachricht (die App vergleicht damit)."""
    extra = link_preview_extra_hosts()
    for url in bare_urls(body):
        if url.lower().startswith("https://") or (extra and urlsplit(url).netloc.lower() in extra):
            return url
    return None


def risky(url: str) -> bool:
    """Sieht nach Einmal- oder Zugangslink aus (Einladung, Bestätigung, Abmeldung, signierte Adresse)."""
    u = urlsplit(url)
    if _segments(u.path) & RISKY_PATH:
        return True
    names = [k.lower() for k, _ in parse_qsl(u.query, keep_blank_values=True)]
    return any(n in RISKY_PARAMS or any(p in n for p in RISKY_PARAM_PARTS) for n in names)


def _check(url: str) -> None:
    extra = link_preview_extra_hosts()
    if reason := netguard.url_problem(url, extra):
        raise NoPreview(reason)
    try:
        u = httpx.URL(url)  # so liest httpx die Adresse: Port und Host dürfen nicht von der Prüfung abweichen
    except httpx.InvalidURL:
        raise NoPreview("ungültige Adresse") from None
    if u.userinfo or (u.port not in (None, 443) and f"{u.host}:{u.port}" not in extra):
        raise NoPreview("ungültige Adresse")


def wanted(url: str) -> bool:
    """Darf der Server diese Adresse aus einer Nachricht überhaupt abrufen? Eigene Seiten zeigen nur die Anmeldung."""
    target = urldefrag(url)[0]
    try:
        _check(target)
        return not risky(target) and (urlsplit(target).hostname or "") != urlsplit(settings.public_url).hostname
    except (NoPreview, ValueError):
        return False


# ---------------------------------------------------------------- Abruf


def _client() -> httpx.Client:
    return netguard.client(USER_AGENT, httpx.Timeout(TOTAL_S), link_preview_extra_hosts(), pool=_dns)


def _body(r: httpx.Response, limit: int) -> tuple[bytes, bool]:
    """Höchstens `limit` Bytes, auch entpackt (manche Server packen trotz `identity`); dazu, ob noch mehr kam."""
    encoding = r.headers.get("content-encoding", "identity").strip().lower()
    if encoding not in ("", "identity", "gzip", "deflate"):
        raise NoPreview("unbekannte Kodierung")
    unpack = zlib.decompressobj(47 if encoding == "gzip" else 15) if encoding in ("gzip", "deflate") else None
    out = bytearray()
    for chunk in r.iter_raw(16 * 1024):
        out += unpack.decompress(chunk, limit + 1 - len(out)) if unpack else chunk
        if len(out) > limit:
            return bytes(out[:limit]), True
    return bytes(out), False


def _get(http: httpx.Client, url: str, limit: int, accept: str) -> tuple[str, str, bytes, bool]:
    """Ziel nach Weiterleitungen, Content-Type, Inhalt und ob er gekürzt ist."""
    for _ in range(MAX_REDIRECTS + 1):
        _check(url)
        http.cookies.clear()
        with http.stream("GET", url, headers={"Accept": accept, "Accept-Language": "de,en;q=0.8"}) as r:
            if r.status_code in (301, 302, 303, 307, 308) and "location" in r.headers:
                url = urldefrag(urljoin(url, r.headers["location"]))[0]
                continue
            if r.status_code != 200:
                raise NoPreview(f"Status {r.status_code}")
            data, cut = _body(r, limit)
            return url, r.headers.get("content-type", "").lower(), data, cut
    raise NoPreview("zu viele Weiterleitungen")


CHARSET = re.compile(rb"""<meta[^>]{0,200}?charset\s*=\s*["']?\s*([A-Za-z0-9_-]{1,40})""", re.I)
# Nur gängige Zeichensätze: Python kennt auch Codecs, die keine sind oder bei fremden Daten sehr langsam werden
CHARSETS = re.compile(r"^(utf-?8|utf-16(le|be)?|us-ascii|iso-8859-\d{1,2}|latin-?1|windows-125\d|koi8-[ru]|shift_jis|"
                      r"euc-(jp|kr)|gb2312|gbk|gb18030|big5)$")


def _decode(data: bytes, content_type: str) -> str:
    m = re.search(r"charset\s*=\s*[\"']?([\w-]+)", content_type)
    found = CHARSET.search(data[:4096])
    name = m.group(1) if m else found.group(1).decode() if found else "utf-8"
    name = name.lower()
    if name in ("iso-8859-1", "latin1", "latin-1", "us-ascii"):  # wie die Browser
        name = "cp1252"
    try:
        return data.decode(name if name == "cp1252" or CHARSETS.match(name) else "utf-8", errors="replace")
    except LookupError:
        return data.decode("utf-8", errors="replace")


class _Head(HTMLParser):
    """`<title>`, `<meta>` und ob es ein Passwortfeld gibt. Der erste Wert gewinnt."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.meta: dict[str, str] = {}
        self.title = ""
        self.password = False
        self._in_title = False
        self._svg = 0  # <title> in eingebetteten Symbolen ist nicht der Titel der Seite

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "meta":
            a = {k: v or "" for k, v in attrs}
            key = (a.get("property") or a.get("name") or "").strip().lower()
            if key and a.get("content", "").strip():
                self.meta.setdefault(key, a["content"])
        elif tag == "title":
            self._in_title = not self.title and not self._svg
        elif tag == "svg":
            self._svg += 1
        elif tag == "input":
            self.password = self.password or any(k == "type" and (v or "").lower() == "password" for k, v in attrs)

    def handle_endtag(self, tag: str) -> None:
        if tag == "title":
            self._in_title = False
        elif tag == "svg":
            self._svg = max(0, self._svg - 1)

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title += data


# Steuerzeichen und Zeichen, die die Schreibrichtung umdrehen (gefälschte Domains und Titel)
HIDDEN = re.compile(r"[\x00-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff\ufffd]+")


def clean(s: str, limit: int) -> str:
    """Eine Zeile Klartext, höchstens `limit` Zeichen."""
    s = " ".join(HIDDEN.sub(" ", s[:limit * 20]).split())
    return s if len(s) <= limit else s[:limit - 1].rstrip() + "…"


def _is_login(asked: str, got: str) -> bool:
    """Weitergeleitet auf eine Anmelde- oder Einwilligungsseite (z. B. nicht öffentliche Dokumente)."""
    if asked == got:
        return False
    a, g = urlsplit(asked), urlsplit(got)
    host = (g.hostname or "").lower()
    return (host != (a.hostname or "").lower() and host.startswith(LOGIN_HOSTS)) or bool(_segments(g.path) & LOGIN_PATH)


def parse(html: str) -> _Head:
    p = _Head()
    p.feed(html)
    p.close()  # auch ein <title>, das nie schließt (kaputte oder gekürzte Seite)
    return p


def _image(http: httpx.Client, url: str) -> tuple[bytes, int, int] | None:
    """Vorschaubild als kleines WebP mit Breite und Höhe; jedes Problem heißt nur: Karte ohne Bild."""
    try:
        _, _, data, cut = _get(http, url, MAX_IMAGE, "image/webp,image/jpeg,image/png,image/gif")
        if cut or not files._looks_like_image(data):  # noqa: SLF001
            return None
        with files._image_slots:  # noqa: SLF001
            im = files._open_image(data)  # noqa: SLF001
            if im is None or min(im.size) < MIN_IMAGE_PX:
                return None
            im.thumbnail((files.PREVIEW_PX, files.PREVIEW_PX))
            return files._webp(im, files.PREVIEW_PX), im.width, im.height  # noqa: SLF001
    except (NoPreview, Problem, *NET_ERRORS) as e:
        log.debug("Vorschaubild nicht geholt: %s", type(e).__name__)
        return None


NET_ERRORS = (httpx.HTTPError, httpx.InvalidURL, httpcore.NetworkError, httpcore.TimeoutException,
              httpcore.ProtocolError, netguard.Blocked, OSError, ValueError, zlib.error)


def fetch(link: str) -> tuple[dict, bytes | None]:
    """Karte zu einem Link und ihr Bild. Wirft `NoPreview`, wenn es keine gibt."""
    asked = urldefrag(link)[0]
    netguard.deadline.at = time.monotonic() + TOTAL_S
    try:
        with _client() as http:
            got, content_type, data, _ = _get(http, asked, MAX_HTML, "text/html,application/xhtml+xml")
            if "html" not in content_type:
                raise NoPreview("keine HTML-Seite")
            if _is_login(asked, got):
                raise NoPreview("Anmeldeseite")
            page = parse(_decode(data, content_type))
            m = page.meta
            title = clean(m.get("og:title") or m.get("twitter:title") or page.title, MAX_TITLE)
            if not title or (page.password and "og:title" not in m):
                raise NoPreview("kein Titel oder Anmeldeseite")
            card: dict = {"url": link, "title": title,
                          "domain": httpx.URL(asked).raw_host.decode("ascii").removeprefix("www.")}
            for key, value, limit in (
                    ("description", m.get("og:description") or m.get("twitter:description") or m.get("description"),
                     MAX_DESCRIPTION),
                    ("site", m.get("og:site_name"), MAX_SITE)):
                if value and (value := clean(value, limit)):
                    card[key] = value
            src = m.get("og:image:secure_url") or m.get("og:image") or m.get("og:image:url") or m.get("twitter:image")
            image = _image(http, urldefrag(urljoin(got, src.strip()))[0]) if src and files.enabled() else None
    except NET_ERRORS as e:
        raise NoPreview(type(e).__name__) from None
    finally:
        netguard.deadline.at = None
    if image:
        card["w"], card["h"] = image[1], image[2]
    return card, image[0] if image else None


# ---------------------------------------------------------------- Grenzen je Person und Zielseite


class Limiter:
    """Gleitendes Fenster je Schlüssel, im Speicher des Workers."""

    def __init__(self, limit: int, window: float) -> None:
        self.limit, self.window = limit, window
        self.seen: dict[str, deque[float]] = {}
        self.lock = threading.Lock()

    def take(self, key: str) -> bool:
        now = time.monotonic()
        with self.lock:
            for k in [k for k, q in self.seen.items() if q[-1] < now - self.window]:
                del self.seen[k]
            q = self.seen.setdefault(key, deque())
            while q and q[0] < now - self.window:
                q.popleft()
            if len(q) >= self.limit:
                return False
            q.append(now)
            return True


by_member, by_site = Limiter(*MEMBER_LIMIT), Limiter(*SITE_LIMIT)


# ---------------------------------------------------------------- Consumer und Worker


def module_on(conn: Connection) -> bool:
    return club_config.modules(club_config.load(conn)).get("link_previews", False)


_MESSAGE = """SELECT m.author_id, m.body, m.link_preview FROM message m
              WHERE m.id = :m AND m.deleted_at IS NULL AND m.moderation_state = 'none' AND m.system_type IS NULL
                AND m.author_id IS NOT NULL  -- Karten und ihre Bilder gehören einer Person, Plugins bekommen keine
                AND NOT EXISTS (SELECT 1 FROM poll p WHERE p.id = m.id)"""


def consume(conn: Connection, ev) -> None:
    if ev.type not in ("MessagePosted", "MessageEdited") or not module_on(conn):
        return
    mid = UUID(str(ev.payload["message_id"]))
    m = conn.execute(text(_MESSAGE), {"m": mid}).one_or_none()
    link = first_link(m.body) if m else None
    old = m.link_preview["url"] if m and m.link_preview else None
    if old == link:
        return
    if old:  # davor steht jetzt ein anderer Link
        conn.execute(text("UPDATE message SET link_preview = NULL, updated_at = now() WHERE id = :m"), {"m": mid})
    if link is None or not wanted(link):
        return
    # Neuer Auftrag auch, während der alte noch läuft: dessen Ergebnis verfällt dann (`_store`)
    conn.execute(text("""INSERT INTO link_preview_job (message_id) VALUES (:m)
                         ON CONFLICT (message_id) DO UPDATE SET created_at = now(), started_at = NULL, attempts = 0"""),
                 {"m": mid})


def _claim(conn: Connection, only: list[UUID] | None):
    conn.execute(text(f"""DELETE FROM link_preview_job WHERE created_at < now() - interval '{JOB_MAX_AGE}'
                             OR (attempts >= {JOB_ATTEMPTS} AND started_at < now() - interval '{JOB_STALE}')"""))
    return conn.execute(text(f"""
        UPDATE link_preview_job SET started_at = clock_timestamp(), attempts = attempts + 1
        WHERE message_id = (SELECT message_id FROM link_preview_job
                            WHERE (started_at IS NULL OR started_at < now() - interval '{JOB_STALE}')
                              AND (CAST(:only AS uuid[]) IS NULL OR message_id = ANY(:only))
                            ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING message_id, started_at"""), {"only": only}).one_or_none()


def _store(job, link: str, card: dict | None, image: bytes | None) -> bool:
    """Ergebnis eintragen, wenn die Nachricht noch dieselbe ist. Der Auftrag ist danach erledigt, auch ohne Karte."""
    file_id = uuid7() if card and image else None
    if file_id:
        try:
            files._store(file_id, {"preview": (image, "image/webp")})  # noqa: SLF001
        except Exception as e:  # noqa: BLE001 – Speicher gestört: Karte ohne Bild
            log.warning("Vorschaubild nicht gespeichert: %s", e)
            file_id = None
    stored = False
    try:
        with engine.begin() as conn:
            mine = conn.execute(text("DELETE FROM link_preview_job WHERE message_id = :m AND started_at = :s"),
                                {"m": job.message_id, "s": job.started_at}).rowcount
            m = conn.execute(text(_MESSAGE + " FOR UPDATE OF m"), {"m": job.message_id}).one_or_none()
            if card and mine and m and first_link(m.body) == link:
                if file_id:
                    card["image"] = str(file_id)
                    conn.execute(text("""INSERT INTO file (id, uploaded_by, kind, purpose, mime, size, name, width,
                                                           height, key_base, variants)
                                         VALUES (:id, :by, 'image', 'link_preview', 'image/webp', :s, 'vorschau.webp',
                                                 :w, :h, :kb, '["preview"]')"""),
                                 {"id": file_id, "by": m.author_id, "s": len(image), "w": card["w"], "h": card["h"],
                                  "kb": files.object_key(file_id, "").rstrip("/")})
                else:
                    card.pop("w", None)
                    card.pop("h", None)
                conn.execute(text("""UPDATE message SET link_preview = CAST(:p AS jsonb), updated_at = now()
                                     WHERE id = :m"""), {"p": json.dumps(card), "m": job.message_id})
                stored = True
    finally:
        if file_id and not stored:
            files._discard(file_id, ["preview"])  # noqa: SLF001
    return stored


def run_once(only: list[UUID] | None = None) -> bool:
    """Ein Auftrag; True, wenn es einen gab. Während des Abrufs ist keine Transaktion offen. `only` für Tests."""
    with engine.begin() as conn:
        if not conn.execute(text("SELECT 1 FROM link_preview_job LIMIT 1")).first() or not module_on(conn):
            return False
        job = _claim(conn, only)
        m = conn.execute(text(_MESSAGE), {"m": job.message_id}).one_or_none() if job else None
    if job is None:
        return False
    link = first_link(m.body) if m else None
    card = image = None
    if link and wanted(link):
        if not by_member.take(str(m.author_id)) or not by_site.take((urlsplit(link).hostname or "").lower()):
            log.info("Linkvorschau ausgelassen: zu viele Abrufe")
        else:
            try:
                card, image = fetch(link)
                with engine.begin() as conn:
                    wordfilter.check(conn, card["title"], card.get("description"), card.get("site"))
            except Problem:
                card = image = None  # gesperrtes Wort auf der fremden Seite: keine Karte, der Link bleibt
            except NoPreview as e:
                log.debug("Keine Linkvorschau: %s", e)  # ohne Adresse: sie ist Inhalt der Nachricht
            except Exception as e:  # noqa: BLE001 – eine fremde Seite soll keinen Auftrag wiederholen lassen
                log.warning("Linkvorschau fehlgeschlagen: %s", type(e).__name__)
    _store(job, link or "", card, image)
    return True


def loop(stop: Callable[[], bool], pause: float = 1) -> None:
    while not stop():
        try:
            if run_once():
                continue
        except Exception:
            log.exception("Fehler bei der Linkvorschau")
        time.sleep(pause)
