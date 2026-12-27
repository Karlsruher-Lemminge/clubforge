"""Härtung aus dem Review (Bereich Uploads und ausgehende Verbindungen): Austausch mit pdfrender, Upload-Kontingent,
SVG-Positivliste, Logos, Webhook-Ziele, easyVerein."""

# ruff: noqa: F811  (importierte Fixtures werden als Parameter genutzt)
import asyncio
import dataclasses
import io
import os
import threading
import time
from collections import Counter, deque
from concurrent.futures import ThreadPoolExecutor

import anyio
import httpx
import pytest
from PIL import Image
from pydantic import ValidationError
from sqlalchemy import text
from starlette.requests import Request

from clubforge import club_admin, files, member_source, netguard, pdfrender, svg, webhooks
from clubforge.errors import Problem
from clubforge.ids import uuid7

from .conftest import PERSONAS
from .test_attachments import PDF, _cleanup_files, fake_file, s3, upload  # noqa: F401  (räumt FILES auf)

EVA = PERSONAS["eva"]

# ---------------------------------------------------------------- pdfrender: Symlinks im Austauschverzeichnis


@pytest.fixture
def exchange(tmp_path, monkeypatch):
    root = tmp_path / "x"
    root.mkdir()
    pdfrender.setup(root)
    monkeypatch.setattr(files, "PDF_DIR", root)
    victim = tmp_path / "keys"
    victim.mkdir()
    (victim / "signing.pem").write_text("GEHEIM")
    return root, victim


def _answer(root, fid, name, make):
    """pdfrender spielen: wartet auf die Eingabe und legt dann das (bösartige) Ergebnis ab."""
    def run():
        deadline = time.time() + 5
        while time.time() < deadline and not (root / "in" / f"{fid}.pdf").exists():
            time.sleep(0.01)
        make(root / "out" / name)
    t = threading.Thread(target=run, daemon=True)
    t.start()
    return t


def test_pdf_part_symlink_is_not_followed(exchange):
    root, victim = exchange
    fid = uuid7()
    os.symlink(victim / "signing.pem", root / "in" / f"{fid}.part")
    with pytest.raises(files.PreviewRetry):
        files.pdf_preview(fid, PDF, wait=0.2)
    assert (victim / "signing.pem").read_text() == "GEHEIM"
    assert not list((root / "in").iterdir())


def test_pdf_err_symlink_does_not_leak(exchange):
    root, victim = exchange
    fid = uuid7()
    t = _answer(root, fid, f"{fid}.err", lambda p: os.symlink(victim / "signing.pem", p))
    with pytest.raises(pdfrender.RenderError) as e:
        files.pdf_preview(fid, PDF, wait=3)
    t.join()
    assert "GEHEIM" not in str(e.value) and str(e.value) == "unerwartete Ausgabe"
    assert (victim / "signing.pem").exists()


@pytest.mark.parametrize(("content", "reason"), [
    ("Zeitlimit", "Zeitlimit"),
    ("pdftoppm endete mit 137", "pdftoppm endete mit 137"),
    ("-----BEGIN PRIVATE KEY-----", "unerwartete Ausgabe"),
])
def test_pdf_err_only_known_reasons(exchange, content, reason):
    root, _ = exchange
    fid = uuid7()
    t = _answer(root, fid, f"{fid}.err", lambda p: p.write_text(content))
    with pytest.raises(pdfrender.RenderError, match=f"^{reason}$"):
        files.pdf_preview(fid, PDF, wait=3)
    t.join()


def test_pdf_png_fifo_does_not_block(exchange):
    root, _ = exchange
    fid = uuid7()
    t = _answer(root, fid, f"{fid}.png", lambda p: os.mkfifo(p))
    start = time.time()
    with pytest.raises(pdfrender.RenderError):
        files.pdf_preview(fid, PDF, wait=3)
    t.join()
    assert time.time() - start < 3


def test_exchange_dir_as_symlink_is_refused(exchange):
    root, victim = exchange
    (root / "in").rename(root / "in-alt")
    os.symlink(victim, root / "in")
    with pytest.raises(files.PreviewRetry):
        files.pdf_preview(uuid7(), PDF, wait=0.2)
    files.cleanup_previews()  # darf nicht im Ziel des Symlinks aufräumen
    assert [p.name for p in victim.iterdir()] == ["signing.pem"]


def test_cleanup_only_removes_entries(exchange):
    root, victim = exchange
    (root / "out" / "rest.png").write_bytes(b"x")
    os.symlink(victim / "signing.pem", root / "in" / "link.pdf")
    files.cleanup_previews()
    assert not list((root / "in").iterdir()) and not list((root / "out").iterdir())
    assert (victim / "signing.pem").read_text() == "GEHEIM"


# ---------------------------------------------------------------- Uploads


def test_failed_uploads_are_counted_and_forgotten(monkeypatch):
    who, now = uuid7(), [1000.0]
    monkeypatch.setattr(files.time, "monotonic", lambda: now[0])
    for _ in range(files.FAILED_MAX):
        files._note_failed(who)
    assert files._failed_recent(who) == files.FAILED_MAX
    now[0] += files.FAILED_WINDOW_S + 1
    assert files._failed_recent(who) == 0 and who not in files._failed  # nichts wächst unbegrenzt


def test_uploads_are_bounded_before_the_body_is_read(monkeypatch):
    """Der Puffer eines Uploads zählt, bevor ein Kontingent greift: je Person und für alle"""
    monkeypatch.setattr(files, "_receiving", Counter())
    a = uuid7()
    with files.receiving(a), files.receiving(a), files.receiving(a):
        with pytest.raises(Problem) as e, files.receiving(a):
            pass
        assert (e.value.status, e.value.code) == (503, "upload_busy")
        with files.receiving(uuid7()):  # andere dürfen weiter
            pass
    assert not files._receiving
    files._receiving.update({uuid7(): 1 for _ in range(files.RECEIVE_ALL)})
    with pytest.raises(Problem), files.receiving(a):
        pass


def test_stalled_and_repeated_uploads_end(monkeypatch):
    """Ein angehaltener Upload gibt seinen Platz frei, und Verwerfen setzt die Zählung der Versuche nicht zurück"""
    monkeypatch.setattr(files, "READ_S", 0.05)

    class Stalled:
        headers: dict = {}

        async def stream(self):
            yield b"x"
            await asyncio.sleep(3600)

    with pytest.raises(Problem) as e:
        asyncio.run(files._read_body(Stalled()))
    assert e.value.code == "upload_busy"
    a = uuid7()
    monkeypatch.setattr(files, "_need_s3", lambda: None)
    monkeypatch.setattr(files, "_received", {a: deque([time.monotonic()] * files.RECEIVED_MAX)})
    with pytest.raises(Problem) as e:
        asyncio.run(files.receive(Stalled(), a, "a.pdf", "attachment"))
    assert (e.value.status, e.value.code) == (429, "rate_limited")


def test_busy_slots_answer_503_instead_of_blocking(monkeypatch):
    monkeypatch.setattr(files, "SLOT_WAIT_S", 0.05)
    monkeypatch.setattr(files, "_upload_slots", None)
    png = io.BytesIO()
    Image.new("RGB", (8, 8)).save(png, "PNG")

    async def main():
        await files._process_limited(png.getvalue(), "a.png", "attachment")  # legt die Plätze an
        for _ in range(files.IMAGE_SLOTS):
            await files._upload_slots.acquire()
        with pytest.raises(Problem) as e:
            await files._process_limited(png.getvalue(), "b.png", "attachment")
        assert e.value.status == 503 and e.value.code == "upload_busy"
        # PDF braucht keinen Platz
        assert (await files._process_limited(PDF, "c.pdf", "attachment"))["mime"] == "application/pdf"

    anyio.run(main)


def test_stored_quota_counts_attached_and_pending_deletion(client, owner, s3):
    """Anhängen oder Anhängen und Löschen gibt das Gesamtkontingent nicht frei."""
    fid = fake_file(owner, EVA)
    try:
        with owner.begin() as c:
            c.execute(text("UPDATE file SET size = :s, purge_after = now() + interval '30 days' WHERE id = :f"),
                      {"s": 2 * files.GB, "f": fid})
        r = upload(client, EVA, PDF, "noch-eine.pdf")
        assert r.status_code == 429 and r.json()["code"] == "upload_quota", r.text
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM file WHERE id = :f"), {"f": fid})


def test_parallel_uploads_do_not_overrun_the_quota(client, owner, s3):
    many = [fake_file(owner, EVA) for _ in range(files.QUOTA_FILES - 1)]
    try:
        with ThreadPoolExecutor(files.RECEIVE_PER_PERSON) as pool:  # mehr zugleich nimmt die API nicht an
            got = list(pool.map(lambda i: upload(client, EVA, PDF, f"p{i}.pdf"), range(6)))
        assert sorted(r.status_code for r in got) == [201] + [429] * 5, [r.text for r in got]
    finally:  # der angenommene Upload steht in FILES (S3 räumt _cleanup_files)
        with owner.begin() as c:
            c.execute(text("DELETE FROM file WHERE id = ANY(:f)"), {"f": many})


def test_url_key_needs_a_secret(monkeypatch):
    monkeypatch.setattr(files, "settings", dataclasses.replace(files.settings, secret_key=""))
    with pytest.raises(Problem) as e:
        files._url_sig(uuid7(), "full", False, 0, "a.pdf")
    assert e.value.status == 503


# ---------------------------------------------------------------- SVG


SVG_NS = b'xmlns="http://www.w3.org/2000/svg"'


@pytest.mark.parametrize("body", [
    b'<svg ' + SVG_NS + b'><style>@\\69mport "https://example.org/x.css";</style></svg>',
    b'<svg ' + SVG_NS + b'><style>a{}<g/>@import url(https://example.org/x.css);</style></svg>',
    b'<svg ' + SVG_NS + b'><path fill="\\75rl(https://example.org/p)"/></svg>',
    b'<svg ' + SVG_NS + b'><rect style="fill:image-set(&quot;https://example.org/p&quot; 1x)"/></svg>',
])
def test_svg_css_escapes_and_tail_text(body):
    assert svg.check(body) is not None


def test_svg_cli(tmp_path):
    good, bad = tmp_path / "gut.svg", tmp_path / "boese.svg"
    good.write_bytes(b'<svg ' + SVG_NS + b'><circle r="1"/></svg>')
    bad.write_bytes(b'<svg ' + SVG_NS + b'><script>alert(1)</script></svg>')
    assert svg.main(["check", str(good)]) == 0
    assert svg.main(["check", str(bad)]) == 1
    assert svg.main(["check"]) == 2


# ---------------------------------------------------------------- Logos


def _image(fmt: str) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (32, 32), "navy").save(out, fmt)
    return out.getvalue()


@pytest.mark.parametrize(("fmt", "ctype"), [("PNG", "image/png"), ("JPEG", "image/jpeg"), ("WEBP", "image/webp"),
                                             ("ICO", "image/x-icon")])
def test_logos_are_reencoded(fmt, ctype):
    data = _image(fmt)
    out = club_admin.reencode(data + b"<html><script>alert(1)</script></html>", ctype)
    assert b"<script>" not in out
    assert Image.open(io.BytesIO(out)).format == fmt


def test_broken_or_huge_logo_is_rejected():
    with pytest.raises(Problem) as e:
        club_admin.reencode(b"\x89PNG\r\n\x1a\n" + b"kaputt" * 10, "image/png")
    assert e.value.status == 415
    big = io.BytesIO()
    Image.new("1", (5000, 5000)).save(big, "PNG")
    with pytest.raises(Problem) as e:
        club_admin.reencode(big.getvalue(), "image/png")
    assert e.value.status == 413


def test_invalid_content_length_is_400():
    async def receive():
        return {"type": "http.request", "body": b"x", "more_body": False}

    req = Request({"type": "http", "method": "POST", "headers": [(b"content-length", b"abc")]}, receive)
    with pytest.raises(Problem) as e:
        anyio.run(club_admin._read_body, req, club_admin.MAX_ASSET)
    assert e.value.status == 400


# ---------------------------------------------------------------- Webhooks und easyVerein


@pytest.mark.parametrize("ip", ["::7f00:1", "::a00:1", "::1", "::", "fec0::1"])
def test_ipv4_compatible_ipv6_is_blocked(ip):
    assert not netguard.ip_allowed(ip)


def test_dns_resolution_has_a_deadline(monkeypatch):
    monkeypatch.setattr(netguard.socket, "getaddrinfo", lambda *a, **k: time.sleep(2) or [])
    monkeypatch.setattr(netguard, "DNS_TIMEOUT", 0.1)
    start = time.time()
    with pytest.raises(netguard.httpcore.ConnectTimeout):
        netguard.resolve("langsam.example.org", 443, None)
    assert time.time() - start < 1


def test_webhook_client_asks_for_uncompressed_answers():
    with webhooks.client(frozenset()) as http:
        assert http.headers["accept-encoding"] == "identity"


@pytest.mark.parametrize("url", ["https://127.0.0.1/api", "https://localhost/api", "https://[::1]/api",
                                 "https://169.254.169.254/latest", "https://intern/api", "https://ev.example.org:8443"])
def test_easyverein_url_must_be_public(url):
    with pytest.raises(ValidationError):
        member_source.SourceConfig(easyverein_url=url)


def test_easyverein_response_is_limited(monkeypatch):
    monkeypatch.setattr(member_source, "EV_MAX_RESPONSE", 1000)
    big = httpx.MockTransport(lambda r: httpx.Response(200, content=b'{"results": [' + b'{},' * 1000 + b'{}]}'))
    ev = member_source.EasyVerein("https://easyverein.com/api/v2.0", "t" * 40, lambda t: None, transport=big)
    with pytest.raises(member_source.SourceError, match="zu groß"):
        ev.check()


def test_easyverein_without_transport_uses_guarded_client(monkeypatch):
    monkeypatch.setattr(netguard.socket, "getaddrinfo",
                        lambda *a, **k: [(None, None, None, "", ("10.0.0.5", 443))])
    ev = member_source.EasyVerein("https://easyverein.com/api/v2.0", "t" * 40, lambda t: None)
    with pytest.raises(member_source.SourceError, match="internes Netz"):
        ev.check()
