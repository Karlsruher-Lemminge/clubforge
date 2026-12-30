-- Feinschliff am Thema „triathlon“ für die Bilder der Webseite (scripts/site-bilder.sh). Nur für Wegwerf-Stacks.
\set ON_ERROR_STOP 1
BEGIN;
-- Feste IDs wie stableId in der App, sonst legt sie offline eine zweite Zeile daneben an
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE FUNCTION pg_temp.fest(VARIADIC teile text[]) RETURNS uuid LANGUAGE sql AS $$
  SELECT encode(set_byte(set_byte(h, 6, get_byte(h, 6) & 15 | 80), 8, get_byte(h, 8) & 63 | 128), 'hex')::uuid
  FROM (SELECT substr(digest(uuid_send('6f2b8d0e-3c1a-4e57-9a51-0c1f0b7d2a10') || convert_to(array_to_string(teile, '/'), 'UTF8'), 'sha1'), 1, 16) AS h) x $$;
CREATE TEMP TABLE wer AS SELECT
  (SELECT member_id FROM member_email WHERE email_normalized = 'tom.trainer@example.org') AS tom,
  (SELECT member_id FROM member_email WHERE email_normalized = 'mia.mitglied@example.org') AS mia,
  (SELECT member_id FROM member_email WHERE email_normalized = 'ada.admin@example.org') AS ada;
CREATE TEMP TABLE termin AS SELECT DISTINCT ON (e.title) e.title, e.id AS event_id, o.id FROM occurrence o JOIN event e ON e.id = o.event_id
  WHERE e.title IN ('Koppeltraining Rad + Lauf', 'Treffen Trainerteam', 'Vereinsabend') AND o.start_at > now() + interval '1 day'
    AND o.cancelled_at IS NULL ORDER BY e.title, o.start_at;
CREATE TEMP TABLE umfrage AS SELECT m.id FROM poll p JOIN message m ON m.id = p.id
  WHERE m.body LIKE 'Wohin soll das Trainingslager%' ORDER BY m.created_at DESC LIMIT 1;

-- Koppeltraining: gut gefüllt, Tom dabei; ohne Beschreibung rückt die Karte ins Bild
UPDATE event SET capacity = 16, description = NULL WHERE id = (SELECT event_id FROM termin WHERE title LIKE 'Koppel%');
INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
SELECT pg_temp.fest('commitment', t.id::text, m::text), t.id, m, 'going', m FROM termin t, wer, LATERAL (SELECT tom AS m UNION ALL (
    SELECT g.member_id FROM rudel_membership g JOIN rudel r ON r.id = g.rudel_id
    WHERE r.name = 'Triathlon' AND g.member_listed AND g.member_id <> tom
      AND NOT EXISTS (SELECT 1 FROM commitment c WHERE c.occurrence_id = t.id AND c.member_id = g.member_id)
    ORDER BY md5(g.member_id::text)
    LIMIT greatest(0, 8 - (SELECT count(*) FROM commitment c WHERE c.occurrence_id = t.id AND c.status = 'going' AND c.member_id <> tom)))) x
WHERE t.title LIKE 'Koppel%'
ON CONFLICT (occurrence_id, member_id) DO UPDATE SET status = 'going', waitlist_pos = NULL;
-- Gäste zählen zum Limit: ohne sie sind Koppel- und Schwimmtraining gut gefüllt statt überfüllt
CREATE TEMP TABLE ohne_gaeste AS SELECT o.id FROM occurrence o JOIN event e ON e.id = o.event_id
  WHERE e.title IN ('Koppeltraining Rad + Lauf', 'Schwimmtraining') AND o.end_at > now();
DELETE FROM commitment_guest WHERE occurrence_id IN (SELECT id FROM ohne_gaeste);
UPDATE occurrence_stats SET guests = 0 WHERE id IN (SELECT id FROM ohne_gaeste);
-- Erinnerung auch per Mail, sonst meldet der Termin, dass Push im Aufnahme-Browser aus ist
INSERT INTO notification_pref (id, member_id, event_type, mail) SELECT pg_temp.fest('notification_pref', tom::text, 'reminder'), tom, 'reminder', true FROM wer
ON CONFLICT (member_id, event_type) DO UPDATE SET mail = true;
-- Videotreffen des Trainerteams
UPDATE event SET location = NULL, place_id = NULL, description = 'Wir gehen Hallenzeiten, Vertretungen und Material für das Frühjahr durch.',
  meeting = '{"url":"https://meet.google.com/abc-defg-hij","phone":"+49 30 1234567","pin":"123 456 789#"}' WHERE title = 'Treffen Trainerteam';
INSERT INTO commitment (id, occurrence_id, member_id, status, set_by)
SELECT pg_temp.fest('commitment', t.id::text, g.member_id::text), t.id, g.member_id, 'going', g.member_id FROM termin t, wer, rudel_membership g JOIN rudel r ON r.id = g.rudel_id
WHERE t.title = 'Treffen Trainerteam' AND r.name = 'Trainer:innen' AND g.member_listed AND g.member_id <> tom
ORDER BY md5(g.member_id::text) LIMIT 8 ON CONFLICT (occurrence_id, member_id) DO NOTHING;
UPDATE occurrence_stats s SET going = (SELECT count(*) FROM commitment c WHERE c.occurrence_id = s.id AND c.status = 'going'),
  waitlist = (SELECT count(*) FROM commitment c WHERE c.occurrence_id = s.id AND c.status = 'waitlist')
WHERE id IN (SELECT id FROM termin);
UPDATE event SET rsvp_deadline_min = 0 WHERE title = 'Schwimmtraining';

-- Verwaltung: nichts Unfertiges in „Zu erledigen“, kein Zwang zum zweiten Schritt während der Aufnahme
UPDATE member SET is_club_admin = true WHERE id = (SELECT author_id FROM message, wer WHERE author_id NOT IN (tom, mia, ada) ORDER BY md5(author_id::text) LIMIT 1);
INSERT INTO second_factor_grace (member_id, due_at) SELECT id, now() + interval '10 years' FROM member WHERE is_club_admin ON CONFLICT DO NOTHING;
INSERT INTO club_setting (id, key, value) VALUES (gen_random_uuid(), 'legal', '{"address":"Vereinsweg 7, 76000 Musterstadt","contact":"datenschutz@example.org","hosting":"Beispiel-Hosting, Deutschland"}')
ON CONFLICT (key) DO UPDATE SET value = excluded.value;
DELETE FROM news_post WHERE title = 'Trainingslager im Frühjahr' AND NOT published;

-- Umfrage von eben, noch offen
UPDATE message SET created_at = now() - interval '9 minutes' WHERE id IN (SELECT id FROM umfrage);
UPDATE poll SET closed_at = NULL, deadline = date_trunc('day', now() + interval '6 days') + interval '17 hours' WHERE id IN (SELECT id FROM umfrage);
-- Chats: Uhrzeiten am Tag statt nachts
UPDATE message SET created_at = created_at - interval '10 hours' WHERE conversation_id IN (SELECT id FROM conversation
  WHERE last_message_at > now() - interval '3 days' AND extract(hour FROM last_message_at AT TIME ZONE 'Europe/Berlin') < 7);
UPDATE message SET body = 'Lange Runde fällt morgen aus: Weihnachtspause – schöne Feiertage!' WHERE body LIKE 'Lange Runde fällt heute aus: Weihnachtspause%';
UPDATE conversation c SET last_message_at = (SELECT max(created_at) FROM message WHERE conversation_id = c.id)
WHERE last_message_at > now() - interval '4 days' OR kind = 'channel';
-- Alles gelesen bis auf drei Unterhaltungen von Tom
INSERT INTO conversation_participant (id, conversation_id, member_id, last_read_at)
SELECT pg_temp.fest('conversation_participant', c.id::text, m::text), c.id, m, now() FROM wer, LATERAL (VALUES (tom), (mia), (ada)) p(m), conversation c
WHERE c.kind = 'event' AND c.last_message_at > now() - interval '4 days' ON CONFLICT (conversation_id, member_id) DO NOTHING;
UPDATE conversation_participant p SET last_read_at = now() + interval '1 day' FROM wer WHERE p.member_id IN (tom, mia, ada);
UPDATE conversation_participant p SET last_read_at = c.last_message_at - interval '1 second' FROM conversation c, wer
WHERE c.id = p.conversation_id AND p.member_id = tom AND (c.subject = 'Fahrgemeinschaft zum Schwimmen'
  OR (c.kind = 'event' AND c.occurrence_id = (SELECT id FROM termin WHERE title = 'Vereinsabend'))
  OR (c.kind = 'dm' AND c.subject IS NULL AND c.participant_ids @> jsonb_build_array(tom, ada) AND jsonb_array_length(c.participant_ids) = 2));
COMMIT;
SELECT t.title, o.start_at, s.going FROM termin t JOIN occurrence o USING (id) JOIN occurrence_stats s USING (id);
