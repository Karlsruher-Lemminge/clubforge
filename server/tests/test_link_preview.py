"""Linkvorschau (link_preview.py): Auswahl des Links, Abruf mit Grenzen und Schutz vor internen Zielen, Speichern,
Rechte und Aufräumen. Die Testseiten liefert ein Server im Testprozess, nichts geht ins Internet. Das Modul bleibt im
Verein aus, damit der laufende Worker nicht dazwischenkommt; Consumer und Abruf laufen hier (`module_on` ersetzt)."""

# ruff: noqa: F811  (importierte Fixtures aus test_chats werden als Parameter genutzt)

import gzip
import io
import json
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from types import SimpleNamespace
from uuid import UUID

import httpx
import pytest
import yaml
from PIL import Image
from sqlalchemy import text

from clubforge import club_config, files, lifecycle, link_preview, netguard
from clubforge.config import settings
from clubforge.ids import stable, uuid7

from .conftest import PERSONAS, token_for
from .test_chats import (  # noqa: F401
    _cleanup,
    channel_of,
    cmd,
    code,
    new_dm,
    ok,
    one,
    rudel,
    send,
)

MIA, TOM, PIA, OLE, EVA = (PERSONAS[k] for k in ("mia", "tom", "pia", "ole", "eva"))
needs_s3 = pytest.mark.skipif(not settings.s3.enabled, reason="ohne S3 keine Bilder")


def png(w: int = 1200, h: int = 630) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (w, h), "#3a9a5b").save(out, "PNG")
    return out.getvalue()


def page(head: str, body: str = "") -> bytes:
    return f"<!doctype html><html><head><meta charset='utf-8'>{head}</head><body>{body}</body></html>".encode()


@pytest.fixture(scope="module")
def site():
    """Fremde Seite: `routes[pfad] = (Status, Header, Inhalt)` oder eine Funktion, die selbst antwortet."""
    s = SimpleNamespace(routes={}, hits=[], headers=[])

    class H(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802
            s.hits.append(self.path)
            s.headers.append({k.lower(): v for k, v in self.headers.items()})
            r = s.routes.get(self.path.split("?")[0], (404, {}, b""))
            if callable(r):
                return r(self)
            status, headers, body = r
            self.send_response(status)
            basic = {"content-type": "text/html; charset=utf-8", "content-length": str(len(body))}
            for k, v in {**basic, **headers}.items():
                self.send_header(k, v)
            self.end_headers()
            try:
                self.wfile.write(body)
            except OSError:
                pass

        def log_message(self, *a):
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    s.host = f"127.0.0.1:{srv.server_port}"
    s.url = f"http://{s.host}"
    yield s
    srv.shutdown()


@pytest.fixture(autouse=True)
def _site_allowed(site, monkeypatch):
    monkeypatch.setenv("CF_LINK_PREVIEW_EXTRA_HOSTS", site.host)
    monkeypatch.setattr(link_preview, "module_on", lambda conn: True)
    monkeypatch.setattr(link_preview, "by_member", link_preview.Limiter(1000, 60))
    monkeypatch.setattr(link_preview, "by_site", link_preview.Limiter(1000, 60))
    site.routes.clear()
    site.hits.clear()
    site.headers.clear()


@pytest.fixture(scope="module", autouse=True)
def _module_off(owner):
    with owner.begin() as c:
        before = c.execute(text("SELECT value FROM club_setting WHERE key = 'modules'")).scalar()
        c.execute(text("DELETE FROM club_setting WHERE key = 'modules'"))
        put = text("INSERT INTO club_setting (id, key, value) VALUES (:id, 'modules', CAST(:v AS jsonb))")
        c.execute(put, {"id": stable("club_setting", "modules"),
                        "v": json.dumps({**(before or {}), "link_previews": False})})
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM club_setting WHERE key = 'modules'"))
        if before is not None:
            c.execute(put, {"id": stable("club_setting", "modules"), "v": json.dumps(before)})


def event(owner, mid: UUID, kind: str = "MessagePosted") -> None:
    with owner.begin() as c:
        link_preview.consume(c, SimpleNamespace(type=kind, payload={"message_id": str(mid)}))


def preview_of(owner, mid: UUID) -> dict | None:
    return one(owner, "SELECT link_preview FROM message WHERE id = :m", m=mid).link_preview


def posted(client, owner, who: UUID, conv: UUID, body: str) -> UUID:
    """Nachricht senden und die Vorschau holen, wie es der Worker täte."""
    mid, r = send(client, who, conv, body)
    ok(r)
    event(owner, mid)
    link_preview.run_once(only=[mid])
    return mid


def refused(link: str) -> str:
    with pytest.raises(link_preview.NoPreview) as e:
        link_preview.fetch(link)
    return str(e.value)


# ---------------------------------------------------------------- Auswahl


def test_first_https_link_wins(monkeypatch):
    monkeypatch.delenv("CF_LINK_PREVIEW_EXTRA_HOSTS")
    assert link_preview.first_link("http://a.example.org dann https://b.example.org/x, https://c.example.org") == \
        "https://b.example.org/x"
    assert link_preview.first_link("kein Link, nur www.example.org") is None


@pytest.mark.parametrize("url", [
    "https://example.org/?token=abc", "https://example.org/?access_token=x", "https://example.org/a?X-Amz-Signature=1",
    "https://example.org/?code=123", "https://example.org/a?resetPasswordToken=1", "https://example.org/a?KEY=1",
    "https://example.org/unsubscribe/42", "https://example.org/invite/abc", "https://example.org/verify/abc",
])
def test_one_time_links_are_never_fetched(url):
    assert link_preview.risky(url) and not link_preview.wanted(url)


def test_wanted(monkeypatch):
    monkeypatch.delenv("CF_LINK_PREVIEW_EXTRA_HOSTS")
    assert link_preview.wanted("https://docs.example.org/document/d/1aB_c-D/edit?tab=t.0#heading=1")
    for url in ("http://example.org", "https://example.org:8443/", "https://127.0.0.1/", "https://10.0.0.1/",
                "https://[::1]/", "https://intern/", "https://server.internal/", "https://user:pw@example.org/",
                "https://169.254.169.254/latest/meta-data", "https://[abc", "https://example.org/" + "a" * 1000):
        assert not link_preview.wanted(url), url
    monkeypatch.setattr(link_preview, "settings", SimpleNamespace(public_url="https://app.example.org:8443"))
    assert not link_preview.wanted("https://app.example.org/chats/1")


# ---------------------------------------------------------------- Abruf


def test_card_from_open_graph(site):
    site.routes["/lauf"] = (200, {"set-cookie": "a=1"}, page(
        "<title>Falsch</title><meta property='og:title' content='Herbst&shy;lauf &amp; Fest\n 2026 &lt;b&gt;'>"
        "<meta name=description content='Kurz'><meta property=og:description content='Am Sonntag um 9'>"
        "<meta property=og:site_name content='Laufseite'>"))
    link = site.url + "/lauf#anfahrt"
    card, image = link_preview.fetch(link)
    assert card == {"url": link, "domain": "127.0.0.1", "title": "Herbst\xadlauf & Fest 2026 <b>",
                    "description": "Am Sonntag um 9", "site": "Laufseite"} and image is None
    assert site.hits == ["/lauf"]  # ohne Anker
    assert "cookie" not in site.headers[0] and "referer" not in site.headers[0]
    assert "clubforge" in site.headers[0]["user-agent"] and "authorization" not in site.headers[0]


def test_title_fallback_charset_and_hidden_characters(site):
    site.routes["/a"] = (200, {"content-type": "text/html"},
                         "<html><head><meta charset='iso-8859-1'><title>Übung\u00a0für alle</title>".encode("latin-1"))
    assert link_preview.fetch(site.url + "/a")[0]["title"] == "Übung für alle"
    site.routes["/b"] = (200, {}, page("<svg><title>Symbol</title></svg><title>\u202egro.elpmaxe\u202c Seite</title>"))
    assert link_preview.fetch(site.url + "/b")[0]["title"] == "gro.elpmaxe Seite"
    site.routes["/c"] = (200, {"content-type": "text/html; charset=punycode"}, page(f"<title>{'x' * 900}</title>"))
    title = link_preview.fetch(site.url + "/c")[0]["title"]
    assert len(title) == link_preview.MAX_TITLE and title.endswith("…")
    site.routes["/kaputt"] = (200, {}, b"<html><head><title>Offen <meta property=og:title content='Geht doch'><p <<<")
    assert link_preview.fetch(site.url + "/kaputt")[0]["title"]


def test_no_card_without_a_usable_page(site):
    site.routes["/leer"] = (200, {}, page("<title> </title>"))
    site.routes["/fehler"] = (500, {}, page("<title>Fehler</title>"))
    site.routes["/pdf"] = (200, {"content-type": "application/pdf"}, b"%PDF-1.7")
    site.routes["/geschuetzt"] = (302, {"location": "/login?next=x"}, b"")
    site.routes["/login"] = (200, {}, page("<title>Anmelden</title>"))
    site.routes["/passwort"] = (200, {}, page("<title>Intern</title>", "<input type=password>"))
    site.routes["/br"] = (200, {"content-encoding": "br"}, b"xx")
    for path in ("/leer", "/fehler", "/pdf", "/geschuetzt", "/passwort", "/br", "/fehlt"):
        assert refused(site.url + path), path


def test_redirects_are_limited_and_checked(site, monkeypatch):
    site.routes["/ziel"] = (200, {}, page("<title>Ziel</title>"))
    for i in range(1, 5):
        site.routes[f"/{i}"] = (302, {"location": f"/{i - 1}" if i > 1 else "/ziel"}, b"")
    card, _ = link_preview.fetch(site.url + "/3")
    assert card["title"] == "Ziel" and card["url"].endswith("/3")
    assert "Weiterleitungen" in refused(site.url + "/4")
    # nach innen: wird nicht einmal verbunden
    connected = []
    monkeypatch.setattr(netguard.httpcore.SyncBackend, "connect_tcp",
                        lambda self, host, port, *a, _orig=netguard.httpcore.SyncBackend.connect_tcp, **k:
                        connected.append((host, port)) or _orig(self, host, port, *a, **k))
    for target in ("http://127.0.0.1:1/", "https://127.0.0.1/", "https://postgres:5432/", "file:///etc/passwd",
                   "https://169.254.169.254/latest/meta-data", "http://example.org/"):
        site.routes["/innen"] = (302, {"location": target}, b"")
        assert refused(site.url + "/innen"), target
    assert {f"{h}:{p}" for h, p in connected} == {site.host}


def test_names_that_resolve_to_internal_addresses(monkeypatch):
    monkeypatch.setattr(netguard.socket, "getaddrinfo", lambda *a, **k: [(None, None, None, "", ("10.0.0.5", 443))])
    assert refused("https://harmlos.example.org/") == "Blocked"


def test_large_packed_and_slow_pages(site, monkeypatch):
    site.routes["/gross"] = (200, {}, page("<title>Groß</title>", "x" * (3 * link_preview.MAX_HTML)))
    assert link_preview.fetch(site.url + "/gross")[0]["title"] == "Groß"
    site.routes["/spaet"] = (200, {}, page("<!--" + "x" * link_preview.MAX_HTML + "--><title>Zu spät</title>"))
    assert refused(site.url + "/spaet")
    bomb = gzip.compress(page("<title>Gepackt</title>") + b" " * 50_000_000)
    site.routes["/bombe"] = (200, {"content-encoding": "gzip"}, bomb)
    t = time.monotonic()
    assert link_preview.fetch(site.url + "/bombe")[0]["title"] == "Gepackt"
    assert time.monotonic() - t < 2

    def drip(h):  # jede einzelne Lese-Frist hält sie ein
        h.send_response(200)
        h.send_header("content-type", "text/html")
        h.end_headers()
        try:
            for _ in range(100):
                h.wfile.write(b" ")
                time.sleep(0.1)
        except OSError:
            pass

    site.routes["/langsam"] = drip
    monkeypatch.setattr(link_preview, "TOTAL_S", 0.6)
    t = time.monotonic()
    assert refused(site.url + "/langsam")
    assert time.monotonic() - t < 2
    assert netguard.deadline.at is None


@needs_s3
def test_image_is_reencoded_or_left_out(site):
    def card(src: str):
        site.routes["/seite"] = (200, {}, page(f"<title>Bild</title><meta property=og:image content='{src}'>"))
        return link_preview.fetch(site.url + "/seite")

    site.routes["/gut.png"] = (200, {"content-type": "image/png"}, png())
    c, image = card("/gut.png")
    im = Image.open(io.BytesIO(image))
    assert im.format == "WEBP" and (im.width, im.height) == (c["w"], c["h"]) and max(im.size) == files.PREVIEW_PX
    site.routes["/pixel.png"] = (200, {}, png(1, 1))
    site.routes["/text.png"] = (200, {"content-type": "image/png"}, b"<svg onload=alert(1)>")
    site.routes["/kaputt.png"] = (200, {}, png()[:200])
    site.routes["/riesig.png"] = (200, {}, png() + b"\0" * link_preview.MAX_IMAGE)
    site.routes["/umweg.png"] = (302, {"location": "https://10.0.0.1/x.png"}, b"")
    for src in ("/pixel.png", "/text.png", "/kaputt.png", "/riesig.png", "/umweg.png", "/fehlt.png", "https://10.0.0.1/",
                "data:image/png;base64,AAAA", "javascript:alert(1)"):
        c, image = card(src)
        assert c["title"] == "Bild" and image is None and "w" not in c, src


def test_limiter():
    lim = link_preview.Limiter(2, 0.2)
    assert lim.take("a") and lim.take("a") and not lim.take("a") and lim.take("b")
    time.sleep(0.25)
    assert lim.take("a") and set(lim.seen) == {"a"}


# ---------------------------------------------------------------- Nachricht


def test_card_on_message_edit_and_remove(client, owner, site, rudel):
    conv = channel_of(owner, rudel)
    site.routes["/a"] = (200, {}, page("<title>Seite A</title>"))
    site.routes["/b"] = (200, {}, page("<title>Seite B</title>"))
    a, b = site.url + "/a", site.url + "/b"
    mid = posted(client, owner, TOM, conv, f"Seht mal: {a}.")
    assert preview_of(owner, mid) == {"url": a, "domain": "127.0.0.1", "title": "Seite A"}
    assert one(owner, "SELECT edited_at FROM message WHERE id = :m", m=mid).edited_at is None
    # auch im REST-Verlauf
    r = client.get(f"/api/v1/conversations/{conv}/messages", headers={"Authorization": f"Bearer {token_for(TOM)}"})
    assert next(m for m in r.json()["messages"] if m["id"] == str(mid))["link_preview"]["title"] == "Seite A"

    def edit(body: str) -> None:
        ok(cmd(client, TOM, "message.edit", {"id": str(mid), "body": body}))

    def fetch_again() -> bool:
        event(owner, mid, "MessageEdited")
        return link_preview.run_once(only=[mid])

    edit(f"Seht mal hier: {a}")  # derselbe Link: Karte bleibt, kein neuer Abruf
    assert preview_of(owner, mid)["title"] == "Seite A" and not fetch_again()
    edit(f"Besser: {b} statt {a}")  # anderer Link davor
    assert fetch_again() and preview_of(owner, mid)["title"] == "Seite B"
    edit(f"Doch: {a}")
    assert preview_of(owner, mid) is None  # sofort, nicht erst mit dem Worker
    assert fetch_again() and preview_of(owner, mid)["title"] == "Seite A"

    # Entfernen: nur die Autor:in, kommt beim Bearbeiten nicht wieder
    other = cmd(client, MIA, "message.remove_preview", {"id": str(mid)})
    assert other.status_code in (403, 404)
    ok(cmd(client, TOM, "message.remove_preview", {"id": str(mid)}))
    assert preview_of(owner, mid) == {"url": a, "off": True}
    assert ok(cmd(client, TOM, "message.remove_preview", {"id": str(mid)}))["duplicate"]
    edit(f"Tippfehler: {a}")
    assert not fetch_again() and preview_of(owner, mid) == {"url": a, "off": True}


def test_nothing_happens_when_off_or_unsuitable(client, owner, site, rudel, monkeypatch):
    conv = channel_of(owner, rudel)
    site.routes["/a"] = (200, {}, page("<title>Seite A</title>"))
    assert preview_of(owner, posted(client, owner, TOM, conv, "ohne Link")) is None
    assert preview_of(owner, posted(client, owner, TOM, conv, f"{site.url}/a?token=1")) is None
    assert preview_of(owner, posted(client, owner, TOM, conv, f"{site.url}/fehlt")) is None
    monkeypatch.setattr(link_preview, "module_on", lambda conn: False)
    mid = posted(client, owner, TOM, conv, f"{site.url}/a")
    assert preview_of(owner, mid) is None and site.hits == ["/fehlt"]
    assert one(owner, "SELECT count(*) AS n FROM link_preview_job WHERE message_id = :m", m=mid).n == 0
    # im Verein standardmäßig an (Issue #18)
    assert "link_previews" not in club_config.DEFAULT_OFF


def test_late_result_does_not_stick(client, owner, site, rudel):
    """Während des Abrufs bearbeitet oder gelöscht: Das Ergebnis passt nicht mehr und verfällt."""
    conv = channel_of(owner, rudel)
    mid, _ = send(client, TOM, conv, f"{site.url}/a")
    event(owner, mid)

    def slow(h):
        ok(cmd(client, TOM, "message.edit", {"id": str(mid), "body": f"{site.url}/b"}))
        event(owner, mid, "MessageEdited")
        body = page("<title>Seite A</title>")
        h.send_response(200)
        h.send_header("content-type", "text/html")
        h.send_header("content-length", str(len(body)))
        h.end_headers()
        h.wfile.write(body)

    site.routes["/a"] = slow
    site.routes["/b"] = (200, {}, page("<title>Seite B</title>"))
    assert link_preview.run_once(only=[mid]) and preview_of(owner, mid) is None
    assert link_preview.run_once(only=[mid]) and preview_of(owner, mid)["title"] == "Seite B"
    assert not link_preview.run_once(only=[mid])


def test_stuck_jobs_end(client, owner, site, rudel):
    mid, _ = send(client, TOM, channel_of(owner, rudel), f"{site.url}/a")
    event(owner, mid)
    with owner.begin() as c:
        c.execute(text("""UPDATE link_preview_job SET attempts = 3, started_at = now() - interval '5 minutes'
                          WHERE message_id = :m"""), {"m": mid})
    assert not link_preview.run_once(only=[mid]) and site.hits == []
    assert one(owner, "SELECT count(*) AS n FROM link_preview_job WHERE message_id = :m", m=mid).n == 0


@needs_s3
def test_image_rights_and_cleanup(client, owner, site):
    """Bild nur für Beteiligte; mit Karte, Nachricht oder Ablauf verschwindet es aus Datenbank und Speicher."""
    conv, _ = new_dm(client, MIA, [PIA])
    site.routes["/bild.png"] = (200, {}, png())
    site.routes["/a"] = (200, {}, page("<title>A</title><meta property=og:image content=/bild.png>"))

    def url_for(who: UUID, mid: UUID):
        return client.get(f"/api/v1/messages/{mid}/link-preview/url",
                          headers={"Authorization": f"Bearer {token_for(who)}"})

    def make() -> tuple[UUID, UUID]:
        mid = posted(client, owner, MIA, conv, f"{site.url}/a")
        return mid, UUID(preview_of(owner, mid)["image"])

    def due(fid: UUID) -> bool:
        return one(owner, "SELECT purge_after <= now() AS due FROM file WHERE id = :f", f=fid).due is True

    mid, fid = make()
    r = url_for(PIA, mid)
    assert r.status_code == 200, r.text
    raw = client.get("/api/" + r.json()["url"].split("/api/", 1)[1])
    assert raw.status_code == 200 and raw.headers["content-type"] == "image/webp"
    assert url_for(OLE, mid).status_code == 404 and url_for(EVA, mid).status_code == 404
    # nicht als eigener Anhang verwendbar, zählt nicht zum Kontingent, kein „verwaister Upload“
    assert code(cmd(client, MIA, "attachment.add", {"id": str(uuid7()), "file_id": str(fid), "owner_type": "message",
                                                    "owner_id": str(mid)})) == "not_found"
    with owner.begin() as c:
        c.execute(text("UPDATE file SET created_at = now() - interval '30 days' WHERE id = :f"), {"f": fid})
    assert files.purge_files(only=[fid]) == 0

    ok(cmd(client, MIA, "message.remove_preview", {"id": str(mid)}))
    assert due(fid) and url_for(PIA, mid).status_code == 404
    assert files.purge_files(only=[fid]) == 1
    assert not files.Client().exists(files.object_key(fid, "preview"))

    mid, fid = make()
    ok(cmd(client, MIA, "message.delete", {"id": str(mid)}))
    assert preview_of(owner, mid) is None and due(fid)
    mid, fid = make()  # von der Moderation entfernt
    with owner.begin() as c:
        c.execute(text("UPDATE message SET moderation_state = 'removed' WHERE id = :m"), {"m": mid})
    assert preview_of(owner, mid) is None and due(fid)
    mid, fid = make()  # abgelaufen (selbstlöschend)
    with owner.begin() as c:
        c.execute(text("DELETE FROM message WHERE id = :m"), {"m": mid})
    assert due(fid)
    mid, fid = make()  # Link durch Bearbeiten entfernt
    ok(cmd(client, MIA, "message.edit", {"id": str(mid), "body": "ohne"}))
    assert preview_of(owner, mid) is None and due(fid)


@needs_s3
def test_reported_message_hides_card_and_image(client, owner, site, rudel):
    """Ab der ersten Meldung der Nachricht (wie bei ihren Bildern, Migration 0061): Die Karte trägt `held`, das Bild
    gibt es nur noch für die Autor:in, auch ein schon ausgestellter Link endet. Die Autor:in erfährt nichts davon. Nach
    „kein Verstoß“ ist alles wieder da, nach dem Entfernen ist es weg."""
    conv = channel_of(owner, rudel)
    site.routes["/bild.png"] = (200, {}, png())
    for path in ("/a", "/b"):
        site.routes[path] = (200, {}, page(f"<title>{path}</title><meta property=og:image content=/bild.png>"))

    def url_for(who: UUID, mid: UUID):
        return client.get(f"/api/v1/messages/{mid}/link-preview/url",
                          headers={"Authorization": f"Bearer {token_for(who)}"})

    def raw(url: str) -> int | None:
        return client.get("/api/" + url.split("/api/", 1)[1]).status_code if "/raw?" in url else None

    def report(mid: UUID) -> str:
        return ok(cmd(client, MIA, "report.create", {"target_type": "message", "target_id": str(mid),
                                                     "reason": "spam"}))["id"]

    mid = posted(client, owner, OLE, conv, f"{site.url}/a")
    before, own = url_for(TOM, mid).json()["url"], url_for(OLE, mid).json()["url"]
    assert raw(before) in (200, None) and raw(own) in (200, None)
    try:
        rid = report(mid)
        assert preview_of(owner, mid)["held"] is True
        for who in (MIA, TOM):
            assert url_for(who, mid).status_code == 404
        assert raw(before) in (404, None)
        again = url_for(OLE, mid)
        assert again.status_code == 200 and raw(own) in (200, None) and raw(again.json()["url"]) in (200, None)
        with owner.begin() as c:  # auch der Datenexport verrät es nicht
            rows = lifecycle.build_export(c, OLE)["nachrichten.json"]
        assert "held" not in next(r for r in rows if str(r["id"]) == str(mid))["linkvorschau"]
        # ein anderer Link in der gemeldeten Nachricht kommt nicht an der Prüfung vorbei
        ok(cmd(client, OLE, "message.edit", {"id": str(mid), "body": f"{site.url}/b"}))
        event(owner, mid, "MessageEdited")
        assert link_preview.run_once(only=[mid])
        assert (preview_of(owner, mid)["title"], preview_of(owner, mid)["held"]) == ("/b", True)
        ok(cmd(client, TOM, "report.decide", {"report_id": rid, "dismiss": True}))
        assert "held" not in preview_of(owner, mid) and url_for(TOM, mid).status_code == 200
        # „Wird geprüft“ und entfernt
        with owner.begin() as c:
            c.execute(text("UPDATE message SET moderation_state = 'under_review' WHERE id = :m"), {"m": mid})
        assert url_for(TOM, mid).status_code == 404 and url_for(OLE, mid).status_code == 200
        gone = posted(client, owner, OLE, conv, f"{site.url}/a")
        link = url_for(TOM, gone).json()["url"]
        ok(cmd(client, TOM, "report.decide", {"report_id": report(gone), "remove": {"reason": "Pytest"}}))
        assert preview_of(owner, gone) is None and raw(link) in (404, None)
        assert url_for(TOM, gone).status_code == url_for(OLE, gone).status_code == 404
    finally:
        with owner.begin() as c:
            ids = list(c.execute(text("""DELETE FROM report WHERE target_type = 'message' AND reporter_id = :m
                                           AND target_id IN (SELECT id FROM message WHERE conversation_id = :c)
                                         RETURNING id"""), {"m": MIA, "c": conv}).scalars())
            c.execute(text("DELETE FROM domain_event WHERE aggregate_id = ANY(:i)"), {"i": ids})


@needs_s3
def test_report_between_two_people_does_not_name_the_reporter(client, owner, site):
    """Zu zweit käme nur eine Person als Meldende infrage: Nichts an der Nachricht verrät dort die Meldung"""
    conv, _ = new_dm(client, MIA, [PIA])
    site.routes["/a"] = (200, {}, page("<title>A</title>"))
    mid = posted(client, owner, MIA, conv, f"{site.url}/a")
    with owner.begin() as c:  # später kam jemand dazu, der diese Nachricht nicht sieht
        c.execute(text("UPDATE conversation SET participant_ids = participant_ids || to_jsonb(CAST(:o AS text)) "
                       "WHERE id = :c"), {"o": str(OLE), "c": conv})
    was = one(owner, "SELECT updated_at, participant_ids FROM message WHERE id = :m", m=mid)
    assert len(was.participant_ids) == 2
    rid = ok(cmd(client, PIA, "report.create", {"target_type": "message", "target_id": str(mid),
                                                "reason": "spam"}))["id"]
    try:
        assert "held" not in preview_of(owner, mid)
        assert one(owner, "SELECT updated_at FROM message WHERE id = :m", m=mid).updated_at == was.updated_at
        assert one(owner, "SELECT cf_image_reported(:m, 'message', :m, now()) AS r", m=mid).r is False
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM report WHERE id = :i"), {"i": rid})
            c.execute(text("DELETE FROM domain_event WHERE aggregate_id = :i"), {"i": rid})


@pytest.mark.parametrize("report_first", [True, False])
def test_card_and_report_at_the_same_time(client, owner, site, rudel, report_first):
    """Karte und Meldung in zwei offenen Transaktionen: Die zweite wartet, danach trägt die Karte `held`."""
    site.routes["/a"] = (200, {}, page("<title>Seite</title>"))
    mid, r = send(client, OLE, channel_of(owner, rudel), f"{site.url}/a")
    ok(r)
    card = text("UPDATE message SET link_preview = CAST(:p AS jsonb) WHERE id = :m")
    report = text("""INSERT INTO report (id, target_type, target_id, target_author_id, reporter_id, reason,
                                         scope, snapshot)
                     VALUES (:id, 'message', :m, :o, :r, 'spam', 'club', '{}')""")
    rid = uuid7()
    todo = [(card, {"p": json.dumps({"url": f"{site.url}/a", "title": "Seite", "domain": "x"}), "m": mid}),
            (report, {"id": rid, "m": mid, "o": OLE, "r": MIA})]
    if report_first:
        todo.reverse()

    def second() -> None:
        with owner.begin() as c:
            if report_first:  # wie `_store`; die Meldung sperrt selbst
                c.execute(text("SELECT 1 FROM message WHERE id = :m FOR UPDATE"), {"m": mid})
            c.execute(*todo[1])

    try:
        with owner.begin() as c:
            c.execute(*todo[0])
            t = threading.Thread(target=second)
            t.start()
            time.sleep(0.5)
        t.join(10)
        assert not t.is_alive() and preview_of(owner, mid)["held"] is True
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM report WHERE id = :i"), {"i": rid})


def test_word_filter_drops_the_card(client, owner, site, rudel):
    """Gesperrte Wörter auf der fremden Seite: keine Karte, die Nachricht mit dem Link bleibt."""
    conv = channel_of(owner, rudel)
    site.routes["/a"] = (200, {}, page("<title>Seite</title><meta name=description content='So ein Quaxel'>"))
    ok(cmd(client, PERSONAS["ada"], "word_filter.set", {"extra": ["Quaxel"]}))
    try:
        assert preview_of(owner, posted(client, owner, TOM, conv, f"{site.url}/a")) is None
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM word_filter"))
            c.execute(text("DELETE FROM audit_log WHERE action = 'word_filter.update'"))
    assert preview_of(owner, posted(client, owner, TOM, conv, f"{site.url}/a"))["title"] == "Seite"


def test_storage_down_means_text_only(client, owner, site, rudel, monkeypatch):
    if not settings.s3.enabled:
        pytest.skip("ohne S3 gibt es ohnehin nur Text")
    site.routes["/bild.png"] = (200, {}, png())
    site.routes["/a"] = (200, {}, page("<title>A</title><meta property=og:image content=/bild.png>"))
    monkeypatch.setattr(files, "_store", lambda *a: (_ for _ in ()).throw(files.StorageError("aus")))
    mid = posted(client, owner, TOM, channel_of(owner, rudel), f"{site.url}/a")
    assert preview_of(owner, mid) == {"url": f"{site.url}/a", "domain": "127.0.0.1", "title": "A"}


def test_preview_is_part_of_the_export(client, owner, site, rudel):
    site.routes["/a"] = (200, {}, page("<title>Seite A</title>"))
    mid = posted(client, owner, TOM, channel_of(owner, rudel), f"{site.url}/a")
    with owner.begin() as c:
        rows = lifecycle.build_export(c, TOM)["nachrichten.json"]
    assert next(r for r in rows if str(r["id"]) == str(mid))["linkvorschau"]["title"] == "Seite A"


def test_job_table_is_closed_for_the_api(api_engine):
    with pytest.raises(Exception, match="permission denied"), api_engine.begin() as c:
        c.execute(text("SELECT 1 FROM link_preview_job"))


def test_every_message_stream_carries_the_card():
    with open("/app/sync-config.yaml") as f:
        cfg = yaml.safe_load(f)
    queries = [q for s in cfg["streams"].values() for q in [*(s.get("queries") or []), s.get("query")] if q]
    messages = [q for q in queries if " FROM message WHERE" in q]
    assert len(messages) == 6 and all(" link_preview," in q for q in messages)


def test_client_has_no_cookies_and_no_proxy(site):
    site.routes["/a"] = (302, {"location": "/b", "set-cookie": "spur=1; Path=/"}, b"")
    site.routes["/b"] = (200, {}, page("<title>B</title>"))
    link_preview.fetch(site.url + "/a")
    assert site.hits == ["/a", "/b"] and all("cookie" not in h for h in site.headers)
    with link_preview._client() as http:  # noqa: SLF001
        assert isinstance(http, httpx.Client) and not http.follow_redirects and not http.trust_env


def test_the_worker_log_names_no_addresses(site):
    """Eigener Prozess: Andere Tests dämpfen httpx für den ganzen Lauf"""
    code = ("import sys; from clubforge import link_preview, worker; worker.setup_logging(); "
            "link_preview.fetch(sys.argv[1])")
    site.routes["/freigabe/geheim"] = (200, {"Content-Type": "text/html"}, b"<title>Datei</title>")
    r = subprocess.run([sys.executable, "-c", code, f"{site.url}/freigabe/geheim"], capture_output=True, text=True,
                       timeout=60, env={**os.environ, "CF_LINK_PREVIEW_EXTRA_HOSTS": site.host})
    assert "/freigabe/geheim" in site.hits, r.stderr
    assert "geheim" not in r.stdout + r.stderr
