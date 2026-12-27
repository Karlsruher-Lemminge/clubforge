"""Kalender für die Vereinswebsite (Migration 0104, web_calendars.py): Seite und Kalender-Abo ohne Anmeldung. Die
Auswahl teilen sie sich mit dem Bildschirm (test_screens.py); hier geht es darum, was nach außen geht, und um das
Einbetten."""

import logging
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from icalendar import Calendar
from sqlalchemy import text
from starlette.testclient import TestClient

from clubforge import main, web_calendars
from clubforge.ids import stable, uuid7
from clubforge.limits import RateLimit

from .conftest import PERSONAS, token_for
from .test_screens import _clean as _clean  # räumt Termine „Schirm-…“ weg
from .test_screens import add_event

ADA, MIA = PERSONAS["ada"], PERSONAS["mia"]
SCHWIMMEN, KASSE = stable("rudel", "schwimmen"), stable("rudel", "kasse")  # offen, privat
# Was die API von der Datenbank bekommt; `id`, `tzid` und `meeting` bleiben auf dem Server
KEYS = {"id", "title", "start_at", "end_at", "all_day", "tzid", "location", "meeting", "cancelled", "groups",
        "departments"}


@pytest.fixture(autouse=True)
def _own(owner):
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM web_calendar WHERE name LIKE 'Web-%'"))


def admin(client, method: str, path: str = "", who: UUID = ADA, **kw):
    return client.request(method, f"/api/v1/admin/web-calendars{path}",
                          headers={"Authorization": f"Bearer {token_for(who)}"}, **kw)


def make(client, **kw) -> dict:
    r = admin(client, "POST", json={"name": "Web-Test", "days": 2, **kw})
    assert r.status_code == 201, r.text
    return r.json()


def path(url: str) -> str:
    return "/embed/" + url.split("/embed/", 1)[1]


def both(client, cal: dict) -> tuple[str, str]:
    page, ics = client.get(path(cal["url"])), client.get(path(cal["ics_url"]))
    assert (page.status_code, ics.status_code) == (200, 200), (page.text, ics.text)
    # lange Zeilen bricht iCalendar um
    return page.text, ics.text.replace("\r\n ", "")


def test_gleiche_auswahl_wie_am_bildschirm(client, owner):
    with owner.begin() as c:
        add_event(c, "Schirm-Verein", "club")
        add_event(c, "Schirm-Schwimmen", "rudel", (SCHWIMMEN,))
        add_event(c, "Schirm-Weit", "club", start=datetime.now(UTC) + timedelta(days=40))
        add_event(c, "Schirm-Vorbei", "club", start=datetime.now(UTC) - timedelta(hours=3))
        add_event(c, "Schirm-Kasse", "rudel", (KASSE,))
        add_event(c, "Schirm-Eingeladen", "private")
        add_event(c, "Schirm-Gemischt", "rudel", (KASSE, SCHWIMMEN))
        weg, _ = add_event(c, "Schirm-Weg", "club")
        c.execute(text("UPDATE event SET deleted_at = now() WHERE id = :e"), {"e": weg})
        kasse, schwimmen = (c.execute(text("SELECT name FROM rudel WHERE id = :r"), {"r": r}).scalar_one()
                            for r in (KASSE, SCHWIMMEN))
    for out in both(client, make(client)):
        assert "Schirm-Verein" in out and "Schirm-Schwimmen" not in out and "Schirm-Gemischt" not in out
    cal = make(client, rudel_ids=[str(SCHWIMMEN)])
    for out in both(client, cal):
        assert "Schirm-Schwimmen" in out and "Schirm-Gemischt" in out and schwimmen in out and kasse not in out
        for title in ("Weit", "Vorbei", "Kasse", "Eingeladen", "Weg"):
            assert f"Schirm-{title}" not in out
    for out in both(client, make(client, days=90)):
        assert "Schirm-Weit" in out
    with owner.begin() as c:  # später privat geworden: fehlt beim nächsten Abruf
        c.execute(text("UPDATE web_calendar SET rudel_ids = :r WHERE id = :i"), {"r": [KASSE], "i": UUID(cal["id"])})
    for out in both(client, cal):
        assert "Schirm-Kasse" not in out and "Schirm-Gemischt" not in out


def test_nur_gewaehlte_gruppen(client, owner):
    with owner.begin() as c:
        add_event(c, "Schirm-Verein", "club")
        add_event(c, "Schirm-Schwimmen", "rudel", (SCHWIMMEN,))
    cal = make(client, rudel_ids=[str(SCHWIMMEN)], groups_only=True)
    for out in both(client, cal):
        assert "Schirm-Schwimmen" in out and "Schirm-Verein" not in out
    for r in (admin(client, "POST", json={"name": "Web-Test", "groups_only": True}),
              admin(client, "PUT", f"/{cal['id']}", json={"name": "Web-Test", "groups_only": True, "rudel_ids": []})):
        assert r.status_code == 422, r.text
    with owner.begin() as c:  # die einzige Gruppe ist jetzt privat: leer, nicht plötzlich der ganze Verein
        c.execute(text("UPDATE web_calendar SET rudel_ids = :r WHERE id = :i"), {"r": [KASSE], "i": UUID(cal["id"])})
    for out in both(client, cal):
        assert "Schirm-" not in out


def test_archivierte_gruppe_bleibt_weg(client, owner):
    with owner.begin() as c:
        add_event(c, "Schirm-Schwimmen", "rudel", (SCHWIMMEN,))
    cal = make(client, rudel_ids=[str(SCHWIMMEN)], groups_only=True)
    try:
        with owner.begin() as c:
            c.execute(text("UPDATE rudel SET archived_at = now() WHERE id = :r"), {"r": SCHWIMMEN})
        for out in both(client, cal):
            assert "Schirm-" not in out
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE rudel SET archived_at = NULL WHERE id = :r"), {"r": SCHWIMMEN})


def test_nur_was_nach_aussen_darf(client, owner):
    video = '{"url": "https://meet.example.org/geheim", "phone": "+49 721 000000", "pin": "Kennwort-x"}'
    with owner.begin() as c:
        eid, oid = add_event(c, "Schirm-Verein", "club")
        c.execute(text("UPDATE event SET meeting = CAST(:m AS jsonb) WHERE id = :e"), {"m": video, "e": eid})
        c.execute(text("UPDATE occurrence SET cancelled_at = now(), cancel_reason = 'Geheimer Grund' WHERE id = :o"),
                  {"o": oid})
        c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                          VALUES (:i, :o, :m, 'going', :m)"""),
                  {"i": stable("commitment", oid, MIA), "o": oid, "m": MIA})
        names = c.execute(text("SELECT display_name FROM member WHERE id = ANY(:m)"), {"m": [ADA, MIA]}).scalars().all()
    cal = make(client)
    page, ics = both(client, cal)
    for out in (page, ics):
        assert "Schirm-Verein" in out and "Beispielhalle" in out
        for secret in (*names, "Geheimer", "meet.example.org", "721 000000", "Kennwort-x", str(oid), str(eid)):
            assert secret not in out, secret
    assert "Fällt aus" in page and "STATUS:CANCELLED" in ics
    for word in ("DESCRIPTION", "URL:", "ORGANIZER", "ATTENDEE", "LAST-MODIFIED", "GEO"):
        assert word not in ics
    for out in both(client, make(client, show_location=False)):
        assert "Beispielhalle" not in out
    with owner.connect() as c:
        data = c.execute(text("SELECT cf_web_calendar(token_hash) FROM web_calendar WHERE id = :i"),
                         {"i": UUID(cal["id"])}).scalar_one()
    assert set(data) == {"id", "name", "theme", "domains", "events"}
    assert data["events"] and all(set(e) == KEYS for e in data["events"])


def test_boeser_titel_und_ort(client, owner):
    title, place = "Schirm-<script>alert(1)</script>\r\nATTENDEE:x", "Halle; A, B\nBEGIN:VALARM"
    with owner.begin() as c:
        eid, _ = add_event(c, title, "club")
        c.execute(text("UPDATE event SET location = :l WHERE id = :e"), {"l": place, "e": eid})
    page, ics = both(client, make(client, name='Web-"><script>'))
    assert "<script" not in page and "&lt;script&gt;alert(1)" in page
    assert "\r\nATTENDEE" not in ics and "\r\nBEGIN:VALARM" not in ics
    mine = [e for e in Calendar.from_ical(ics).walk("VEVENT") if str(e["summary"]).startswith("Schirm-")]
    assert [str(e["location"]) for e in mine] == ["Halle; A, B BEGIN:VALARM"]


def test_link_abschalten_erneuern_loeschen(client, owner):
    cal = make(client)
    assert cal["url"] in cal["embed"] and cal["ics_url"] == cal["url"] + ".ics"
    assert all(k not in x for x in admin(client, "GET").json() for k in ("url", "ics_url", "embed"))
    raw = cal["url"].rsplit("/", 1)[1]
    pages = {s: client.get(f"/embed/calendar/gibtesnicht{s}") for s in ("", ".ics")}

    def gone(url: str) -> None:
        for s, unknown in pages.items():
            r = client.get(path(url) + s)
            seen, want = ({k: v for k, v in x.headers.items() if k != "date"} for x in (r, unknown))
            assert (r.status_code, r.text, seen) == (404, unknown.text, want)

    r = admin(client, "PUT", f"/{cal['id']}/active", json={"active": False})
    assert r.status_code == 200 and r.json()["active"] is False
    gone(cal["url"])
    admin(client, "PUT", f"/{cal['id']}/active", json={"active": True})
    both(client, cal)
    new = admin(client, "POST", f"/{cal['id']}/link").json()
    gone(cal["url"])
    both(client, new)
    assert admin(client, "DELETE", f"/{cal['id']}").status_code == 204
    gone(new["url"])
    with owner.connect() as c:
        rows = c.execute(text("SELECT action, to_jsonb(a)::text FROM audit_log a WHERE target_id = :i ORDER BY at, id"),
                         {"i": UUID(cal["id"])}).all()
    assert [r[0] for r in rows] == [f"web_calendar.{x}" for x in ("create", "disable", "enable", "link", "delete")]
    assert not any(raw in r[1] for r in rows)


def test_einbetten_nur_hier(client):
    offen, eng = make(client), make(client, domains=["https://www.Verein.example.org/termine", "example.org"])
    assert eng["domains"] == ["www.verein.example.org", "example.org"]
    for url in ("url", "ics_url"):
        r = client.get(path(offen[url]))
        assert r.headers["content-security-policy"].endswith("frame-ancestors *")
        r = client.get(path(eng[url]))
        assert r.headers["content-security-policy"].endswith(
            "frame-ancestors https://example.org https://verein.example.org https://www.example.org "
            "https://www.verein.example.org")
        assert "x-frame-options" not in r.headers and "set-cookie" not in r.headers
        assert "script-src" not in r.headers["content-security-policy"]  # also `default-src 'none'`
        assert (r.headers["x-content-type-options"], r.headers["x-robots-tag"]) == ("nosniff", "noindex")
    assert client.get("/screen/gibtesnicht").headers["x-frame-options"] == "DENY"
    for bad in ("example.org; script-src *", "*", "localhost", "https://", "10.0.0.1", "a b.example.org", "'self'"):
        r = admin(client, "POST", json={"name": "Web-Test", "domains": [bad]})
        assert r.status_code == 422, bad


def test_zwischenspeichern(client):
    cal = make(client)
    for url in ("url", "ics_url"):
        r = client.get(path(cal[url]))
        assert r.headers["cache-control"] == "public, max-age=300"
        again = client.get(path(cal[url]), headers={"If-None-Match": r.headers["etag"]})
        assert (again.status_code, again.content) == (304, b"")
        assert again.headers["content-security-policy"] == r.headers["content-security-policy"]
    assert client.get("/embed/calendar/gibtesnicht").headers["cache-control"] == "no-store"


def test_grenze_vor_dem_nachsehen(client, monkeypatch):
    """Im Testprozess, weil die Grenze im Speicher der API steht: 429 kommt, ob es den Link gibt oder nicht"""
    cal = make(client)
    monkeypatch.setattr(web_calendars, "PER_IP", RateLimit(1, 60))
    here = TestClient(main.app)
    assert here.get("/embed/calendar/gibtesnicht").status_code == 404
    for p in (path(cal["url"]), path(cal["ics_url"]), "/embed/calendar/gibtesnicht"):
        r = here.get(p)
        assert r.status_code == 429 and 0 < int(r.headers["retry-after"]) <= 60


def test_sprache_und_farben(client):
    cal = make(client, days=1, theme="light")
    p = path(cal["url"])
    assert "Subscribe to calendar" in client.get(p, headers={"Accept-Language": "en"}).text
    assert "Kalender abonnieren" in client.get(p + "?lang=de", headers={"Accept-Language": "en"}).text
    assert "prefers-color-scheme" not in client.get(p).text
    assert "prefers-color-scheme" in client.get(path(make(client)["url"])).text


def test_protokoll_ohne_link():
    flt = next(f for f in logging.getLogger("uvicorn.access").filters if isinstance(f, main.RedactTokens))
    for p in ("/embed/calendar/geheim", "/embed/calendar/geheim.ics?lang=de"):
        rec = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                                ("10.0.0.1:1", "GET", p, "1.1", 200), None)
        assert flt.filter(rec) and "geheim" not in rec.getMessage()


def test_verwalten_nur_admins_und_keine_privaten_gruppen(client):
    cal = make(client)
    body = {"name": "Web-Neu"}
    for method, p, json in (("GET", "", None), ("POST", "", body), ("PUT", f"/{cal['id']}", body),
                            ("PUT", f"/{cal['id']}/active", {"active": False}), ("POST", f"/{cal['id']}/link", None),
                            ("DELETE", f"/{cal['id']}", None)):
        assert admin(client, method, p, who=MIA, json=json).status_code == 403, (method, p)
    for r in (admin(client, "POST", json={**body, "rudel_ids": [str(KASSE)]}),
              admin(client, "PUT", f"/{cal['id']}", json={**body, "rudel_ids": [str(uuid7())]})):
        assert (r.status_code, r.json()["code"]) == (422, "invalid_group")
    r = admin(client, "PUT", f"/{cal['id']}", json={**body, "days": 366, "theme": "dark"})
    assert r.status_code == 200 and (r.json()["name"], r.json()["days"], r.json()["theme"]) == ("Web-Neu", 366, "dark")
    assert admin(client, "PUT", f"/{uuid7()}", json=body).status_code == 404


@pytest.mark.parametrize(("location", "shown"), [
    ("Beispielhalle, Musterweg 1", "Beispielhalle, Musterweg 1"), ("Halle 1.OG/links", "Halle 1.OG/links"),
    ("https://example.org/karte", None), ("Treffpunkt maps.example.org/x", None), ("www.example.org", None),
    ("Parkplatz 49.01234, 8.40321", None), ("zoom.us/j/123", None),
    ("Zoom.us, 123 456 7890", None), ("Telefon +49 69 1234567", None), ("0721 123456", None), ("PIN 4711", None),
    ("Meeting-ID 99", None), ("Hauptstraße 12, 76133 Beispielstadt", "Hauptstraße 12, 76133 Beispielstadt"),
    ("01067 Beispielstadt", "01067 Beispielstadt"), ("Halle 3, Bahn 1-4", "Halle 3, Bahn 1-4"), ("", None),
    (None, None)])
def test_ortsname_ohne_links_und_koordinaten(location, shown):
    assert web_calendars.public_place(None, location) == shown


def test_ganztaegig_und_jahreswechsel():
    now = datetime(2026, 12, 30, 11, 0, tzinfo=UTC)
    e = {"title": "x", "all_day": True, "location": None, "cancelled": False, "groups": [], "departments": [],
         "meeting": None, "tzid": "Europe/Berlin", "id": str(uuid7()),
         "start_at": "2027-01-01T23:00:00+00:00", "end_at": "2027-01-03T23:00:00+00:00"}
    days = web_calendars.screens.days("de", [dict(e)], now, years=True)
    assert (days[0]["label"], days[0]["events"][0]["until"]) == ("Samstag, 2. Januar 2027", "3.1.")
    ics = web_calendars.render_ics({"id": str(uuid7()), "name": "x", "events": [e]}, "de", now).decode()
    assert "DTSTART;VALUE=DATE:20270102" in ics and "DTEND;VALUE=DATE:20270104" in ics
