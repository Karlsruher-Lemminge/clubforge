"""iCal-Abo (SPEC.md F-CAL-01, Prüfschritt 7 aus SPEC.md § 13)."""

from icalendar import Calendar
from sqlalchemy import text

from .conftest import PERSONAS, token_for
from .test_commands import commit, make_occurrence


def _feed_path(url: str) -> str:
    return "/api/v1/ical/" + url.rsplit("/", 1)[1]


def _uids(body: bytes) -> dict[str, object]:
    return {str(e["uid"]).split("@")[0]: e for e in Calendar.from_ical(body).walk("VEVENT")}


def test_feed_mine_cancelled_etag_and_rotation(owner, client):
    mia = PERSONAS["mia"]
    t = token_for(mia)
    auth = {"Authorization": f"Bearer {t}"}
    oid = make_occurrence(owner, None, [mia])
    assert commit(client, t, oid, "going").status_code == 202

    # Scope explizit: Ein Rotieren ohne Body übernimmt den alten, und die DB überlebt Testläufe
    tok = client.post("/api/v1/me/ical-token", json={"mode": "mine"}, headers=auth).json()
    assert tok["scope"]["mode"] == "mine" and tok["webcal_url"].startswith("webcal://")
    assert client.get("/api/v1/me/ical-token", headers=auth).json()["url"] == tok["url"]

    r = client.get(_feed_path(tok["url"]))
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/calendar")
    ev = _uids(r.content)[str(oid)]
    assert str(ev["status"]) == "CONFIRMED" and "/termin/" in str(ev["description"])
    assert client.get(_feed_path(tok["url"]), headers={"If-None-Match": r.headers["etag"]}).status_code == 304

    with owner.begin() as c:
        c.execute(text("UPDATE occurrence SET cancelled_at = now(), cancel_reason = 'Bad gesperrt' WHERE id = :o"),
                  {"o": oid})
    ev = _uids(client.get(_feed_path(tok["url"])).content)[str(oid)]
    assert str(ev["status"]) == "CANCELLED" and str(ev["summary"]).startswith("ABGESAGT: ")
    assert "Bad gesperrt" in str(ev["summary"])

    new = client.post("/api/v1/me/ical-token", headers=auth).json()
    assert new["url"] != tok["url"] and new["scope"]["mode"] == "mine"  # Rotieren behält den Scope
    assert client.get(_feed_path(tok["url"])).status_code == 404  # alter Link sofort ungültig (AK5)
    assert client.get(_feed_path(new["url"])).status_code == 200


def test_feed_all_respects_visibility_and_prefix(owner, client):
    mia = PERSONAS["mia"]
    with owner.connect() as c:
        outsider = c.execute(text("""SELECT id FROM member m WHERE status = 'active' AND NOT EXISTS (
            SELECT 1 FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
            WHERE rm.member_id = m.id AND r.slug = 'schwimmen') ORDER BY id LIMIT 1""")).scalar_one()
    oid = make_occurrence(owner, None, [mia])  # Rudel-Termin „Schwimmen“
    tm = token_for(mia)
    assert commit(client, tm, oid, "maybe").status_code == 202

    def feed(member, token):
        url = client.post("/api/v1/me/ical-token", json={"mode": "all"},
                          headers={"Authorization": f"Bearer {token}"}).json()["url"]
        return _uids(client.get(_feed_path(url)).content)

    mine = feed(mia, tm)
    assert str(mine[str(oid)]["summary"]).startswith("? ")
    assert str(oid) not in feed(outsider, token_for(outsider))  # RLS gilt auch im Feed


def test_feed_invalid_after_exit(owner, client):
    with owner.connect() as c:
        m = c.execute(text("SELECT id FROM member WHERE status = 'active' ORDER BY id DESC LIMIT 1")).scalar_one()
    url = client.post("/api/v1/me/ical-token", headers={"Authorization": f"Bearer {token_for(m)}"}).json()["url"]
    assert client.get(_feed_path(url)).status_code == 200
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": m})
    try:
        assert client.get(_feed_path(url)).status_code == 404
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": m})


def test_unknown_feed_is_plain_text_404(client):
    r = client.get("/api/v1/ical/gibt-es-nicht.ics")
    assert r.status_code == 404
    assert r.headers["content-type"].startswith("text/plain")  # ein Mensch im Browser liest einen Satz, kein JSON
    assert "Kalender-Abo" in r.text
