/**
 * Lesende Abfragen auf der lokalen Datenbank. Bildschirme nutzen nur diese (über Domänen-Hooks in der App),
 * nie eigenes SQL (SPEC-v2 § 13.2 Punkt 5).
 */

/** Kommende Termine mit eigener Zusage, Belegung und offenen Commands. */
export const Q_UPCOMING = `
  SELECT o.id, o.start_at, o.end_at, o.cancelled_at, o.cancel_reason,
         coalesce(o.title_override, e.title) AS title, coalesce(o.location_override, e.location) AS location,
         coalesce(o.capacity_override, e.capacity) AS capacity, e.id AS event_id,
         e.visibility, e.rrule, o.modified,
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
         coalesce(o.title_override, e.title) AS title, coalesce(o.description_override, e.description) AS description,
         coalesce(o.location_override, e.location) AS location, coalesce(o.capacity_override, e.capacity) AS capacity,
         e.allow_maybe, e.rsvp_deadline_min, e.participants_visibility, e.rrule, e.id AS event_id, o.modified,
         -- Verantwortliche: abweichende des Termins, sonst die des Events (F-EVT-08)
         CASE WHEN coalesce(o.responsible_ids, '[]') <> '[]' THEN o.responsible_ids ELSE e.responsible_ids END AS responsible_ids,
         c.status AS my_status, c.waitlist_pos AS my_waitlist_pos,
         s.going, s.maybe, s.declined, s.waitlist,
         (SELECT count(*) FROM pending_command p WHERE p.target_id = o.id) AS pending,
         ((SELECT count(*) FROM event_responsible er WHERE er.event_id = e.id AND er.member_id = ?2)
          + (SELECT count(*) FROM json_each(coalesce(o.responsible_ids, '[]')) j WHERE j.value = ?2)) AS i_am_responsible,
         -- Hinweis für den Bearbeiten-Knopf; die verbindliche Prüfung macht der Server (GET /events/{id}: can_edit)
         (e.created_by = ?2 OR coalesce((SELECT is_club_admin FROM member WHERE id = ?2), 0)
          OR (e.visibility = 'rudel' AND EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = ?2 AND rm.role = 'admin')))
           AS may_edit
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

const RUDEL_COLS = `r.id, r.name, r.description, r.color, r.icon, r.visibility, r.kind, r.archived_at, r.department_id,
  r.member_count, d.name AS department_name, d.sort AS department_sort`;

/** Meine Rudel (F-RUD-01), ausgeblendete (hidden) bleiben in der Liste, werden aber markiert. */
export const Q_MY_RUDEL = `
  SELECT ${RUDEL_COLS}, rm.role AS my_role, rm.hidden, cv.id AS conversation_id, cv.last_message_at
  FROM rudel r
  JOIN rudel_membership rm ON rm.rudel_id = r.id AND rm.member_id = ?1
  LEFT JOIN department d ON d.id = r.department_id
  LEFT JOIN conversation cv ON cv.rudel_id = r.id AND cv.kind = 'channel'
  ORDER BY r.archived_at IS NOT NULL, r.kind = 'all_members' DESC, cv.last_message_at DESC`;

/** „Entdecken“: offene und „auf Anfrage“-Rudel, in denen ich nicht bin (private stehen nicht in der Synchronisation). */
export const Q_DISCOVER_RUDEL = `
  SELECT ${RUDEL_COLS}, q.status AS request_status
  FROM rudel r
  LEFT JOIN department d ON d.id = r.department_id
  LEFT JOIN rudel_join_request q ON q.rudel_id = r.id AND q.member_id = ?1 AND q.status = 'pending'
  WHERE r.visibility IN ('open', 'request') AND r.kind = 'normal' AND r.archived_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = r.id AND rm.member_id = ?1)
  ORDER BY d.sort IS NULL, d.sort, r.name`;

export const Q_RUDEL = `
  SELECT ${RUDEL_COLS}, cv.id AS conversation_id,
         rm.role AS my_role, rm.hidden, rm.source AS my_source,
         q.id AS request_id, q.status AS request_status
  FROM rudel r
  LEFT JOIN department d ON d.id = r.department_id
  LEFT JOIN conversation cv ON cv.rudel_id = r.id AND cv.kind = 'channel'
  LEFT JOIN rudel_membership rm ON rm.rudel_id = r.id AND rm.member_id = ?2
  LEFT JOIN rudel_join_request q ON q.rudel_id = r.id AND q.member_id = ?2 AND q.status = 'pending'
  WHERE r.id = ?1`;

/** Mitglieder, die ich sehen darf: bei eigenen Rudeln alle, sonst nur die Admins (F-RUD-03). Admins zuerst. */
export const Q_RUDEL_MEMBERS = `
  SELECT rm.id, rm.member_id, rm.role, rm.source, m.display_name, m.last_name, m.avatar_color
  FROM rudel_membership rm LEFT JOIN member m ON m.id = rm.member_id
  WHERE rm.rudel_id = ?1
  ORDER BY rm.role = 'admin' DESC, m.last_name, m.display_name`;

/** Offene Beitrittsanfragen (für Rudel-Admins; für alle anderen leer, weil nicht synchronisiert). */
export const Q_JOIN_REQUESTS = `
  SELECT q.id, q.member_id, q.created_at, m.display_name, m.avatar_color,
         (SELECT count(*) FROM pending_command p WHERE p.target_id = q.id) AS pending
  FROM rudel_join_request q LEFT JOIN member m ON m.id = q.member_id
  WHERE q.rudel_id = ?1 AND q.status = 'pending'
  ORDER BY q.created_at`;

export const Q_CAPABILITY_GRANTS = `
  SELECT g.id, g.capability, g.subject_type, g.subject_id, cr.name AS role_name, m.display_name AS member_name
  FROM rudel_capability_grant g
  LEFT JOIN club_role cr ON g.subject_type = 'role' AND cr.id = g.subject_id
  LEFT JOIN member m ON g.subject_type = 'member' AND m.id = g.subject_id
  WHERE g.rudel_id = ?1`;

export const Q_DEPARTMENTS = `SELECT id, name, sort FROM department ORDER BY sort, name`;
export const Q_CLUB_ROLES = `SELECT id, name FROM club_role ORDER BY name`;
export const Q_AM_CLUB_ADMIN = `SELECT is_club_admin FROM member WHERE id = ?1`;

/** Mitglieder, die noch nicht im Rudel sind (zum Hinzufügen); ?2 ist der Suchtext. */
export const Q_ADDABLE_MEMBERS = `
  SELECT m.id, m.display_name, m.avatar_color FROM member m
  WHERE m.status = 'active' AND m.display_name LIKE '%' || ?2 || '%'
    AND NOT EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = ?1 AND rm.member_id = m.id)
  ORDER BY m.display_name LIMIT 8`;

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

/** Darf ich irgendwo Termine anlegen? Nur für den Knopf; verbindlich prüft der Server (F-EVT-07 AK4, F-RUD-06). */
export const Q_CAN_CREATE_EVENT = `
  SELECT (coalesce((SELECT is_club_admin FROM member WHERE id = ?1), 0)
    OR EXISTS (SELECT 1 FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
               WHERE rm.member_id = ?1 AND r.archived_at IS NULL AND (rm.role = 'admin' OR EXISTS (
                 SELECT 1 FROM rudel_capability_grant g
                 WHERE g.rudel_id = rm.rudel_id AND g.capability = 'EVENT_CREATE'
                   AND (g.subject_type = 'all_members'
                        OR (g.subject_type = 'member' AND g.subject_id = ?1)
                        OR (g.subject_type = 'role' AND g.subject_id IN (SELECT club_role_id FROM member_role WHERE member_id = ?1)))))))
    AS can_create`;
