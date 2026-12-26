"""Bildschirm im Vereinsheim (Migration 0081, screens.py): eine Seite ohne Anmeldung. Geprüft wird vor allem, was dort
nie stehen darf, und dass ein widerrufener Link so aussieht wie einer, den es nie gab."""

import logging
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import main, screens
from clubforge.ids import stable, uuid7

from .conftest import PERSONAS, token_for

ADA, MIA = PERSONAS["ada"], PERSONAS["mia"]
SCHWIMMEN, KASSE = stable("rudel", "schwimmen"), stable("rudel", "kasse")  # offen, privat


def add_event(c, title: str, visibility: str, rudel: tuple[UUID, ...] = (), *, start: datetime | None = None,
              hours: int = 1) -> tuple[UUID, UUID]:
    eid, oid = uuid7(), uuid7()
    start = start or datetime.now(UTC) + timedelta(minutes=5)
    c.execute(text("""INSERT INTO event (id, title, description, location, local_start, duration_min, visibility,
                                         created_by)
                      VALUES (:e, :t, 'Geheimer Text', 'Beispielhalle', :s, :d, :v, :a)"""),
              {"e": eid, "t": title, "s": start.replace(tzinfo=None), "d": hours * 60, "v": visibility, "a": ADA})
    for r in rudel:
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :r)"),
                  {"i": uuid7(), "e": eid, "r": r})
    c.execute(text("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                      VALUES (:o, :e, :d, :s, :end)"""),
              {"o": oid, "e": eid, "d": start.date(), "s": start, "end": start + timedelta(hours=hours)})
    return eid, oid


@pytest.fixture(autouse=True)
def _clean(owner):
    yield
    with owner.begin() as c:
        ids = c.execute(text("SELECT id FROM event WHERE title LIKE 'Schirm-%'")).scalars().all()
        for t in ("commitment WHERE occurrence_id IN (SELECT id FROM occurrence WHERE event_id = ANY(:i))",
                  "occurrence_stats WHERE id IN (SELECT id FROM occurrence WHERE event_id = ANY(:i))",
                  "occurrence WHERE event_id = ANY(:i)", "event_rudel WHERE event_id = ANY(:i)",
                  "event WHERE id = ANY(:i)"):
            c.execute(text(f"DELETE FROM {t}"), {"i": ids})
        c.execute(text("DELETE FROM news_post_rudel WHERE news_post_id IN "
                       "(SELECT id FROM news_post WHERE title LIKE 'Schirm-%')"))
        c.execute(text("DELETE FROM news_post WHERE title LIKE 'Schirm-%'"))
        c.execute(text("DELETE FROM screen WHERE name LIKE 'Schirm-%'"))


def admin(client, method: str, path: str = "", who: UUID = ADA, **kw):
    return client.request(method, f"/api/v1/admin/screens{path}", headers={"Authorization": f"Bearer {token_for(who)}"},
                          **kw)


def make(client, **kw) -> dict:
    r = admin(client, "POST", json={"name": "Schirm-Test", "days": 2, **kw})
    assert r.status_code == 201, r.text
    return r.json()


def page(client, url: str) -> str:
    r = client.get("/anzeige/" + url.rsplit("/", 1)[1])
    assert r.status_code == 200, r.text
    return r.text


def test_zeigt_vereinstermine_und_gewaehlte_gruppen(client, owner):
    with owner.begin() as c:
        add_event(c, "Schirm-Verein", "club")
        add_event(c, "Schirm-Schwimmen", "rudel", (SCHWIMMEN,))
        add_event(c, "Schirm-Weit", "club", start=datetime.now(UTC) + timedelta(days=4))
        add_event(c, "Schirm-Vorbei", "club", start=datetime.now(UTC) - timedelta(hours=3))
    plain, mit = page(client, make(client)["url"]), page(client, make(client, rudel_ids=[str(SCHWIMMEN)])["url"])
    assert "Schirm-Verein" in plain and "Beispielhalle" in plain and "Schirm-Schwimmen" not in plain
    assert "Schirm-Schwimmen" in mit
    for html in (plain, mit):
        assert "Schirm-Weit" not in html and "Schirm-Vorbei" not in html and "Geheimer Text" not in html
    assert "Beispielhalle" not in page(client, make(client, show_location=False)["url"])


def test_privates_steht_nie_auf_der_seite(client, owner):
    """Private Gruppe, nur Eingeladene, gemischte Ziele, gelöscht; auch wenn die Gruppe erst später privat wird"""
    with owner.begin() as c:
        add_event(c, "Schirm-Kasse", "rudel", (KASSE,))
        add_event(c, "Schirm-Eingeladen", "private")
        add_event(c, "Schirm-Gemischt", "rudel", (KASSE, SCHWIMMEN))
        weg, _ = add_event(c, "Schirm-Weg", "club")
        c.execute(text("UPDATE event SET deleted_at = now() WHERE id = :e"), {"e": weg})
        kasse = c.execute(text("SELECT name FROM rudel WHERE id = :r"), {"r": KASSE}).scalar_one()
    s = make(client, rudel_ids=[str(SCHWIMMEN)])
    html = page(client, s["url"])
    assert "Schirm-Gemischt" in html and kasse not in html  # an die offene Gruppe, ohne die private zu nennen
    for title in ("Schirm-Kasse", "Schirm-Eingeladen", "Schirm-Weg"):
        assert title not in html
    with owner.begin() as c:
        c.execute(text("UPDATE screen SET rudel_ids = :r WHERE id = :i"), {"r": [KASSE], "i": UUID(s["id"])})
    html = page(client, s["url"])
    assert "Schirm-Kasse" not in html and "Schirm-Gemischt" not in html


def test_keine_personen(client, owner):
    with owner.begin() as c:
        _, oid = add_event(c, "Schirm-Verein", "club")
        c.execute(text("""INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
                          VALUES (:i, :o, :m, 'going', :m)"""),
                  {"i": stable("commitment", oid, MIA), "o": oid, "m": MIA})
        name = c.execute(text("SELECT display_name FROM member WHERE id = :m"), {"m": MIA}).scalar_one()
    s = make(client, show_news=True)
    assert name not in page(client, s["url"])
    with owner.connect() as c:
        data = c.execute(text("SELECT cf_screen(token_hash) FROM screen WHERE id = :i"),
                         {"i": UUID(s["id"])}).scalar_one()
    assert set(data) == {"name", "days", "events", "news"}
    assert all(set(e) == {"title", "start_at", "end_at", "all_day", "location", "meeting", "cancelled", "groups"}
               for e in data["events"])
    assert all(set(n) == {"title", "published_at"} for n in data["news"])


def add_news(c, title: str, rudel: UUID | None = None, *, published: bool = True, days: int = 0) -> UUID:
    nid = uuid7()
    c.execute(text("""INSERT INTO news_post (id, title, body, audience, published, published_at, author_id)
                      VALUES (:i, :t, 'Geheimer Text', :a, :p, CASE WHEN :p THEN now() - make_interval(days => :d) END,
                              :by)"""),
              {"i": nid, "t": title, "a": "rudel" if rudel else "club", "p": published, "d": days, "by": ADA})
    if rudel:
        c.execute(text("INSERT INTO news_post_rudel (id, news_post_id, rudel_id) VALUES (:i, :n, :r)"),
                  {"i": uuid7(), "n": nid, "r": rudel})
    return nid


def test_neuigkeiten_nur_ueberschriften_an_den_ganzen_verein(client, owner):
    with owner.begin() as c:
        add_news(c, "Schirm-Neues")
        add_news(c, "Schirm-Entwurf", published=False)
        add_news(c, "Schirm-Offen", SCHWIMMEN)
        add_news(c, "Schirm-Privat", KASSE)
        add_news(c, "Schirm-Alt", days=20)
        weg = add_news(c, "Schirm-Entfernt")
        c.execute(text("UPDATE news_post SET published = false, published_at = NULL WHERE id = :n"),
                  {"n": weg})  # wie die Moderation
    # auch wer die Gruppe wählt, sieht nur ihre Termine, nicht ihre Neuigkeiten
    html = page(client, make(client, show_news=True, rudel_ids=[str(SCHWIMMEN)])["url"])
    assert "Schirm-Neues" in html and "Geheimer Text" not in html
    for title in ("Schirm-Entwurf", "Schirm-Offen", "Schirm-Privat", "Schirm-Alt", "Schirm-Entfernt"):
        assert title not in html
    assert "Schirm-Neues" not in page(client, make(client)["url"])


def test_abgesagt_und_boeser_titel(client, owner):
    with owner.begin() as c:
        _, oid = add_event(c, "Schirm-<script>alert(1)</script>", "club")
        c.execute(text("UPDATE occurrence SET cancelled_at = now(), cancel_reason = 'Geheimer Grund' WHERE id = :o"),
                  {"o": oid})
    html = page(client, make(client)["url"])
    assert "<script>alert" not in html and "&lt;script&gt;alert" in html
    assert "Fällt aus" in html and "Geheimer Grund" not in html


def test_link_steht_nur_einmal_da_und_ist_widerrufbar(client, owner):
    s = make(client)
    assert all("url" not in x for x in admin(client, "GET").json())
    raw = s["url"].rsplit("/", 1)[1]
    with owner.connect() as c:
        rows = c.execute(text("""SELECT to_jsonb(s)::text FROM screen s UNION ALL
                                 SELECT to_jsonb(a)::text FROM audit_log a WHERE target_id = :i"""),
                         {"i": UUID(s["id"])}).scalars().all()
    assert len(rows) >= 2 and not any(raw in r for r in rows)

    unknown = client.get("/anzeige/gibtesnicht")
    new = admin(client, "POST", f"/{s['id']}/link").json()
    old = client.get(f"/anzeige/{raw}")
    assert (old.status_code, old.text) == (unknown.status_code, unknown.text) and old.status_code == 404
    page(client, new["url"])
    assert admin(client, "DELETE", f"/{s['id']}").status_code == 204
    gone = client.get("/anzeige/" + new["url"].rsplit("/", 1)[1])
    assert (gone.status_code, gone.text) == (404, unknown.text)


def test_kopfzeilen_und_protokoll(client):
    r = client.get("/anzeige/" + make(client)["url"].rsplit("/", 1)[1])
    assert r.headers["cache-control"] == "no-store" and r.headers["referrer-policy"] == "no-referrer"
    assert r.headers["x-robots-tag"] == "noindex" and "set-cookie" not in r.headers
    assert f"'sha256-{screens.HASH}'" in r.headers["content-security-policy"]
    assert f"<script>{screens.SCRIPT}</script>" in r.text  # sonst stimmt die Prüfsumme nicht, und nichts lädt nach
    flt = next(f for f in logging.getLogger("uvicorn.access").filters if isinstance(f, main.RedactTokens))
    rec = logging.LogRecord("uvicorn.access", logging.INFO, "", 0, '%s - "%s %s HTTP/%s" %d',
                            ("10.0.0.1:1", "GET", "/anzeige/geheim", "1.1", 200), None)
    assert flt.filter(rec) and "geheim" not in rec.getMessage()


def test_verwalten_nur_admins_und_keine_privaten_gruppen(client):
    s = make(client)
    body = {"name": "Schirm-Neu"}
    for method, path in (("GET", ""), ("POST", ""), ("PUT", f"/{s['id']}"), ("POST", f"/{s['id']}/link"),
                         ("DELETE", f"/{s['id']}")):
        r = admin(client, method, path, who=MIA, json=body)
        assert r.status_code == 403, (method, path, r.text)
    for r in (admin(client, "POST", json={**body, "rudel_ids": [str(KASSE)]}),
              admin(client, "PUT", f"/{s['id']}", json={**body, "rudel_ids": [str(uuid7())]})):
        assert (r.status_code, r.json()["code"]) == (422, "invalid_group")
    r = admin(client, "PUT", f"/{s['id']}", json={**body, "days": 31, "show_news": True})
    assert r.status_code == 200 and (r.json()["name"], r.json()["days"]) == ("Schirm-Neu", 31)
    assert admin(client, "PUT", f"/{uuid7()}", json=body).status_code == 404


def test_tage_in_vereinszeit():
    now = datetime(2027, 3, 1, 22, 30, tzinfo=UTC)  # 23:30 in Berlin
    e = {"title": "x", "all_day": False, "location": None, "cancelled": False, "groups": []}
    out = screens.days("de", [
        {**e, "start_at": "2027-02-28T18:00:00+00:00", "end_at": "2027-03-02T18:00:00+00:00"},
        {**e, "start_at": "2027-03-01T22:45:00+00:00", "end_at": "2027-03-01T23:45:00+00:00"},
        {**e, "start_at": "2027-03-01T23:15:00+00:00", "end_at": "2027-03-02T00:15:00+00:00"},
        {**e, "all_day": True, "start_at": "2027-03-02T23:00:00+00:00", "end_at": "2027-03-03T23:00:00+00:00"}], now)
    assert [(d["label"], [(x["time"], x["until"]) for x in d["events"]]) for d in out] == [
        ("Heute", [("19:00", "2.3."), ("23:45", "00:45")]), ("Morgen", [("00:15", "01:15")]),
        ("Mittwoch, 3. März", [("", "")])]
