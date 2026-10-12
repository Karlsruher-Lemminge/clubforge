/**
 * Lesende Abfragen auf der lokalen Datenbank. Bildschirme nutzen nur diese (über Domänen-Hooks in der App),
 * nie eigenes SQL (SPEC-v2 § 13.2 Punkt 5).
 */

/** Kommende Termine mit eigener Zusage, Belegung und offenen Commands. */
export const Q_UPCOMING = `
  SELECT o.id, o.start_at, o.end_at, o.cancelled_at, o.cancel_reason,
         coalesce(o.title_override, e.title) AS title, e.location, e.capacity, e.id AS event_id,
         e.visibility, e.rrule,
         c.status AS my_status, c.waitlist_pos AS my_waitlist_pos,
         s.going, s.maybe, s.waitlist,
         (SELECT count(*) FROM pending_command p WHERE p.target_id = o.id) AS pending,
         e.color
  FROM occurrence o
  JOIN event e ON e.id = o.event_id
  LEFT JOIN commitment c ON c.occurrence_id = o.id AND c.member_id = ?1
  LEFT JOIN occurrence_stats s ON s.id = o.id
  WHERE o.end_at >= ?2 AND o.start_at < ?3
  ORDER BY o.start_at
  LIMIT 300`;

export const Q_OCCURRENCE = `
  SELECT o.id, o.start_at, o.end_at, o.cancelled_at, o.cancel_reason,
         coalesce(o.title_override, e.title) AS title, e.description, e.location, e.capacity, e.allow_maybe,
         e.rsvp_deadline_min, e.participants_visibility, e.rrule, e.id AS event_id,
         c.status AS my_status, c.waitlist_pos AS my_waitlist_pos,
         s.going, s.maybe, s.declined, s.waitlist,
         (SELECT count(*) FROM pending_command p WHERE p.target_id = o.id) AS pending,
         (SELECT count(*) FROM event_responsible er WHERE er.event_id = e.id AND er.member_id = ?2) AS i_am_responsible
  FROM occurrence o
  JOIN event e ON e.id = o.event_id
  LEFT JOIN commitment c ON c.occurrence_id = o.id AND c.member_id = ?2
  LEFT JOIN occurrence_stats s ON s.id = o.id
  WHERE o.id = ?1`;

export const Q_PARTICIPANTS = `
  SELECT c.id, c.member_id, c.status, c.waitlist_pos, c.comment, c.set_by,
         m.display_name, m.last_name, m.avatar_color
  FROM commitment c LEFT JOIN member m ON m.id = c.member_id
  WHERE c.occurrence_id = ?1 AND c.status IN ('going', 'maybe', 'waitlist')
  ORDER BY CASE c.status WHEN 'going' THEN 0 WHEN 'maybe' THEN 1 ELSE 2 END, c.waitlist_pos, m.display_name`;

export const Q_MY_RUDEL = `
  SELECT r.id, r.name, r.color, r.icon, r.visibility, cv.id AS conversation_id, cv.last_message_at,
         (SELECT count(*) FROM rudel_membership x WHERE x.rudel_id = r.id) AS members
  FROM rudel r
  JOIN rudel_membership rm ON rm.rudel_id = r.id AND rm.member_id = ?1
  LEFT JOIN conversation cv ON cv.rudel_id = r.id AND cv.kind = 'channel'
  ORDER BY r.kind = 'all_members' DESC, cv.last_message_at DESC`;

export const Q_RUDEL = `SELECT r.*, cv.id AS conversation_id FROM rudel r
  LEFT JOIN conversation cv ON cv.rudel_id = r.id AND cv.kind = 'channel' WHERE r.id = ?1`;

export const Q_MESSAGES = `
  SELECT x.id, x.author_id, x.body, x.created_at, x.edited_at, x.deleted_at, x.moderation_state, x.reply_to_id,
         m.display_name, m.avatar_color,
         (SELECT count(*) FROM pending_command p WHERE p.target_id = x.id) AS pending,
         (SELECT json_group_array(json_object('emoji', emoji, 'member_id', member_id))
            FROM message_reaction mr WHERE mr.message_id = x.id) AS reactions
  FROM message x LEFT JOIN member m ON m.id = x.author_id
  WHERE x.conversation_id = ?1
  ORDER BY x.created_at DESC
  LIMIT ?2`;

export const Q_NOTIFICATIONS = `SELECT * FROM notification ORDER BY created_at DESC LIMIT 100`;

export const Q_UNSEEN_RESULTS = `SELECT * FROM command_result WHERE seen = 0 ORDER BY created_at`;

export const Q_COUNTS = `SELECT
  (SELECT count(*) FROM occurrence) AS occurrences,
  (SELECT count(*) FROM message) AS messages,
  (SELECT count(*) FROM member) AS members,
  (SELECT count(*) FROM rudel) AS rudel,
  (SELECT count(*) FROM pending_command) AS pending`;
