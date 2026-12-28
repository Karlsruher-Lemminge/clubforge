"""Inhalt und Aussehen der Mails (mail_look.py, mail_content.py): Kalenderblatt mit alter und neuer Zeit, Absage,
Nachrücken, Erwähnung, „Wichtig“, Konto, Wochenübersicht, Farben und Logo. Alles in einer Transaktion, die am Ende
zurückgenommen wird; verschickt wird nichts."""

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge import club_config, digest, mail, mail_content, mail_look, notify_recipients
from clubforge.config import settings
from clubforge.ids import uuid7

from .conftest import PERSONAS

MIA, TOM, PIA = PERSONAS["mia"], PERSONAS["tom"], PERSONAS["pia"]
START = datetime(2027, 1, 7, 18, 0, tzinfo=UTC)  # Do 7. Januar, 19:00 in Berlin


@pytest.fixture
def conn(owner):
    with owner.connect() as c:
        tx = c.begin()
        try:
            yield c
        finally:
            tx.rollback()


@pytest.fixture
def occ(conn) -> UUID:
    """Ein Termin, für den Mia zugesagt hat, mit festem Titel, Tag und Ort."""
    oid = conn.execute(text("""SELECT c.occurrence_id FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id
                               JOIN event e ON e.id = o.event_id
                               WHERE c.member_id = :m AND c.status = 'going' AND o.cancelled_at IS NULL
                                 AND e.deleted_at IS NULL AND e.meeting IS NULL AND o.start_at > now()
                               ORDER BY o.start_at LIMIT 1"""), {"m": MIA}).scalar_one()
    conn.execute(text("""UPDATE occurrence SET start_at = :s, end_at = :e, title_override = 'Intervalle <am> Turm',
                           location_override = 'Parkplatz Nord' WHERE id = :o"""),
                 {"s": START, "e": START + timedelta(hours=1), "o": oid})
    return oid


def job(rule: str, url: str, member: UUID = MIA, **kw) -> SimpleNamespace:
    base = {"title": "Titel", "body": None, "details": None, "message_id": None, "created_at": START}
    return SimpleNamespace(rule_key=rule, target_url=url, member_id=member, **(base | kw))


def build(conn, d, locale=None):
    content = mail_content.compose(conn, d, locale)
    m = mail.build_mail(to="x@example.org", member_id=d.member_id, rule_key=d.rule_key, title=d.title, body=d.body,
                        target_url=d.target_url, locale=locale, content=content)
    return m["Subject"], m.get_body(("html",)).get_content(), m.get_body(("plain",)).get_content()


def test_changed_shows_old_and_new(conn, occ):
    old = {"start": (START - timedelta(hours=1)).isoformat(), "place": "Stadion"}
    subject, html, plain = build(conn, job("occurrence_changed", f"/events/{occ}", details={"old": old}))
    assert subject == "Geändert: Intervalle <am> Turm, Do 7. Januar, 19:00"
    assert "Neue Zeit und neuer Ort" in html and "<s>18:00</s>" in html and "<s>Stadion</s>" in html
    assert "Intervalle &lt;am&gt; Turm" in html and "<am>" not in html
    assert "19:00 Uhr (bisher 18:00)" in plain and "Parkplatz Nord (bisher Stadion)" in plain
    assert "Deine Zusage gilt weiter" in plain and "Termin ansehen: " in plain
    # anderer Tag: beide Tage stehen da; der Ort ist gleich geblieben und nicht durchgestrichen
    old = {"start": (START - timedelta(days=1)).isoformat()}
    _, html, plain = build(conn, job("occurrence_changed", f"/events/{occ}", details={"old": old}))
    assert "Do 7. Januar, 19:00 Uhr (bisher Mi 6. Januar, 19:00)" in plain and html.count("<s>") == 1
    # ohne alten Stand (Auftrag von vor 0.9.0): nur der neue
    subject, html, plain = build(conn, job("occurrence_changed", f"/events/{occ}", title="Termin geändert"))
    assert "<s>" not in html and "Termin geändert" in html and "19:00 Uhr" in plain


def test_changed_in_english(conn, occ):
    old = {"start": (START - timedelta(hours=1)).isoformat()}
    subject, _, plain = build(conn, job("occurrence_changed", f"/events/{occ}", details={"old": old}), "en")
    assert subject == "Changed: Intervalle <am> Turm, Thu 7 January, 19:00"
    assert "19:00 (was 18:00)" in plain and "View event: " in plain and "Uhr" not in plain


def test_old_values_come_from_the_event_payload():
    time = [["2027-01-07T17:00:00+00:00", "x"], ["2027-01-07T18:00:00+00:00", "y"]]
    changed = {"fields": ["time", "location"], "changes": {"time": time, "location": ["Stadion", None]}}
    assert notify_recipients._old_values("OccurrenceChanged", changed, None) == {"start": time[0][0],
                                                                                 "place": "Stadion"}
    assert notify_recipients._old_values("OccurrenceRescheduled", {"old": time[0]}, None) == {"start": time[0][0]}
    assert notify_recipients._old_values("OccurrenceRescheduled", {"old": None}, None) == {}


def test_cancelled_names_reason_and_ride(conn, occ):
    conn.execute(text("UPDATE occurrence SET cancelled_at = now(), cancel_reason = 'Glatteis' WHERE id = :o"),
                 {"o": occ})
    d = job("occurrence_cancelled", f"/events/{occ}")
    subject, html, plain = build(conn, d)
    assert subject == "Fällt aus: Intervalle <am> Turm, Do 7. Januar"
    assert "line-through" in html and "Grund: Glatteis" in plain and "Mitfahrt" not in plain
    conn.execute(text("DELETE FROM ride WHERE occurrence_id = :o AND driver_id = :m"), {"o": occ, "m": MIA})
    conn.execute(text("""INSERT INTO ride (id, occurrence_id, driver_id, depart_at, meeting_point, seats)
                         VALUES (:i, :o, :m, :s, 'Marktplatz', 2)"""), {"i": uuid7(), "o": occ, "m": MIA, "s": START})
    assert "Auch deine Mitfahrt ist abgesagt" in build(conn, d)[2]


def test_promoted_names_day_time_and_place(conn, occ):
    subject, _, plain = build(conn, job("waitlist_promoted", f"/events/{occ}"))
    assert subject == "Du bist dabei: Intervalle <am> Turm, Do 7. Januar"
    assert "Do 7. Januar" in plain and "19:00 Uhr, Parkplatz Nord" in plain and "rückt die nächste Person nach" in plain


def test_other_rules_do_not_repeat_title_and_time(conn, occ):
    when = notify_recipients.fmt_when(START)
    d = job("carpool_cancelled", f"/events/{occ}", title="Fahrt abgesagt",
            body=f"Intervalle <am> Turm, {when}: Tom fährt nicht")
    subject, _, plain = build(conn, d)
    assert subject == "Fahrt abgesagt: Intervalle <am> Turm, Do 7. Januar"
    assert "\nTom fährt nicht" in plain and when not in plain
    d = job("helpers_missing", f"/events/{occ}", title="2 Personen fehlen noch: Intervalle <am> Turm", body=when)
    subject, _, plain = build(conn, d)
    assert subject.startswith("2 Personen fehlen noch: Intervalle") and when not in plain


def test_no_details_of_an_event_the_person_cannot_see(conn, occ):
    """Zwischen Anlegen und Versand ausgetreten oder Termin gelöscht: nur, was im Auftrag steht."""
    conn.execute(text("UPDATE event SET deleted_at = now() WHERE id = (SELECT event_id FROM occurrence WHERE id = :o)"),
                 {"o": occ})
    d = job("commitment_rejected", f"/events/{occ}", title="Zusage hat nicht geklappt", body="Nicht übernommen.")
    assert mail_content.compose(conn, d, None) is None
    subject, html, _ = build(conn, d)
    assert subject == "Zusage hat nicht geklappt: Nicht übernommen." and "Parkplatz" not in html
    hidden = conn.execute(text("""SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
                                  WHERE e.deleted_at IS NULL AND NOT o.aud_club AND NOT EXISTS (
                                    SELECT 1 FROM event_rudel er JOIN rudel_membership rm ON rm.rudel_id = er.rudel_id
                                    WHERE er.event_id = e.id AND rm.member_id = :m)
                                  ORDER BY o.id"""), {"m": MIA}).scalars().all()
    conn.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(MIA)})
    seen = set(conn.execute(text("SELECT cf_visible_occurrence_ids()")).scalars())
    gone = [o for o in hidden if o not in seen]
    assert gone, "Der Seed hat keinen Termin, den Mia nicht sieht"
    assert mail_content.compose(conn, job("occurrence_changed", f"/events/{gone[0]}"), None) is None


def test_mention_shows_who_where_and_what(conn):
    m = conn.execute(text("""SELECT m.id, c.id AS conv, r.name, a.display_name AS author
                             FROM message m JOIN conversation c ON c.id = m.conversation_id
                             JOIN rudel r ON r.id = c.rudel_id JOIN member a ON a.id = m.author_id
                             WHERE c.kind = 'channel' AND m.author_id = :t LIMIT 1"""), {"t": TOM}).one()
    d = job("mention", f"/chats/{m.conv}", title=f"{m.author} hat dich erwähnt", body="@Mia <b>kommst</b> du?",
            message_id=m.id, details={"reply": False})
    subject, html, plain = build(conn, d)
    assert subject == f"{m.author} hat dich in „{m.name}“ erwähnt"
    assert "&lt;b&gt;kommst" in html and "Im Chat antworten: " in plain and f"in {m.name}, " in plain
    d.details = {"reply": True}
    assert build(conn, d)[0] == f"{m.author} hat dir in „{m.name}“ geantwortet"
    # Unterhaltung mit Frist: kein Text in der Mail
    d.body = None
    assert "Der Text steht nur in der App" in build(conn, d)[2]


def test_important_news_keeps_its_formatting(conn):
    nid = uuid7()
    body = "**Dienstag:** Halle Süd\n\n- eins\n- zwei\n\n<script>alert(1)</script>"
    conn.execute(text("""INSERT INTO news_post (id, author_id, title, body, audience, important, published,
                                                published_at)
                         VALUES (:i, :t, 'Halle gesperrt', :b, 'club', true, true, :s)"""),
                 {"i": nid, "t": TOM, "b": body, "s": START})
    d = job("news_important", f"/news/{nid}", title="Wichtig: Halle gesperrt", body="x")
    subject, html, plain = build(conn, d)
    assert subject == "Wichtig: Halle gesperrt" and "<strong>Dienstag:</strong>" in html and "<li>eins</li>" in html
    assert "<script>" not in html and "**" not in plain and "7. Januar" in plain
    assert "abbestellen" not in html and "auch wenn Mails sonst aus sind" in plain  # kommt immer


def test_account_mail_asks_was_it_you(conn):
    d = job("identity_changed", "/profile/sign-in", title="Neuer Anmeldeweg verknüpft",
            body="„Muster“ gehört jetzt zu deinem Konto. Warst du das nicht? Dann sag dem Verein Bescheid.",
            details={"subject": "Muster ist jetzt mit deinem Konto verknüpft", "heading": "Du kannst dich …"})
    subject, html, plain = build(conn, d)
    assert subject == "Muster ist jetzt mit deinem Konto verknüpft"
    assert "<strong>Warst du das nicht?</strong><br>Dann sag" in html and "Das war am 7. Januar um 19:00 Uhr." in plain
    assert "Anmeldewege prüfen: " in plain


def test_login_mail_shows_the_code_first():
    m = mail.build_login_mail(to="x@example.org", url=settings.public_url + "/x?t=1", code="482913")
    assert m["Subject"] == "482 913 ist dein Code" and m["List-Unsubscribe"] is None
    assert "Code: 482913\n" in m.get_body(("plain",)).get_content().replace("\r\n", "\n")
    assert mail.build_login_mail(to="x@example.org", url="u", code="482913", locale="en")["Subject"] == (
        "482 913 is your code")


def test_logo_travels_inside_the_mail():
    m = mail.build_notice_mail(to="x@example.org", title="t", body="b")
    html = m.get_body(("html",)).get_content()
    logo = next(p for p in m.walk() if p.get_content_type() == "image/png")
    assert logo["Content-ID"] == f"<{mail_look.LOGO_CID}>" and logo.get_content().startswith(b"\x89PNG")
    assert f'src="cid:{mail_look.LOGO_CID}"' in html and 'src="http' not in html and "url(" not in html
    assert len(logo.get_content()) < 60_000


@pytest.mark.parametrize("primary", ["#ffc52e", "#0f4c5c", "#8c1c2e", "#ffffff", "#000000", "#f26a1b", "#777777"])
def test_club_colours_stay_readable(primary):
    style = mail_look.look({"brand": {"name": "Radtreff Beispiel", "primary": primary}})
    assert style.club == "Radtreff Beispiel"
    if primary not in ("#777777", "#f26a1b"):  # etwas abgedunkelt, damit Weiß darauf lesbar ist
        assert style.bar == primary
    for ground, ink in ((style.bar, style.on_bar), (style.button, style.on_button), (style.dark, style.on_dark)):
        assert mail_look.contrast(ground, ink) >= 4.5
    assert mail_look.contrast(style.button, mail_look.CARD) >= 3
    assert mail_look.contrast(style.dark, mail_look.CARD_DARK) >= 3


def test_footer_links_the_legal_pages():
    cfg = {"legal": {"imprint_url": "https://verein.example/impressum"}}
    assert mail_look.look(cfg).imprint_url == "https://verein.example/impressum"
    assert mail_look.look({}).privacy_url.endswith("/privacy") or settings.legal_privacy_url


def test_digest_subject_says_what_is_missing():
    up = [{"open": False}, {"open": True}, {"open": False, "off": True}]
    assert digest.title_for("weekly", {"upcoming": up}) == "Deine Woche: 2 Termine, 1 Antwort fehlt"
    assert digest.title_for("weekly", {"unread": [{}], "news": [{}, {}]}) == (
        "Deine Woche: 2 Neuigkeiten, ungelesene Nachrichten")
    assert digest.title_for("daily", {"upcoming": [{}] * digest.LIMIT}) == "Deine Übersicht: 10+ Termine"
    assert digest.title_for("weekly", {"upcoming": up}, "en") == "Your week: 2 events, 1 answer missing"
    assert digest.heading_for("weekly", datetime(2027, 1, 4, 6, tzinfo=UTC)) == "Deine Woche, 4. bis 10. Januar"
    assert digest.heading_for("weekly", datetime(2027, 1, 25, 6, tzinfo=UTC)) == "Deine Woche, 25. bis 31. Januar"
    assert digest.heading_for("weekly", datetime(2027, 3, 29, 5, tzinfo=UTC)) == "Deine Woche, 29. März bis 4. April"
    assert digest.heading_for("daily", datetime(2027, 1, 5, 6, tzinfo=UTC)) == "Deine Übersicht, Di 5. Januar"


def test_digests_go_out_over_an_hour():
    offsets = [digest.send_offset(uuid7()) for _ in range(600)]
    assert min(offsets) >= timedelta(0) and max(offsets) < digest.SPREAD
    assert max(offsets.count(o) for o in set(offsets)) < 40 and len(set(offsets)) > 50
    assert digest.send_offset(MIA) == digest.send_offset(MIA)


def test_digest_mail_with_tiles_and_old_jobs():
    item = {"title": "Lauftreff", "when": "alt", "url": "/events/x", "status": "Dabei", "going": True, "open": False,
            "at": START.isoformat(), "place": "Marktplatz"}
    m = mail.build_digest_mail(to="x@example.org", member_id=MIA, title="Deine Woche: 1 Termin", freq="weekly",
                               heading="Deine Woche, 4. bis 10. Januar", sections={"upcoming": [item]})
    plain = m.get_body(("plain",)).get_content()
    assert "- Lauftreff (Dabei)" in plain and "Do 7. Januar, 19:00 Uhr, Marktplatz" in plain
    assert "montags zwischen 7 und 8 Uhr" in plain and "Einstellungen ändern" in plain
    old = {k: item[k] for k in ("title", "when", "url", "status", "open")}
    m = mail.build_digest_mail(to="x@example.org", member_id=MIA, title="Alt", sections={"upcoming": [old]})
    assert "  alt" in m.get_body(("plain",)).get_content()


def test_button_uses_the_word_of_the_club(monkeypatch):
    cfg = {"terms": {"event": {"one": "Training", "other": "Trainings", "gender": "n"}}}
    monkeypatch.setattr(club_config, "cached", lambda *_: cfg)
    assert mail._button("/events/x", None) == "Training ansehen"
    assert mail._why("occurrence_cancelled", None) == "Diese Mail kommt, wenn ein Training mit deiner Antwort ausfällt."


def test_long_subjects_end_at_a_word():
    assert mail_look.one_line("eins zwei\r\ndrei", 40) == "eins zwei drei"
    assert mail_look.one_line("Intervalle am Turm und noch mehr", 20) == "Intervalle am Turm…"
