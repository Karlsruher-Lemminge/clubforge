"""Härtung der Datenbank aus dem Review (Migration 0043): Spaltenrechte auf `member`, Schreib-Policies, Meldungen,
Serien-Split und Glocke gelöschter Nachrichten. Alles in Transaktionen, die am Ende zurückgerollt werden."""

from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from clubforge.ids import uuid7

from .conftest import PERSONAS

ADA, MIA, TOM, PIA = PERSONAS["ada"], PERSONAS["mia"], PERSONAS["tom"], PERSONAS["pia"]


def _as(c, m: UUID) -> None:
    c.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(m)})


def _denied(api_engine, who: UUID, sql: str, **params) -> bool:
    """True, wenn die Anweisung als `who` scheitert oder keine Zeile trifft."""
    with api_engine.connect() as c:
        _as(c, who)
        try:
            n = c.execute(text(sql), params).rowcount
        except DBAPIError:
            n = 0
        c.rollback()
    return n == 0


def test_member_private_columns_only_for_self_and_admins(api_engine):
    with api_engine.begin() as c:
        _as(c, MIA)
        assert c.execute(text("SELECT display_name, status, app_blocked_at FROM member WHERE id = :m"),
                         {"m": TOM}).first()
    for col in ("email", "zitadel_sub", "app_blocked_reason", "idp_email", "external_id"):
        with pytest.raises(DBAPIError, match="permission denied"), api_engine.begin() as c:
            _as(c, MIA)
            c.execute(text(f"SELECT {col} FROM member WHERE id = :m"), {"m": TOM})
    with api_engine.begin() as c:
        _as(c, MIA)
        assert {r.id for r in c.execute(text("SELECT id FROM cf_member_private()"))} == {MIA}
        _as(c, ADA)
        rows = {r.id: r.email for r in c.execute(text("SELECT id, email FROM cf_member_private(:i)"),
                                                 {"i": [MIA, TOM]})}
        assert set(rows) == {MIA, TOM} and all(rows.values())
    with api_engine.begin() as c:  # ohne Kontext (Anmeldung) nichts
        assert c.execute(text("SELECT count(*) FROM cf_member_private()")).scalar() == 0


def test_api_writes_only_allowed_member_columns(api_engine):
    assert _denied(api_engine, ADA, "UPDATE member SET email = 'x@example.org' WHERE id = :m", m=MIA)
    assert _denied(api_engine, ADA, "UPDATE member SET status = 'inactive' WHERE id = :m", m=MIA)
    assert _denied(api_engine, ADA, "DELETE FROM member WHERE id = :m", m=MIA)
    assert not _denied(api_engine, MIA, "UPDATE member SET display_name = display_name WHERE id = :m", m=MIA)


def test_membership_policies(api_engine, owner):
    with owner.connect() as c:
        private = c.execute(text("""SELECT r.id FROM rudel r WHERE r.kind = 'normal' AND NOT EXISTS (
                                      SELECT 1 FROM rudel_membership m WHERE m.rudel_id = r.id AND m.member_id = :m)
                                    ORDER BY r.id LIMIT 1"""), {"m": MIA}).scalar_one()
        own = c.execute(text("""SELECT rudel_id FROM rudel_membership WHERE member_id = :m AND role = 'member'
                                ORDER BY rudel_id LIMIT 1"""), {"m": MIA}).scalar_one()
    insert = """INSERT INTO rudel_membership (id, rudel_id, member_id, role)
                VALUES (gen_random_uuid(), :r, :m, :role)"""
    # sich selbst als Admin eintragen oder befördern geht nicht, nur Admins dürfen das
    assert _denied(api_engine, MIA, insert, r=private, m=MIA, role="admin")
    assert _denied(api_engine, MIA, insert, r=private, m=TOM, role="member")
    assert _denied(api_engine, MIA, "UPDATE rudel_membership SET role = 'admin' WHERE rudel_id = :r AND member_id = :m",
                   r=own, m=MIA)
    assert not _denied(api_engine, MIA, "UPDATE rudel_membership SET hidden = hidden WHERE rudel_id = :r "
                                        "AND member_id = :m", r=own, m=MIA)
    # Mitgliedschaften anderer entfernen nur Admins
    assert _denied(api_engine, MIA, "DELETE FROM rudel_membership WHERE rudel_id = :r AND member_id <> :m",
                   r=own, m=MIA)
    # Stammdaten und Rollen nur Vereins-Admins
    assert _denied(api_engine, MIA, "UPDATE department SET name = name")
    assert _denied(api_engine, MIA, "UPDATE place SET name = name")
    assert _denied(api_engine, MIA, "INSERT INTO member_role (id, member_id, club_role_id) "
                                    "SELECT gen_random_uuid(), :m, id FROM club_role LIMIT 1", m=MIA)
    assert not _denied(api_engine, ADA, "UPDATE department SET name = name")


def test_message_insert_needs_the_conversation(api_engine, owner):
    with owner.connect() as c:
        foreign = c.execute(text("""SELECT id FROM conversation WHERE kind = 'dm' AND NOT participant_ids ? :m
                                    ORDER BY id LIMIT 1"""), {"m": str(MIA)}).scalar_one()
    assert _denied(api_engine, MIA, "INSERT INTO message (id, conversation_id, author_id, body) "
                                    "VALUES (:id, :c, :m, 'x')", id=uuid7(), c=foreign, m=MIA)


def test_report_rows_only_for_reviewers(api_engine, owner):
    with owner.connect() as c:
        rep = c.execute(text("SELECT id, reporter_id FROM report ORDER BY id LIMIT 1")).one()
    with api_engine.begin() as c:
        _as(c, rep.reporter_id)
        if rep.reporter_id != ADA:  # wer nicht prüft, sieht die eigene Meldung nicht per RLS (nur Stream `me`)
            assert not c.execute(text("SELECT 1 FROM report WHERE id = :r"), {"r": rep.id}).first()
        own, _ = c.execute(text("SELECT own, recent FROM cf_my_report_info(:r)"), {"r": rep.id}).one()
        assert own
    # Prüfende ändern nur die Entscheidung, nie Ziel oder Bereich
    for sql in ("UPDATE report SET target_id = gen_random_uuid() WHERE id = :r",
                "UPDATE report SET scope = 'club', rudel_id = NULL WHERE id = :r",
                "UPDATE report SET snapshot = '{}' WHERE id = :r"):
        with pytest.raises(DBAPIError, match="permission denied"), api_engine.begin() as c:
            _as(c, ADA)
            c.execute(text(sql), {"r": rep.id})


def test_split_moves_event_audience(owner):
    """A3: Wechselt ein Einzeltermin das Event (Teilen der Serie), tragen beide Event-Zeilen die Zusagen richtig."""
    with owner.connect() as c:
        tx = c.begin()
        o = c.execute(text("""SELECT o.id, o.event_id, c.member_id FROM occurrence o
                              JOIN commitment c ON c.occurrence_id = o.id
                              JOIN event e ON e.id = o.event_id AND e.deleted_at IS NULL
                              WHERE (SELECT count(*) FROM commitment x JOIN occurrence y ON y.id = x.occurrence_id
                                     WHERE y.event_id = o.event_id AND x.member_id = c.member_id) = 1
                                -- sonst bleibt die Person zu Recht in der alten Serie
                                -- (aud_always: Fahrten, Verantwortung)
                                AND NOT EXISTS (SELECT 1 FROM occurrence_responsible r JOIN occurrence y
                                                ON y.id = r.occurrence_id
                                                WHERE y.event_id = o.event_id AND r.member_id = c.member_id)
                                AND NOT EXISTS (SELECT 1 FROM ride r JOIN occurrence y ON y.id = r.occurrence_id
                                                LEFT JOIN ride_passenger p ON p.ride_id = r.id
                                                WHERE y.event_id = o.event_id
                                                  AND c.member_id IN (r.driver_id, p.member_id))
                              ORDER BY o.id LIMIT 1""")).one()
        new = uuid7()
        c.execute(text("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by, tzid)
                          SELECT :n, title, local_start, duration_min, visibility, created_by, tzid
                          FROM event WHERE id = :e"""), {"n": new, "e": o.event_id})
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) SELECT gen_random_uuid(), :n, rudel_id "
                       "FROM event_rudel WHERE event_id = :e"), {"n": new, "e": o.event_id})
        c.execute(text("UPDATE occurrence SET event_id = :n WHERE id = :o"), {"n": new, "o": o.id})

        def always(e):
            return c.execute(text("SELECT aud_always FROM event WHERE id = :e"), {"e": e}).scalar()

        assert str(o.member_id) in always(new)
        assert str(o.member_id) not in always(o.event_id)
        tx.rollback()


def test_deleted_message_leaves_no_text_in_the_bell(owner):
    """E2: Weich gelöschte Nachricht → Glocke und Zustellaufträge ohne Text, offene Aufträge verworfen."""
    with owner.connect() as c:
        tx = c.begin()
        msg = c.execute(text("""SELECT id, conversation_id FROM message WHERE deleted_at IS NULL AND body <> ''
                                ORDER BY id LIMIT 1""")).one()
        kind = c.execute(text("SELECT type FROM notification ORDER BY id LIMIT 1")).scalar_one()
        nid, did = uuid7(), uuid7()
        c.execute(text("""INSERT INTO notification (id, member_id, type, title, body, message_id)
                          VALUES (:id, :m, :t, 'Pytest', 'Geheimer Text', :msg)"""),
                  {"id": nid, "m": MIA, "t": kind, "msg": msg.id})
        c.execute(text("""INSERT INTO notification_delivery (id, member_id, rule_key, channel, title, body, message_id,
                                                             not_before)
                          VALUES (:id, :m, 'pytest', 'mail', 'Pytest', 'Geheimer Text', :msg,
                                  now() + interval '1 hour')"""), {"id": did, "m": MIA, "msg": msg.id})
        c.execute(text("UPDATE message SET deleted_at = now(), deleted_body = body, body = '' WHERE id = :m"),
                  {"m": msg.id})
        assert c.execute(text("SELECT body FROM notification WHERE id = :i"), {"i": nid}).scalar() is None
        d = c.execute(text("SELECT body, status, reason FROM notification_delivery WHERE id = :i"), {"i": did}).one()
        assert (d.body, d.status, d.reason) == (None, "suppressed", "message_deleted")
        tx.rollback()


def test_new_tables_have_narrow_rights(owner):
    with owner.connect() as c:
        def has(role, table, priv):
            return c.execute(text("SELECT has_table_privilege(:r, :t, :p)"),
                             {"r": role, "t": table, "p": priv}).scalar()

        assert has("cf_api", "id_token_use", "INSERT") and has("cf_api", "id_token_use", "DELETE")
        assert not has("cf_worker", "id_token_use", "SELECT") and not has("cf_powersync", "id_token_use", "SELECT")
        assert has("cf_worker", "event_dead_letter", "UPDATE")
        assert not has("cf_api", "event_dead_letter", "SELECT")


def test_display_copies_hide_private_target_rudel(owner):
    """0045: `rudel_ids` von Event und Neuigkeit nennt kein privates Rudel; die Zielgruppe bleibt vollständig."""
    with owner.connect() as c:
        tx = c.begin()
        private = c.execute(text("SELECT id FROM rudel WHERE visibility = 'private' ORDER BY id LIMIT 1")).scalar_one()
        ev = c.execute(text("""SELECT e.id FROM event e WHERE e.visibility = 'rudel' AND e.deleted_at IS NULL
                                 AND NOT EXISTS (SELECT 1 FROM event_rudel x
                                                 WHERE x.event_id = e.id AND x.rudel_id = :p)
                                 AND EXISTS (SELECT 1 FROM event_rudel x JOIN rudel r ON r.id = x.rudel_id
                                             WHERE x.event_id = e.id AND r.visibility <> 'private')
                               ORDER BY e.id LIMIT 1"""), {"p": private}).scalar_one()
        c.execute(text("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (gen_random_uuid(), :e, :p)"),
                  {"e": ev, "p": private})
        row = c.execute(text("SELECT rudel_ids, aud_rudel FROM event WHERE id = :e"), {"e": ev}).one()
        assert str(private) in row.aud_rudel and str(private) not in row.rudel_ids and row.rudel_ids
        # wird das Rudel offen, steht es auch in der Anzeige-Kopie
        c.execute(text("UPDATE rudel SET visibility = 'open' WHERE id = :p"), {"p": private})
        assert str(private) in c.execute(text("SELECT rudel_ids FROM event WHERE id = :e"), {"e": ev}).scalar()
        c.execute(text("UPDATE rudel SET visibility = 'private' WHERE id = :p"), {"p": private})

        post = c.execute(text("""SELECT id FROM news_post WHERE audience = 'rudel' AND published
                                 ORDER BY id LIMIT 1""")).scalar_one()
        c.execute(text("INSERT INTO news_post_rudel (id, news_post_id, rudel_id) VALUES (gen_random_uuid(), :n, :p)"),
                  {"n": post, "p": private})
        row = c.execute(text("SELECT rudel_ids, aud_rudel FROM news_post WHERE id = :n"), {"n": post}).one()
        assert str(private) in row.aud_rudel and str(private) not in row.rudel_ids
        assert c.execute(text("SELECT bool_and(published) FROM news_post_rudel WHERE news_post_id = :n"),
                         {"n": post}).scalar()
        # Entwurf: Verknüpfungen nicht auf den Geräten der Rudel
        c.execute(text("UPDATE news_post SET published = false, published_at = NULL WHERE id = :n"), {"n": post})
        assert not c.execute(text("SELECT bool_or(published) FROM news_post_rudel WHERE news_post_id = :n"),
                             {"n": post}).scalar()
        tx.rollback()


def test_powersync_reads_no_secrets(owner):
    """Was nie im Sync ist, darf der Sync-Dienst auch nicht lesen (Migration 0106)"""
    with owner.connect() as c:
        for t in ("session", "service_token", "command_log", "member_email", "push_subscription", "gcal_config",
                  "notification_delivery", "live_location"):
            q = text("SELECT has_table_privilege('cf_powersync', :t, 'SELECT')")
            assert not c.execute(q, {"t": t}).scalar(), t
