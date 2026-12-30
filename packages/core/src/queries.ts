/**
 * Lesende Abfragen auf der lokalen Datenbank. Bildschirme nutzen nur diese (über Domänen-Hooks in der App),
 * nie eigenes SQL (SPEC-v2 § 13.2 Punkt 5).
 */
import { BELL_DECISIONS } from './bell';
import { CLUB_ADMIN } from './contacts';
import { PLUGINS_OFF } from './extensions';

/**
 * Ziel-Rudel eines Events bzw. einer Neuigkeit als Tabelle mit Spalte `value`: die nicht privaten aus der Anzeige-Kopie
 * `rudel_ids`, die privaten aus den Verknüpfungen, die nur Mitglieder des Rudels bekommen (Migration 0045). So sieht
 * niemand die ID eines privaten Rudels, in dem sie oder er nicht ist.
 */
export const eventTargets = (e: string) =>
  `(SELECT value FROM json_each(coalesce(${e}.rudel_ids, '[]')) UNION SELECT rudel_id FROM event_rudel WHERE event_id = ${e}.id)`;
export const newsTargets = (n: string) =>
  `(SELECT value FROM json_each(coalesce(${n}.rudel_ids, '[]')) UNION SELECT rudel_id FROM news_post_rudel WHERE news_post_id = ${n}.id)`;

/**
 * Ziel-Rudel/-Gruppen eines Termins als JSON `[{id, name, color}]` für den Chip. Nur Rudel, die die Person selbst
 * synchronisiert hat (sie sieht den Termin ja als Mitglied); sonst fehlt der Eintrag.
 */
const EVENT_GROUPS = `(SELECT json_group_array(json_object('id', r.id, 'name', r.name, 'color', r.color))
          FROM ${eventTargets('e')} j JOIN rudel r ON r.id = j.value) AS groups`;

/**
 * Mitfahrten eines Termins in Kurzform (F-RIDE-02 AK5/AK6): aktive Fahrten, freie Plätze, Mitfahrende der eigenen
 * Fahrt (NULL = ich fahre nicht) und die eigene Mitfahrt als JSON {driver, depart_at, point}. `me` ist der Platzhalter.
 * Belegung aus `ride.taken`: Bei eingeschränkter Teilnehmerliste sind die Mitfahrenden nicht auf dem Gerät.
 */
const RIDE_SUMMARY = (me: string) => `
         (SELECT count(*) FROM ride r WHERE r.occurrence_id = o.id AND r.status = 'active') AS rides,
         (SELECT sum(max(r.seats - r.taken, 0))
            FROM ride r WHERE r.occurrence_id = o.id AND r.status = 'active') AS ride_free,
         (SELECT r.taken
            FROM ride r WHERE r.occurrence_id = o.id AND r.status = 'active' AND r.driver_id = ${me}) AS my_ride_passengers,
         (SELECT json_object('driver', dm.display_name, 'depart_at', r.depart_at, 'point', r.meeting_point)
            FROM ride_passenger p JOIN ride r ON r.id = p.ride_id LEFT JOIN member dm ON dm.id = r.driver_id
            WHERE p.member_id = ${me} AND r.occurrence_id = o.id AND r.status = 'active') AS my_ride`;

/** Kennzahlen der Strecke eines Termins für die Liste (eigene vor denen des Events); `occ`/`ev` sind SQL-Ausdrücke für die IDs. */
export const ROUTE_BADGE = (occ: string, ev: string) => `
  (SELECT json_object('distance_m', r.distance_m, 'ascent_m', r.ascent_m, 'is_loop', r.is_loop, 'has_profile', r.profile <> '[]')
     FROM route r WHERE r.status = 'ok' AND ((r.owner_type = 'occurrence' AND r.owner_id = ${occ})
       OR (r.owner_type = 'event' AND r.owner_id = ${ev}
           AND NOT EXISTS (SELECT 1 FROM route o2 WHERE o2.owner_type = 'occurrence' AND o2.owner_id = ${occ}
                           AND o2.status = 'ok')))
     ORDER BY r.owner_type = 'occurrence' DESC, r.created_at LIMIT 1) AS route_badge`;

/** Kommende Termine mit eigener Zusage, Belegung, Mitfahrten und offenen Commands. */
export const Q_UPCOMING = `
  SELECT o.id, o.start_at, o.end_at, o.cancelled_at, o.cancel_reason,
         coalesce(o.title_override, e.title) AS title, coalesce(o.location_override, e.location) AS location, coalesce(o.meeting_override, e.meeting) AS meeting,
         coalesce(o.capacity_override, e.capacity) AS capacity, e.id AS event_id,
         e.visibility, e.rrule, o.modified,
         c.status AS my_status, c.waitlist_pos AS my_waitlist_pos,
         s.going, s.maybe, s.waitlist, s.guests, e.min_participants, e.waitlist AS waitlist_on, e.rsvp_deadline_min, o.rsvp_opens_at,
         CASE WHEN coalesce(o.responsible_ids, '[]') <> '[]' THEN o.responsible_ids ELSE e.responsible_ids END AS responsible_ids, e.created_by,
         (SELECT count(*) FROM pending_command p WHERE p.target_id = o.id) AS pending,
         e.color, ${EVENT_GROUPS}, ${RIDE_SUMMARY('?1')}, ${ROUTE_BADGE('o.id', 'e.id')}
  FROM occurrence o
  JOIN event e ON e.id = o.event_id
  LEFT JOIN commitment c ON c.occurrence_id = o.id AND c.member_id = ?1
  LEFT JOIN occurrence_stats s ON s.id = o.id
  WHERE o.end_at >= ?2 AND o.start_at < ?3
  ORDER BY o.start_at
  LIMIT 300`;

/**
 * Serien, bei denen ich zugesagt habe, mit dem Beginn des letzten solchen Termins (open-answers.ts). Eigene Zusagen und
 * ihre Termine kommen ohne Zeitfenster aufs Gerät. ?1 = ich, ?2 = frühester Beginn.
 */
export const Q_ACCEPTED_SERIES = `
  SELECT o.event_id, max(o.start_at) AS last_start
  FROM commitment c JOIN occurrence o ON o.id = c.occurrence_id JOIN event e ON e.id = o.event_id
  WHERE c.member_id = ?1 AND c.status IN ('going', 'waitlist') AND o.start_at >= ?2 AND e.rrule IS NOT NULL
  GROUP BY o.event_id`;

/** Gehaltene Antworten (`holdAnswer`), solange „Rückgängig“ möglich ist. */
export const Q_PENDING_ANSWERS = 'SELECT id, status, created_at, command_id FROM pending_answer ORDER BY created_at';

/**
 * Terminvorschau (Migration 0032) für den Kalender: Termine anderer Gruppen mit Vorschau, je Einzeltermin eine Zeile
 * mit den Gruppen als JSON. Ausgeschlossen: was das Gerät als echten Termin kennt (keine Dublette nach dem Beitritt)
 * und Gruppen, in denen ich bin – außer der Beitritt ist noch unterwegs, dann bleibt die Vorschau bis zum Sync.
 * ?1 = ich, ?2/?3 = Zeitraum (Beginn).
 */
export const Q_EVENT_PREVIEWS = `
  SELECT p.occurrence_id AS id, min(p.title) AS title, min(p.all_day) AS all_day, min(p.start_at) AS start_at,
         min(p.end_at) AS end_at, max(p.cancelled_at) AS cancelled_at,
         json_group_array(json_object('id', r.id, 'name', r.name, 'color', r.color)) AS groups
  FROM event_preview p
  JOIN rudel r ON r.id = p.rudel_id
  WHERE p.start_at >= ?2 AND p.start_at < ?3 AND r.archived_at IS NULL AND r.visibility <> 'private'
    AND p.occurrence_id NOT IN (SELECT id FROM occurrence)
    AND p.rudel_id NOT IN (SELECT rm.rudel_id FROM rudel_membership rm WHERE rm.member_id = ?1
                             AND rm.rudel_id NOT IN (SELECT target_id FROM pending_command WHERE target_id IS NOT NULL))
  GROUP BY p.occurrence_id
  ORDER BY start_at
  LIMIT 300`;

/** Eine Vorschau mit ihren Gruppen samt eigenem Stand (Mitglied, angefragt). ?1 = Einzeltermin, ?2 = ich. */
export const Q_EVENT_PREVIEW = `
  SELECT p.occurrence_id AS id, min(p.title) AS title, min(p.all_day) AS all_day, min(p.start_at) AS start_at,
         min(p.end_at) AS end_at, max(p.cancelled_at) AS cancelled_at,
         json_group_array(json_object(
           'id', r.id, 'name', r.name, 'color', r.color, 'visibility', r.visibility,
           'member', EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = r.id AND rm.member_id = ?2),
           'requested', EXISTS (SELECT 1 FROM rudel_join_request q WHERE q.rudel_id = r.id AND q.member_id = ?2
                                  AND q.status = 'pending'))) AS groups,
         EXISTS (SELECT 1 FROM occurrence o WHERE o.id = p.occurrence_id) AS known
  FROM event_preview p
  JOIN rudel r ON r.id = p.rudel_id
  WHERE p.occurrence_id = ?1
  GROUP BY p.occurrence_id`;

export const Q_OCCURRENCE = `
  SELECT o.id, o.start_at, o.end_at, e.all_day, o.cancelled_at, o.cancel_reason,
         coalesce(o.title_override, e.title) AS title, coalesce(o.description_override, e.description) AS description,
         coalesce(o.location_override, e.location) AS location, coalesce(o.meeting_override, e.meeting) AS meeting, coalesce(o.capacity_override, e.capacity) AS capacity,
         e.allow_maybe, e.rsvp_deadline_min, o.rsvp_opens_at, e.source_name, e.participants_visibility, e.rrule, e.id AS event_id, o.modified, e.min_participants,
         -- Vereinsort des Events mit Koordinaten für die kleine Karte (F-EVT-09, SPEC.md § 8.8)
         pl.name AS place_name, pl.address AS place_address, pl.lat AS place_lat, pl.lon AS place_lon,
         -- Verantwortliche: abweichende des Termins, sonst die des Events (F-EVT-08)
         CASE WHEN coalesce(o.responsible_ids, '[]') <> '[]' THEN o.responsible_ids ELSE e.responsible_ids END AS responsible_ids,
         c.status AS my_status, c.waitlist_pos AS my_waitlist_pos,
         s.going, s.maybe, s.declined, s.waitlist, s.guests, e.waitlist AS waitlist_on,
         coalesce(o.allow_guests_override, e.allow_guests) AS allow_guests, coalesce(o.max_guests_override, e.max_guests) AS max_guests,
         -- Abweichungen des Termins, zum Bearbeiten (occurrence-edit.ts)
         o.location_override, o.description_override, o.meeting_override, o.capacity_override, o.allow_guests_override, o.max_guests_override,
         o.responsible_ids AS occ_responsible_ids,
         (SELECT count(*) FROM pending_command p WHERE p.target_id = o.id) AS pending,
         ((SELECT count(*) FROM event_responsible er WHERE er.event_id = e.id AND er.member_id = ?2)
          + (SELECT count(*) FROM json_each(coalesce(o.responsible_ids, '[]')) j WHERE j.value = ?2)) AS i_am_responsible,
         -- Hinweis für den Bearbeiten-Knopf; die verbindliche Prüfung macht der Server (GET /events/{id}: can_edit)
         (e.created_by = ?2 OR coalesce((SELECT is_club_admin FROM member WHERE id = ?2), 0)
          -- Admin eines Ziel-Rudels des Events (wie _is_target_rudel_admin auf dem Server), nicht irgendeines Rudels
          OR EXISTS (SELECT 1 FROM ${eventTargets('e')} j JOIN rudel_membership rm ON rm.rudel_id = j.value
                     WHERE rm.member_id = ?2 AND rm.role = 'admin'))
           AS may_edit,
         ${EVENT_GROUPS}, ${RIDE_SUMMARY('?2')}
  FROM occurrence o
  JOIN event e ON e.id = o.event_id
  LEFT JOIN commitment c ON c.occurrence_id = o.id AND c.member_id = ?2
  LEFT JOIN occurrence_stats s ON s.id = o.id
  -- Weicht der Ort des Termins ab, gilt der Vereinsort mit diesem Namen, nicht der des Events
  LEFT JOIN place pl ON pl.id = CASE WHEN o.location_override IS NULL THEN e.place_id
                                     ELSE (SELECT p.id FROM place p WHERE p.name = o.location_override LIMIT 1) END
  WHERE o.id = ?1`;

export const Q_PARTICIPANTS = `
  SELECT c.id, c.member_id, c.status, c.waitlist_pos, c.comment, c.set_by,
         (SELECT display_name FROM member WHERE id = c.set_by AND c.set_by <> c.member_id) AS set_by_name,
         m.display_name, m.last_name, m.avatar_color
  FROM commitment c LEFT JOIN member m ON m.id = c.member_id
  WHERE c.occurrence_id = ?1 AND c.status IN ('going', 'maybe', 'waitlist')
  ORDER BY CASE c.status WHEN 'going' THEN 0 WHEN 'maybe' THEN 1 ELSE 2 END, c.waitlist_pos, m.display_name`;

/**
 * Liste zum Abhaken (F-RSVP-06): wer zugesagt hat (dabei, vielleicht, Warteliste), dahinter Ergänzte. `present` ist NULL,
 * solange niemand etwas eingetragen hat. Die Reihenfolge hängt nicht vom Eintrag ab, damit beim Abhaken nichts springt.
 */
export const Q_ATTENDANCE = `
  SELECT x.member_id, x.status, a.present, m.display_name, m.avatar_color
  FROM (SELECT member_id, status FROM commitment WHERE occurrence_id = ?1 AND status IN ('going', 'maybe', 'waitlist')
        UNION ALL
        SELECT a.member_id, NULL FROM attendance a WHERE a.occurrence_id = ?1
          AND NOT EXISTS (SELECT 1 FROM commitment c WHERE c.occurrence_id = ?1 AND c.member_id = a.member_id
                          AND c.status IN ('going', 'maybe', 'waitlist'))) x
  LEFT JOIN attendance a ON a.occurrence_id = ?1 AND a.member_id = x.member_id
  LEFT JOIN member m ON m.id = x.member_id
  ORDER BY CASE x.status WHEN 'going' THEN 0 WHEN 'maybe' THEN 1 WHEN 'waitlist' THEN 2 ELSE 3 END, m.display_name, x.member_id`;

/**
 * Wer sich ergänzen lässt (?2 = Suchtext, ?3 = ich): noch nicht in der Liste und, soweit das Gerät es weiß, in der
 * Zielgruppe. Mitglieder einer Gruppe kennt es nur, wenn ich selbst darin bin; sonst entscheidet der Server.
 */
export const Q_ATTENDANCE_CANDIDATES = `
  SELECT m.id, m.display_name FROM member m JOIN occurrence o ON o.id = ?1 JOIN event e ON e.id = o.event_id
  WHERE ?2 <> '' AND m.status = 'active' AND m.display_name LIKE '%' || ?2 || '%'
    AND NOT EXISTS (SELECT 1 FROM commitment c WHERE c.occurrence_id = ?1 AND c.member_id = m.id
                    AND c.status IN ('going', 'maybe', 'waitlist'))
    AND NOT EXISTS (SELECT 1 FROM attendance a WHERE a.occurrence_id = ?1 AND a.member_id = m.id)
    AND (e.visibility <> 'rudel'
         OR EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = m.id AND rm.rudel_id IN ${eventTargets('e')})
         OR NOT EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = ?3 AND rm.rudel_id IN ${eventTargets('e')}))
  ORDER BY m.display_name LIMIT 8`;

/**
 * Für wen Verantwortliche antworten können (?2 = Suchtext, ?3 = ich), mit der bisherigen Antwort. Ohne Suchtext nur, wer schon
 * geantwortet hat oder in einer eingeladenen Gruppe ist, die das Gerät kennt; sonst wäre es das ganze Verzeichnis. Verbindlich
 * prüft der Server die Zielgruppe (`not_in_audience`).
 */
export const Q_ANSWER_FOR = `
  SELECT m.id, m.display_name, m.avatar_color, c.status, c.waitlist_pos
  FROM member m JOIN occurrence o ON o.id = ?1 JOIN event e ON e.id = o.event_id
  LEFT JOIN commitment c ON c.occurrence_id = o.id AND c.member_id = m.id
  WHERE m.status = 'active' AND m.id <> ?3 AND m.display_name LIKE '%' || ?2 || '%'
    AND (c.id IS NOT NULL
         OR EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = m.id AND rm.rudel_id IN ${eventTargets('e')})
         OR (?2 <> '' AND (e.visibility <> 'rudel'
             OR NOT EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.member_id = ?3 AND rm.rudel_id IN ${eventTargets('e')}))))
  ORDER BY m.display_name LIMIT 40`;

export const Q_MY_ATTENDANCE = `SELECT present FROM attendance WHERE occurrence_id = ?1 AND member_id = ?2`;

/**
 * Mitfahrten eines Termins (F-RIDE-02 AK1): aktive zuerst nach Abfahrt, dann abgesagte. `passengers` ist JSON
 * `[{id, name, color}]` in der Reihenfolge des Einstiegs; ?2 = ich.
 */
export const Q_RIDES = `
  SELECT r.id, r.driver_id, r.depart_at, r.meeting_point, r.place_id, pl.name AS place_name, pl.lat AS place_lat, pl.lon AS place_lon, r.seats, r.note, r.return_at,
         r.status, r.cancel_reason, m.display_name AS driver_name, m.avatar_color AS driver_color,
         r.taken,
         (SELECT json_group_array(json_object('id', x.member_id, 'name', x.display_name, 'color', x.avatar_color))
            FROM (SELECT p.member_id, pm.display_name, pm.avatar_color FROM ride_passenger p
                  LEFT JOIN member pm ON pm.id = p.member_id WHERE p.ride_id = r.id ORDER BY p.joined_at) x) AS passengers,
         EXISTS (SELECT 1 FROM ride_passenger p WHERE p.ride_id = r.id AND p.member_id = ?2) AS i_ride,
         (SELECT count(*) FROM pending_command pc WHERE pc.target_id = r.id) AS pending
  FROM ride r
  LEFT JOIN member m ON m.id = r.driver_id
  LEFT JOIN place pl ON pl.id = r.place_id
  WHERE r.occurrence_id = ?1
  ORDER BY r.status <> 'active', r.depart_at, r.id`;

/** Vereinsorte für den Treffpunkt (F-RIDE-01 AK1, F-EVT-09). */
export const Q_PLACES = `SELECT id, name, address FROM place WHERE archived_at IS NULL ORDER BY name`;

const RUDEL_COLS = `r.id, r.name, r.description, r.color, r.icon, r.visibility, r.kind, r.archived_at, r.department_id,
  r.member_count, r.preview_events, d.name AS department_name, d.sort AS department_sort`;

/** Rudel, für die ich zuletzt Termine angelegt habe, das jüngste zuerst (die IDs sind UUIDv7); ?1 = ich */
export const Q_RECENT_RUDEL = `
  SELECT j.value AS id FROM event e, ${eventTargets('e')} j
  WHERE e.created_by = ?1 AND e.visibility = 'rudel' GROUP BY j.value ORDER BY max(e.id) DESC`;

/** Meine Rudel (F-RUD-01), ausgeblendete (hidden) bleiben in der Liste, werden aber markiert. */
export const Q_MY_RUDEL = `
  SELECT ${RUDEL_COLS}, rm.role AS my_role, rm.hidden, cv.id AS conversation_id, cv.last_message_at,
         EXISTS (SELECT 1 FROM conversation_participant cp WHERE cp.conversation_id = cv.id AND cp.member_id = ?1 AND cp.notify_level = 'muted') AS muted
  FROM rudel r
  JOIN rudel_membership rm ON rm.rudel_id = r.id AND rm.member_id = ?1
  LEFT JOIN department d ON d.id = r.department_id
  LEFT JOIN conversation cv ON cv.rudel_id = r.id AND cv.kind = 'channel'
  ORDER BY r.archived_at IS NOT NULL, r.kind = 'all_members' DESC, cv.last_message_at DESC`;

/**
 * Nächster Termin je Gruppe, nur was auf dem Gerät steht; ?1 = jetzt. Vereinsweite Termine zählen für „Alle Mitglieder“,
 * bei fremden Gruppen die Terminvorschau. `all_day` kommt aus der Zeile mit dem kleinsten Beginn (SQLite).
 */
export const Q_RUDEL_NEXT = `
  WITH up AS (SELECT o.start_at, o.event_id, e.rudel_ids, e.visibility, e.all_day FROM occurrence o JOIN event e ON e.id = o.event_id
              WHERE o.start_at >= ?1 AND o.cancelled_at IS NULL)
  SELECT rudel_id, min(start_at) AS start_at, all_day FROM (
    SELECT j.value AS rudel_id, up.start_at, up.all_day FROM up, json_each(coalesce(up.rudel_ids, '[]')) j
    UNION ALL SELECT er.rudel_id, up.start_at, up.all_day FROM event_rudel er JOIN up ON up.event_id = er.event_id
    UNION ALL SELECT r.id, up.start_at, up.all_day FROM rudel r JOIN up ON up.visibility = 'club' WHERE r.kind = 'all_members'
    UNION ALL SELECT p.rudel_id, p.start_at, p.all_day FROM event_preview p WHERE p.start_at >= ?1 AND p.cancelled_at IS NULL)
  GROUP BY rudel_id`;

/** Der nächste Termin einer Gruppe für die Zeile über ihrem Kanal, dieselbe Auswahl wie `Q_RUDEL_NEXT`. ?1 = Gruppe, ?2 = jetzt. */
export const Q_RUDEL_NEXT_EVENT = `
  SELECT o.id, o.start_at, e.all_day, coalesce(o.title_override, e.title) AS title,
         coalesce(o.location_override, e.location) AS location, coalesce(o.meeting_override, e.meeting) AS meeting,
         coalesce(o.capacity_override, e.capacity) AS capacity, e.min_participants, s.going, s.guests, s.waitlist
  FROM occurrence o
  JOIN event e ON e.id = o.event_id
  LEFT JOIN occurrence_stats s ON s.id = o.id
  WHERE o.start_at >= ?2 AND o.cancelled_at IS NULL
    AND (?1 IN ${eventTargets('e')} OR (e.visibility = 'club' AND EXISTS (SELECT 1 FROM rudel r WHERE r.id = ?1 AND r.kind = 'all_members')))
  ORDER BY o.start_at LIMIT 1`;

/** Zahlen für die Kacheln unter „Verein“: Mitglieder, ungelesene Neuigkeiten aus der Glocke, letzte Veröffentlichung. */
export const Q_CLUB_COUNTS = `
  SELECT (SELECT count(*) FROM sync_member_public) AS members,
         (SELECT count(*) FROM news_post n WHERE n.published = 1
            AND EXISTS (SELECT 1 FROM notification b WHERE b.read_at IS NULL AND b.target_url = '/news/' || n.id)) AS unread_news,
         (SELECT max(published_at) FROM news_post WHERE published = 1) AS last_news`;

/** „Entdecken“: offene und „auf Anfrage“-Rudel, in denen ich nicht bin (private stehen nicht in der Synchronisation). */
export const Q_DISCOVER_RUDEL = `
  SELECT ${RUDEL_COLS}, q.status AS request_status
  FROM rudel r
  LEFT JOIN department d ON d.id = r.department_id
  LEFT JOIN rudel_join_request q ON q.rudel_id = r.id AND q.member_id = ?1 AND q.status = 'pending'
  WHERE r.visibility IN ('open', 'request') AND r.kind = 'normal' AND r.archived_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = r.id AND rm.member_id = ?1)
  ORDER BY d.sort IS NULL, d.sort, r.name`;

/**
 * Beitreten aus dem Kalender: offene und „auf Anfrage“-Gruppen (private stehen nicht in der Synchronisation) mit
 * `member` und offener Anfrage, damit eine gerade beigetretene Gruppe mit „beigetreten“ in der Liste bleibt. Die aus
 * Abteilungen meiner Gruppen zuerst.
 */
export const Q_JOINABLE_RUDEL = `
  SELECT ${RUDEL_COLS}, q.status AS request_status,
         EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = r.id AND rm.member_id = ?1) AS member,
         r.department_id IN (SELECT r2.department_id FROM rudel r2 JOIN rudel_membership m2 ON m2.rudel_id = r2.id
                             WHERE m2.member_id = ?1 AND r2.department_id IS NOT NULL) AS matches
  FROM rudel r
  LEFT JOIN department d ON d.id = r.department_id
  LEFT JOIN rudel_join_request q ON q.rudel_id = r.id AND q.member_id = ?1 AND q.status = 'pending'
  WHERE r.visibility IN ('open', 'request') AND r.kind = 'normal' AND r.archived_at IS NULL
  ORDER BY matches DESC, d.sort IS NULL, d.sort, r.name`;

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
export const Q_CLUB_ROLES = `SELECT id, name FROM club_role ORDER BY sort, name`;
export const Q_AM_CLUB_ADMIN = `SELECT is_club_admin FROM member WHERE id = ?1`;

/** Mitglieder, die noch nicht im Rudel sind (zum Hinzufügen); ?2 ist der Suchtext. */
export const Q_ADDABLE_MEMBERS = `
  SELECT m.id, m.display_name, m.avatar_color FROM member m
  WHERE m.status = 'active' AND m.display_name LIKE '%' || ?2 || '%'
    AND NOT EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = ?1 AND rm.member_id = m.id)
  ORDER BY m.display_name LIMIT 8`;

/** Selbstlöschende Nachrichten (F-CHAT-09 AK5): Abgelaufenes blendet die App lokal sofort aus, auch offline. */
const LIVE = (alias: string, now: string) => `(${alias}.expires_at IS NULL OR ${alias}.expires_at > ${now})`;

/** ?4 = jetzt (ISO); ändert sich im Takt, damit Nachrichten beim Ablauf ohne Sync verschwinden. */
export const Q_MESSAGES = `
  SELECT x.id, x.author_id, x.body, x.created_at, x.edited_at, x.deleted_at, x.deleted_by, x.moderation_state, x.reply_to_id,
         x.mention_ids, x.expires_at, x.system_type, x.link_preview, coalesce(m.display_name, x.source_name) AS display_name, m.avatar_color, x.source_name,
         CASE WHEN rp.expires_at <= ?4 THEN NULL ELSE rp.body END AS reply_body, rp.deleted_at AS reply_deleted_at,
         coalesce(rpm.display_name, rp.source_name) AS reply_author,
         (SELECT count(*) FROM member_block b WHERE b.member_id = ?3 AND b.blocked_member_id = rp.author_id) AS reply_blocked,
         -- Ziel abgelaufen oder gelöscht: lokal abgelaufen, oder in einer Unterhaltung mit Frist nicht (mehr) vorhanden
         (x.reply_to_id IS NOT NULL AND (rp.expires_at <= ?4 OR (rp.id IS NULL AND c.message_ttl IS NOT NULL))) AS reply_gone,
         (SELECT count(*) FROM pending_command p WHERE p.target_id = x.id) AS pending,
         (SELECT count(*) FROM member_block b WHERE b.member_id = ?3 AND b.blocked_member_id = x.author_id) AS blocked,
         (SELECT json_group_array(json_object('emoji', emoji, 'member_id', member_id))
            FROM message_reaction mr WHERE mr.message_id = x.id) AS reactions,
         (SELECT kind FROM poll WHERE poll.id = x.id) AS poll_kind
  FROM message x LEFT JOIN member m ON m.id = x.author_id
  LEFT JOIN conversation c ON c.id = x.conversation_id
  LEFT JOIN message rp ON rp.id = x.reply_to_id LEFT JOIN member rpm ON rpm.id = rp.author_id
  WHERE x.conversation_id = ?1 AND ${LIVE('x', '?4')}
  ORDER BY x.created_at DESC
  LIMIT ?2`;

/**
 * Noch nicht gesendete Eingaben, für die Vereinsliste. Was die App nebenbei festhält (gelesen, Hinweis weggeklickt), zählt
 * nicht: Wer eine Nachricht geschrieben hat, soll „1“ lesen.
 */
export const Q_UNSENT = `
  SELECT count(*) AS n FROM pending_command WHERE settled IS NULL AND name NOT IN
    ('conversation.mark_read', 'notification.mark_read', 'notification.mark_all_read', 'command.seen', 'hint.dismiss', 'onboarding.done', 'member_locale.set')`;

/**
 * Chat-Liste (F-CHAT-02): alle synchronisierten Unterhaltungen mit letzter Nachricht, Ungelesen-Zähler (Nachrichten
 * anderer nach dem eigenen Lesestand; ohne Lesestand-Zeile ist alles ungelesen) und @-Markierung.
 * ?1 = ich, ?2 = Grenze für alte Event-Chats (ISO): Event- und Fahrt-Chats vergangener Termine ohne Aktivität seit
 * 7 Tagen rutschen aus der Standardansicht (F-CHAT-05 AK2). ?3 = jetzt (ISO) für abgelaufene Nachrichten.
 */
const chatsQuery = (archived: 0 | 1) => `
  SELECT c.id, c.kind, c.rudel_id, c.occurrence_id, c.ride_id, c.subject, c.participant_ids, c.locked, c.last_message_at, c.created_at, c.message_ttl,
         r.name AS rudel_name, r.color AS rudel_color, r.archived_at AS rudel_archived_at, r.visibility AS rudel_visibility,
         -- Megafon: im Thema der Schalter, im Kanal, wenn außer den Admins niemand das Recht hat
         CASE c.kind WHEN 'topic' THEN coalesce(c.admins_only_post, 0)
           WHEN 'channel' THEN NOT EXISTS (SELECT 1 FROM rudel_capability_grant g WHERE g.rudel_id = c.rudel_id
             AND g.capability = 'CHANNEL_POST' AND g.subject_type <> 'admins') ELSE 0 END AS admins_write,
         CASE WHEN c.kind = 'dm' AND json_array_length(c.participant_ids) > 2 THEN
           (SELECT json_group_array(json_object('id', mm.id, 'name', mm.display_name, 'color', mm.avatar_color)) FROM json_each(c.participant_ids) j
              JOIN member mm ON mm.id = j.value WHERE j.value <> ?1) END AS dm_people,
         coalesce(o.title_override, ev.title) AS event_title, o.start_at AS event_start,
         (SELECT group_concat(mm.display_name, ', ') FROM json_each(c.participant_ids) j
            JOIN member mm ON mm.id = j.value WHERE j.value <> ?1 AND c.kind = 'dm') AS dm_names,
         (SELECT CASE WHEN count(*) = 1 THEN max(mm.avatar_color) END FROM json_each(c.participant_ids) j
            JOIN member mm ON mm.id = j.value WHERE j.value <> ?1 AND c.kind = 'dm') AS dm_color,
         coalesce(p.notify_level = 'muted', 0) AS muted, p.notify_level AS notify_level, coalesce(p.archived, 0) AS archived, p.last_read_at,
         (SELECT count(*) FROM message m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL AND m.author_id IS NOT ?1
            AND ${LIVE('m', '?3')} AND m.created_at > coalesce(p.last_read_at, '')) AS unread,
         (SELECT count(*) FROM message m, json_each(m.mention_ids) j WHERE m.conversation_id = c.id AND m.deleted_at IS NULL
            AND ${LIVE('m', '?3')} AND m.author_id IS NOT ?1 AND m.created_at > coalesce(p.last_read_at, '') AND (j.value = ?1 OR j.value = '*')) AS mentioned,
         lm.body AS last_body, lm.system_type AS last_system_type, lm.created_at AS last_at, lm.deleted_at AS last_deleted_at, lm.author_id AS last_author_id,
         coalesce(lmm.display_name, lm.source_name) AS last_author,
         (SELECT count(*) FROM member_block b WHERE b.member_id = ?1 AND b.blocked_member_id = lm.author_id) AS last_blocked,
         mn.body AS mention_body, coalesce(mnm.display_name, mn.source_name) AS mention_author,
         (SELECT count(*) FROM member_block b WHERE b.member_id = ?1 AND b.blocked_member_id = mn.author_id) AS mention_blocked,
         (SELECT group_concat(la.kind) FROM attachment la WHERE la.owner_type = 'message' AND la.owner_id = lm.id) AS last_attachment_kinds
  FROM conversation c
  LEFT JOIN rudel r ON r.id = c.rudel_id
  LEFT JOIN ride rd ON rd.id = c.ride_id
  LEFT JOIN occurrence o ON o.id = coalesce(c.occurrence_id, rd.occurrence_id)
  LEFT JOIN event ev ON ev.id = o.event_id
  LEFT JOIN conversation_participant p ON p.conversation_id = c.id AND p.member_id = ?1
  LEFT JOIN message lm ON lm.id = (SELECT id FROM message WHERE conversation_id = c.id AND ${LIVE('message', '?3')}
                                   ORDER BY created_at DESC LIMIT 1)
  LEFT JOIN member lmm ON lmm.id = lm.author_id
  -- jüngste ungelesene Nachricht, die mich erwähnt: sie steht in der Zeile statt der letzten
  LEFT JOIN message mn ON mn.id = (SELECT m.id FROM message m, json_each(m.mention_ids) j WHERE m.conversation_id = c.id AND m.deleted_at IS NULL
                                     AND ${LIVE('m', '?3')} AND m.author_id IS NOT ?1 AND m.created_at > coalesce(p.last_read_at, '') AND (j.value = ?1 OR j.value = '*')
                                   ORDER BY m.created_at DESC LIMIT 1)
  LEFT JOIN member mnm ON mnm.id = mn.author_id
  WHERE coalesce(p.archived, 0) = ${archived}
    AND NOT (c.kind IN ('event', 'ride') AND coalesce(o.end_at, '9') < ?2 AND coalesce(c.last_message_at, '') < ?2)
    AND c.kind <> 'news' -- Kommentare zu Neuigkeiten stehen bei der Neuigkeit, nicht in der Chat-Liste
  ORDER BY (unread > 0) DESC, coalesce(c.last_message_at, c.created_at) DESC
  LIMIT 300`;

export const Q_CHATS = chatsQuery(0);
/** Archivierte, mit denselben Regeln: Ein alter Event-Chat verschwände nach dem Zurückholen sonst aus beiden Listen. */
export const Q_CHATS_ARCHIVED = chatsQuery(1);

/** Zahl der Archivierten unter der Chat-Liste, dieselbe Auswahl wie `Q_CHATS_ARCHIVED`. ?1 = ich, ?2 = Grenze für alte Event-Chats. */
export const Q_CHATS_ARCHIVED_COUNT = `
  SELECT count(*) AS n FROM conversation_participant p
  JOIN conversation c ON c.id = p.conversation_id
  LEFT JOIN ride rd ON rd.id = c.ride_id
  LEFT JOIN occurrence o ON o.id = coalesce(c.occurrence_id, rd.occurrence_id)
  WHERE p.member_id = ?1 AND p.archived = 1 AND c.kind <> 'news'
    AND NOT (c.kind IN ('event', 'ride') AND coalesce(o.end_at, '9') < ?2 AND coalesce(c.last_message_at, '') < ?2)`;

/**
 * Zahl ungelesener Nachrichten (ohne stumme und archivierte Unterhaltungen) für das Zeichen am Chats-Tab. Läuft über die
 * Unterhaltungen und den Index (Unterhaltung, Zeit) statt über alle Nachrichten: Das Zeichen wird bei jeder Änderung
 * neu berechnet, ein Durchlauf über alle Nachrichten kostete mehrere hundert Zeilen pro Nachricht.
 */
export const Q_UNREAD_TOTAL = `
  SELECT coalesce(sum((SELECT count(*) FROM message m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL
                         AND ${LIVE('m', '?2')} AND m.author_id IS NOT ?1
                         AND m.created_at > coalesce(p.last_read_at, ''))), 0) AS n
  FROM conversation c
  LEFT JOIN conversation_participant p ON p.conversation_id = c.id AND p.member_id = ?1
  WHERE coalesce(p.notify_level, '') <> 'muted' AND coalesce(p.archived, 0) = 0 AND c.kind <> 'news'`;

/**
 * Zahl am App-Symbol: ungelesene Nachrichten wie `Q_UNREAD_TOTAL` und ungelesene Glocken-Einträge. Ein Eintrag zu einer
 * Nachricht, die schon zählt, zählt nicht noch einmal. Der Server rechnet für Mitteilungen dasselbe (`badge.py`), beide
 * prüft `server/tests/badge_cases.json`. ?1 = ich, ?2 = jetzt (ISO).
 */
export const Q_APP_BADGE = `
  SELECT (${Q_UNREAD_TOTAL}) + (
    SELECT count(*) FROM notification n
    WHERE n.read_at IS NULL AND NOT (n.type IN ('chat_message', 'direct_message', 'mention') AND EXISTS (
      SELECT 1 FROM conversation c
      LEFT JOIN conversation_participant p ON p.conversation_id = c.id AND p.member_id = ?1
      JOIN message m ON m.conversation_id = c.id
      WHERE c.id = substr(n.target_url, 8) AND n.target_url LIKE '/chats/%'
        AND coalesce(p.notify_level, '') <> 'muted' AND coalesce(p.archived, 0) = 0 AND c.kind <> 'news'
        AND m.deleted_at IS NULL AND ${LIVE('m', '?2')} AND m.author_id IS NOT ?1
        AND m.created_at > coalesce(p.last_read_at, '') AND m.created_at <= n.created_at))) AS n`;

/** Habe ich dieses Recht in der Gruppe der Unterhaltung `c`? `rm` ist meine Mitgliedschaft dort. */
const granted = (capability: string, me: string) => `
         (SELECT count(*) FROM rudel_capability_grant g WHERE g.rudel_id = c.rudel_id AND g.capability = '${capability}'
            AND (g.subject_type = 'all_members' OR (g.subject_type = 'admins' AND rm.role = 'admin')
                 OR (g.subject_type = 'member' AND g.subject_id = ${me})
                 OR (g.subject_type = 'role' AND g.subject_id IN (SELECT club_role_id FROM member_role WHERE member_id = ${me}))))`;

/** Darf ich in meine Unterhaltungen schreiben (`chatWriteBlock`)? Eigene Abfrage, damit die Chat-Liste nicht dafür rechnet. ?1 = ich. */
export const Q_CHAT_WRITE = `
  SELECT c.id, c.kind, c.rudel_id, c.participant_ids, c.locked, c.admins_only_post, r.archived_at AS rudel_archived_at, rm.role AS my_role,
         coalesce((SELECT is_club_admin FROM member WHERE id = ?1), 0) AS club_admin,
         (rd.driver_id = ?1 OR EXISTS (SELECT 1 FROM ride_passenger rp WHERE rp.ride_id = rd.id AND rp.member_id = ?1)) AS in_ride,
         ${granted('CHANNEL_POST', '?1')} AS channel_post
  FROM conversation c
  LEFT JOIN rudel r ON r.id = c.rudel_id
  LEFT JOIN rudel_membership rm ON rm.rudel_id = c.rudel_id AND rm.member_id = ?1
  LEFT JOIN ride rd ON rd.id = c.ride_id
  WHERE c.kind <> 'news'`;

/** Kopf einer Unterhaltung samt Hinweisen, ob ich schreiben darf (verbindlich entscheidet der Server). */
export const Q_CONVERSATION = `
  SELECT c.id, c.kind, c.rudel_id, c.occurrence_id, c.ride_id, c.subject, c.participant_ids, c.locked, c.admins_only_post, c.created_by, c.message_ttl,
         r.name AS rudel_name, r.archived_at AS rudel_archived_at, rm.role AS my_role,
         coalesce((SELECT is_club_admin FROM member WHERE id = ?2), 0) AS club_admin,
         coalesce(o.title_override, ev.title) AS event_title, o.start_at AS event_start,
         (SELECT group_concat(mm.display_name, ', ') FROM json_each(c.participant_ids) j
            JOIN member mm ON mm.id = j.value WHERE j.value <> ?2) AS dm_names,
         (SELECT CASE WHEN count(*) = 1 THEN max(mm.avatar_color) END FROM json_each(c.participant_ids) j
            JOIN member mm ON mm.id = j.value WHERE j.value <> ?2 AND c.kind = 'dm') AS dm_color,
         (SELECT count(*) FROM json_each(c.participant_ids)) AS participant_count,
         -- Hinweis für die Frist-Einstellung (F-CHAT-09 AK2); verbindlich entscheidet der Server
         CASE c.kind
           WHEN 'dm' THEN 1
           WHEN 'event' THEN (ev.created_by = ?2 OR coalesce((SELECT is_club_admin FROM member WHERE id = ?2), 0)
              OR EXISTS (SELECT 1 FROM event_responsible er WHERE er.event_id = ev.id AND er.member_id = ?2)
              OR EXISTS (SELECT 1 FROM json_each(coalesce(o.responsible_ids, '[]')) j WHERE j.value = ?2)
              OR EXISTS (SELECT 1 FROM ${eventTargets('ev')} j JOIN rudel_membership x ON x.rudel_id = j.value
                         WHERE x.member_id = ?2 AND x.role = 'admin'))
           WHEN 'ride' THEN coalesce(rd.driver_id = ?2, 0)
           ELSE coalesce(rm.role = 'admin', 0)
         END AS may_set_ttl,
         -- Fahrt-Chat: schreiben nur Fahrer:in und aktuelle Mitfahrende (F-RIDE-04 AK2)
         (rd.driver_id = ?2 OR EXISTS (SELECT 1 FROM ride_passenger rp WHERE rp.ride_id = rd.id AND rp.member_id = ?2)) AS in_ride,
         rd.taken + 1 AS ride_people,
         ${granted('CHANNEL_POST', '?2')} AS channel_post,
         ${granted('MENTION_ALL', '?2')} AS mention_all,
         (SELECT count(*) FROM conversation_participant p WHERE p.conversation_id = c.id AND p.member_id = ?2 AND p.notify_level = 'muted') AS muted,
         (SELECT notify_level FROM conversation_participant p WHERE p.conversation_id = c.id AND p.member_id = ?2) AS notify_level,
         (SELECT count(*) FROM conversation_participant p WHERE p.conversation_id = c.id AND p.member_id = ?2 AND p.archived = 1) AS archived,
         (SELECT last_read_at FROM conversation_participant p WHERE p.conversation_id = c.id AND p.member_id = ?2) AS last_read_at,
         (SELECT body FROM draft WHERE id = c.id) AS draft,
         np.title AS news_title, np.comments_enabled AS news_comments
  FROM conversation c
  LEFT JOIN rudel r ON r.id = c.rudel_id
  LEFT JOIN rudel_membership rm ON rm.rudel_id = c.rudel_id AND rm.member_id = ?2
  LEFT JOIN ride rd ON rd.id = c.ride_id
  LEFT JOIN occurrence o ON o.id = coalesce(c.occurrence_id, rd.occurrence_id)
  LEFT JOIN event ev ON ev.id = o.event_id
  LEFT JOIN news_post np ON np.id = c.news_post_id
  WHERE c.id = ?1`;

/** Themen eines Rudels mit Ungelesen-Zähler (Tab „Themen“ der Rudel-Seite). */
export const Q_TOPICS = `
  SELECT c.id, c.subject, c.locked, c.admins_only_post, c.last_message_at, c.created_at,
         (SELECT count(*) FROM message m WHERE m.conversation_id = c.id AND m.deleted_at IS NULL AND m.author_id <> ?2
            AND ${LIVE('m', '?3')} AND m.created_at > coalesce(p.last_read_at, '')) AS unread
  FROM conversation c
  LEFT JOIN conversation_participant p ON p.conversation_id = c.id AND p.member_id = ?2
  WHERE c.kind = 'topic' AND c.rudel_id = ?1
  ORDER BY c.locked, coalesce(c.last_message_at, c.created_at) DESC`;

/** Der Chat zu einem Termin, falls schon einer existiert (Vorschau mit den letzten Nachrichten, F-EVT AK4). */
export const Q_EVENT_CHAT_PREVIEW = `
  SELECT x.id, x.body, x.created_at, x.deleted_at, x.author_id, m.display_name, m.avatar_color,
         (SELECT count(*) FROM member_block b WHERE b.member_id = ?3 AND b.blocked_member_id = x.author_id) AS blocked
  FROM message x LEFT JOIN member m ON m.id = x.author_id
  WHERE x.conversation_id = ?1 AND x.system_type IS NULL AND ${LIVE('x', '?2')}
  ORDER BY x.created_at DESC LIMIT 3`;

/** Vorschläge für @Erwähnungen: wer die Unterhaltung lesen kann (F-CHAT-03 AK4); ?2 = Suchtext. */
export const Q_MENTION_CANDIDATES = `
  SELECT m.id, m.display_name, m.avatar_color FROM member m
  WHERE m.status = 'active' AND m.id <> ?3 AND m.display_name LIKE ?2 || '%'
    AND (EXISTS (SELECT 1 FROM conversation c JOIN rudel_membership rm ON rm.rudel_id = c.rudel_id
                 WHERE c.id = ?1 AND rm.member_id = m.id)
         OR EXISTS (SELECT 1 FROM conversation c, json_each(c.participant_ids) j WHERE c.id = ?1 AND c.kind = 'dm' AND j.value = m.id)
         OR EXISTS (SELECT 1 FROM conversation c JOIN ride r ON r.id = c.ride_id WHERE c.id = ?1
                    AND (r.driver_id = m.id OR EXISTS (SELECT 1 FROM ride_passenger p WHERE p.ride_id = r.id AND p.member_id = m.id)))
         OR EXISTS (SELECT 1 FROM conversation c JOIN commitment cm ON cm.occurrence_id = c.occurrence_id
                    WHERE c.id = ?1 AND cm.member_id = m.id))
  ORDER BY m.display_name LIMIT 6`;

/** Personenauswahl für „Neue Nachricht“: aktive Mitglieder ohne mich; ?2 = Suchtext. */
export const Q_MEMBER_SEARCH = `
  SELECT m.id, m.display_name, m.avatar_color,
         (SELECT count(*) FROM member_block b WHERE b.member_id = ?1 AND b.blocked_member_id = m.id) AS blocked
  FROM member m
  WHERE m.status = 'active' AND m.id <> ?1 AND m.display_name LIKE '%' || ?2 || '%'
  ORDER BY m.display_name LIMIT 12`;

export const Q_MEMBER_NAMES = `SELECT id, display_name, avatar_color FROM member WHERE id IN (SELECT value FROM json_each(?1))`;

export const Q_MY_BLOCKS = `
  SELECT b.blocked_member_id AS member_id, m.display_name FROM member_block b LEFT JOIN member m ON m.id = b.blocked_member_id
  WHERE b.member_id = ?1 ORDER BY m.display_name`;

/** Die neuesten 100, dazu Älteres, das noch auf eine Entscheidung wartet (siehe `arrangeBell`). */
export const Q_NOTIFICATIONS = `
  SELECT * FROM notification
  WHERE id IN (SELECT id FROM notification ORDER BY created_at DESC LIMIT 100)
     OR (read_at IS NULL AND type IN (${Object.keys(BELL_DECISIONS).map((k) => `'${k}'`).join(', ')}))
  ORDER BY created_at DESC`;

/** Ungelesene Einträge der Glocke für das Zeichen am Tab. */
export const Q_UNREAD_NOTIFICATIONS = `SELECT count(*) AS n FROM notification WHERE read_at IS NULL`;

/** Eigene Abweichungen von der Regel-Matrix und die Ruhezeit (Profil › Benachrichtigungen). */
export const Q_NOTIFICATION_PREFS = `SELECT event_type, push, mail, bell FROM notification_pref WHERE member_id = ?1`;
export const Q_QUIET_HOURS = `SELECT quiet_enabled, quiet_from, quiet_to FROM member_setting WHERE member_id = ?1`;
/** Mail-Zusammenfassung und Onboarding-Merker (F-NOT-01, F-AUTH-04) */
export const Q_MY_SETTING = `SELECT digest, onboarded_at FROM member_setting WHERE member_id = ?1`;
/** Sprache der Person; NULL = keine Festlegung auf dem Server. */
export const Q_MY_LOCALE = `SELECT locale FROM member_setting WHERE member_id = ?1`;
/** Dauerhaft weggeklickte Hinweise der Person (JSON-Liste, `hint.dismiss`). */
export const Q_MY_DISMISSED_HINTS = `SELECT dismissed_hints FROM member_setting WHERE member_id = ?1`;
/** Rudel-Einstellung „neue Themen abonnieren“. */
export const Q_RUDEL_NOTIFICATION_PREF = `SELECT subscribe_new_topics FROM rudel_notification_pref WHERE member_id = ?1 AND rudel_id = ?2`;
/** Termin-Einstellungen: neue Termine der Serie, Erinnerungsvorlauf. */
export const Q_EVENT_NOTIFICATION_PREF = `SELECT notify_new_occurrences, reminder_min FROM event_notification_pref WHERE member_id = ?1 AND event_id = ?2`;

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

// ---------------------------------------------------------------- Verzeichnis und Profil (F-MEM)

const NAMES_OF = (column: string, table: string) =>
  `(SELECT group_concat(name, ', ') FROM (SELECT x.name FROM ${table} x WHERE x.id IN (SELECT value FROM json_each(p.${column})) ORDER BY x.sort, x.name))`;

/**
 * Verzeichnis aller aktiven Mitglieder (F-MEM-01 AK1). ?1 = Suchtext (Name), ?2/?3/?4 = Rudel/Abteilung/Rolle oder '';
 * als Rolle gilt auch `CLUB_ADMIN`.
 * Zum Rudel zählen die offenen Rudel der Person (Projektion) und die Rudel, in denen ich ebenfalls bin.
 */
export const Q_DIRECTORY = `
  SELECT p.id, p.display_name, p.first_name, p.last_name, p.avatar_color, p.joined_year, p.department_ids, p.role_ids,
         EXISTS (SELECT 1 FROM member m WHERE m.id = p.id AND m.is_club_admin = 1) AS is_club_admin,
         ${NAMES_OF('department_ids', 'department')} AS departments, ${NAMES_OF('role_ids', 'club_role')} AS roles
  FROM sync_member_public p
  WHERE (?1 = '' OR p.display_name LIKE '%' || ?1 || '%' OR p.first_name LIKE '%' || ?1 || '%' OR p.last_name LIKE '%' || ?1 || '%'
         OR p.first_name || ' ' || p.last_name LIKE '%' || ?1 || '%' OR p.last_name || ' ' || p.first_name LIKE '%' || ?1 || '%')
    AND (?2 = '' OR EXISTS (SELECT 1 FROM json_each(p.rudel_ids) j WHERE j.value = ?2)
         OR EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = ?2 AND rm.member_id = p.id))
    AND (?3 = '' OR EXISTS (SELECT 1 FROM json_each(p.department_ids) j WHERE j.value = ?3))
    AND (?4 = '' OR EXISTS (SELECT 1 FROM json_each(p.role_ids) j WHERE j.value = ?4)
         OR (?4 = '${CLUB_ADMIN}' AND EXISTS (SELECT 1 FROM member m WHERE m.id = p.id AND m.is_club_admin = 1)))
  ORDER BY p.last_name COLLATE NOCASE, p.first_name COLLATE NOCASE`;

/** Rudel zum Filtern: alle, die ich kenne (offene und „auf Anfrage“ sowie meine), ohne „Alle Mitglieder“ und Archiviertes. */
export const Q_DIRECTORY_RUDEL = `SELECT id, name FROM rudel WHERE kind <> 'all_members' AND archived_at IS NULL ORDER BY name`;

/** Vereinsrollen, die im Profil erscheinen (show_in_profile), zum Filtern. */
export const Q_PROFILE_ROLES = `SELECT id, name FROM club_role WHERE show_in_profile = 1 ORDER BY sort, name`;

/** Ansprechpersonen und Rollenblatt (F-MEM-06), ausgewertet in `contacts.ts`. */
export const Q_CONTACT_ROLES = `SELECT id, name, description, show_as_contact FROM club_role WHERE show_in_profile = 1 ORDER BY sort, name`;

/** Sichtbare Personen mit Rolle oder Admin-Recht; die Projektion enthält nur, wen andere sehen (`member.listed`). */
export const Q_CONTACT_PEOPLE = `
  SELECT p.id, p.display_name, p.first_name, p.last_name, p.avatar_color, p.role_ids, m.is_club_admin, m.app_help,
         ${NAMES_OF('department_ids', 'department')} AS departments
  FROM sync_member_public p LEFT JOIN member m ON m.id = p.id
  WHERE json_array_length(coalesce(p.role_ids, '[]')) > 0 OR m.is_club_admin = 1`;

/** Kopf eines Profils (F-MEM-02 AK1) samt Namen von Abteilungen und Rollen. */
export const Q_PROFILE = `
  SELECT p.id, p.display_name, p.first_name, p.last_name, p.avatar_color, p.joined_year, p.fields, p.role_ids,
         EXISTS (SELECT 1 FROM member m WHERE m.id = p.id AND m.is_club_admin = 1) AS is_club_admin,
         ${NAMES_OF('department_ids', 'department')} AS departments, ${NAMES_OF('role_ids', 'club_role')} AS roles
  FROM sync_member_public p WHERE p.id = ?1`;

/** Felder „nur meine Rudel“ dieser Person aus allen gemeinsamen Rudeln (nur Rudel, in denen ich bin, kommen aufs Gerät). */
export const Q_PROFILE_RUDEL_FIELDS = `SELECT rudel_id, fields FROM sync_member_rudel_field WHERE member_id = ?1`;

/** Rudel der Person: ihre offenen Rudel und die, in denen wir beide sind (F-MEM-02 AK1). ?1 = Person, ?2 = ich. */
export const Q_PROFILE_RUDEL = `
  SELECT r.id, r.name, r.color, r.visibility,
         (SELECT role FROM rudel_membership t WHERE t.rudel_id = r.id AND t.member_id = ?1) AS role
  FROM rudel r
  WHERE r.kind <> 'all_members' AND r.archived_at IS NULL AND (
    EXISTS (SELECT 1 FROM sync_member_public p, json_each(p.rudel_ids) j WHERE p.id = ?1 AND j.value = r.id)
    OR (EXISTS (SELECT 1 FROM rudel_membership t WHERE t.rudel_id = r.id AND t.member_id = ?1)
        AND EXISTS (SELECT 1 FROM rudel_membership m WHERE m.rudel_id = r.id AND m.member_id = ?2)))
  ORDER BY r.name`;

export const Q_MY_PROFILE_FIELDS = `SELECT field, value, visibility, origin, updated_at FROM member_profile_field WHERE member_id = ?1`;

/** Einwilligungsnachweis der eigenen Freigaben, neueste zuerst (F-MEM-03 AK4). */
export const Q_MY_CONSENT_LOG = `
  SELECT id, field, old_visibility, new_visibility, at FROM consent_log WHERE member_id = ?1 ORDER BY at DESC LIMIT 50`;

// ------------------------------------------------------------------ Umfragen (F-POLL)

/** Eine Umfrage mit Zahlen (falls freigegeben) und eigener Stimme; ?2 = ich. */
export const Q_POLL = `
  SELECT p.id, p.conversation_id, p.created_by, p.kind, p.question, p.multi, p.allow_add_options, p.anonymous, p.results_visibility,
         p.deadline, p.closed_at, p.remind_before_deadline, p.secret, r.counts, r.voters, c.kind AS conv_kind, c.rudel_id,
         (SELECT count(*) FROM poll_vote v WHERE v.poll_id = p.id AND v.member_id = ?2) AS my_votes,
         (SELECT count(*) FROM poll_ballot b WHERE b.poll_id = p.id AND b.member_id = ?2) AS my_ballot,
         (SELECT count(*) FROM poll_option o WHERE o.poll_id = p.id) AS option_count,
         (SELECT count(*) FROM pending_command pc WHERE pc.target_id = p.id) AS pending
  FROM poll p LEFT JOIN poll_result r ON r.id = p.id LEFT JOIN conversation c ON c.id = p.conversation_id
  WHERE p.id = ?1`;

export const Q_POLL_OPTIONS = `SELECT id, label, starts_at, ends_at, all_day, sort FROM poll_option WHERE poll_id = ?1 ORDER BY sort, created_at`;

/** Stimmen, soweit auf dem Gerät: die eigenen immer, fremde nur nicht anonym und freigegeben. */
export const Q_POLL_VOTES = `
  SELECT v.id, v.option_id, v.member_id, v.answer, m.display_name, m.avatar_color
  FROM poll_vote v LEFT JOIN member m ON m.id = v.member_id
  WHERE v.poll_id = ?1 ORDER BY m.display_name`;

/**
 * Startseite (Q_OPEN_POLLS): höchstens so viele offene Umfragen; ohne Frist fallen sie nach `OPEN_POLLS_STALE_DAYS`
 * heraus (im Chat bleiben sie), mit Frist in den nächsten `OPEN_POLLS_SOON_DAYS` Tagen stehen sie vorn.
 */
export const OPEN_POLLS_MAX = 3;
export const OPEN_POLLS_STALE_DAYS = 30;
export const OPEN_POLLS_SOON_DAYS = 3;

/**
 * Startseite (F-HOME AK5): offene Umfragen ohne eigene Stimme, bald endende zuerst (nach Frist), sonst die neuesten.
 * ?1 = ich, ?2 = jetzt, ?3 = jetzt − OPEN_POLLS_STALE_DAYS, ?4 = jetzt + OPEN_POLLS_SOON_DAYS (ISO).
 */
export const Q_OPEN_POLLS = `
  SELECT p.id, p.question, p.kind, p.deadline, p.conversation_id, c.kind AS conv_kind, c.subject, r.name AS rudel_name,
         coalesce(o.title_override, ev.title) AS event_title,
         (SELECT group_concat(mm.display_name, ', ') FROM json_each(c.participant_ids) j
            JOIN member mm ON mm.id = j.value WHERE j.value <> ?1) AS dm_names,
         a.display_name AS author
  FROM poll p
  JOIN message x ON x.id = p.id
  JOIN conversation c ON c.id = p.conversation_id
  LEFT JOIN rudel r ON r.id = c.rudel_id
  LEFT JOIN occurrence o ON o.id = c.occurrence_id
  LEFT JOIN event ev ON ev.id = o.event_id
  LEFT JOIN member a ON a.id = p.created_by
  LEFT JOIN conversation_participant cp ON cp.conversation_id = c.id AND cp.member_id = ?1
  WHERE p.closed_at IS NULL AND (p.deadline IS NULL OR p.deadline > ?2) AND x.deleted_at IS NULL AND ${LIVE('x', '?2')}
    AND (p.deadline IS NOT NULL OR p.created_at > ?3)
    AND coalesce(cp.archived, 0) = 0
    AND NOT EXISTS (SELECT 1 FROM poll_vote v WHERE v.poll_id = p.id AND v.member_id = ?1)
    AND NOT EXISTS (SELECT 1 FROM poll_ballot b WHERE b.poll_id = p.id AND b.member_id = ?1)
  ORDER BY (p.deadline IS NOT NULL AND p.deadline < ?4) DESC,
           CASE WHEN p.deadline < ?4 THEN p.deadline END, p.created_at DESC
  LIMIT ${OPEN_POLLS_MAX}`;

/**
 * Übersicht (F-POLL-04): alle Umfragen auf dem Gerät (90 Tage, wie die Nachrichten), auch aus archivierten Unterhaltungen.
 * Offene zuerst, die mit der nächsten Frist vorn; danach die beendeten, neueste zuerst. ?1 = ich, ?2 = jetzt (ISO).
 */
export const Q_POLLS = `
  SELECT p.id, p.question, p.kind, p.secret, p.deadline, p.conversation_id, c.kind AS conv_kind, c.subject, r.name AS rudel_name,
         coalesce(o.title_override, ev.title) AS event_title,
         (SELECT group_concat(mm.display_name, ', ') FROM json_each(c.participant_ids) j
            JOIN member mm ON mm.id = j.value WHERE j.value <> ?1) AS dm_names,
         a.display_name AS author,
         (p.closed_at IS NULL AND (p.deadline IS NULL OR p.deadline > ?2)) AS open,
         coalesce(p.closed_at, p.deadline) AS ended_at,
         (EXISTS (SELECT 1 FROM poll_vote v WHERE v.poll_id = p.id AND v.member_id = ?1)
          OR EXISTS (SELECT 1 FROM poll_ballot b WHERE b.poll_id = p.id AND b.member_id = ?1)) AS voted
  FROM poll p
  JOIN message x ON x.id = p.id
  JOIN conversation c ON c.id = p.conversation_id
  LEFT JOIN rudel r ON r.id = c.rudel_id
  LEFT JOIN occurrence o ON o.id = c.occurrence_id
  LEFT JOIN event ev ON ev.id = o.event_id
  LEFT JOIN member a ON a.id = p.created_by
  WHERE x.deleted_at IS NULL AND ${LIVE('x', '?2')}
  ORDER BY open DESC, CASE WHEN open THEN coalesce(p.deadline, '9999') END, coalesce(ended_at, p.created_at) DESC, p.created_at DESC`;

/** Hinweis, ob ich in einem Rudel Umfragen anlegen darf (F-RUD-06; verbindlich entscheidet der Server). ?1 = Rudel, ?2 = ich. */
export const Q_CAN_CREATE_POLL = `
  SELECT (coalesce((SELECT role FROM rudel_membership WHERE rudel_id = ?1 AND member_id = ?2), '') = 'admin'
          OR coalesce((SELECT is_club_admin FROM member WHERE id = ?2), 0) = 1
          OR EXISTS (SELECT 1 FROM rudel_capability_grant g WHERE g.rudel_id = ?1 AND g.capability = 'POLL_CREATE'
                     AND (g.subject_type = 'all_members' OR (g.subject_type = 'member' AND g.subject_id = ?2)
                          OR (g.subject_type = 'role' AND g.subject_id IN (SELECT club_role_id FROM member_role WHERE member_id = ?2)))))
         AS allowed`;

/** Eigene Gruppen, in denen ich Themen anlegen darf (F-RUD-06; verbindlich entscheidet der Server). ?1 = ich. */
export const Q_TOPIC_GROUPS = `
  SELECT rm.rudel_id FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
  WHERE rm.member_id = ?1 AND r.archived_at IS NULL
    AND (rm.role = 'admin' OR coalesce((SELECT is_club_admin FROM member WHERE id = ?1), 0) = 1
         OR EXISTS (SELECT 1 FROM rudel_capability_grant g WHERE g.rudel_id = rm.rudel_id AND g.capability = 'TOPIC_CREATE'
                    AND (g.subject_type = 'all_members' OR (g.subject_type = 'member' AND g.subject_id = ?1)
                         OR (g.subject_type = 'role' AND g.subject_id IN (SELECT club_role_id FROM member_role WHERE member_id = ?1)))))`;

// ---- Moderation (F-CHAT-08)

/** Eigene Meldungen mit Ziel und Ergebnis (Profil → Meine Meldungen); Text des Ziels, soweit lokal vorhanden. */
export const Q_MY_REPORTS = `
  SELECT r.id, r.target_type, r.target_id, r.reason, r.status, r.outcome, r.decidable, r.created_at, r.decided_at,
         CASE r.target_type WHEN 'message' THEN (SELECT body FROM message WHERE id = r.target_id)
                            WHEN 'member_profile' THEN (SELECT display_name FROM member WHERE id = r.target_id)
                            WHEN 'news_post' THEN (SELECT title FROM news_post WHERE id = r.target_id)
                            WHEN 'attachment' THEN (SELECT name FROM attachment WHERE id = r.target_id) END AS target_text
  FROM report r WHERE r.reporter_id = ? ORDER BY r.created_at DESC`;

/** IDs der Inhalte, die ich gemeldet habe: für mich zugeklappt (AK2). */
export const Q_MY_REPORTED_TARGETS = `SELECT target_id FROM report WHERE reporter_id = ? AND target_type = ?`;

/** Verhaltensregeln und ob ich die aktuelle Version bestätigt habe (AK10). */
export const Q_RULES = `
  SELECT r.version, r.body, r.contact, r.updated_at,
         EXISTS (SELECT 1 FROM rules_acceptance a WHERE a.member_id = ? AND a.rules_version = r.version) AS accepted
  FROM club_rules r LIMIT 1`;

/** Eigene, nicht aufgehobene Sanktionen; aktiv ist eine Schreibsperre bis `until`. */
export const Q_MY_SANCTIONS = `SELECT id, kind, rudel_id, until, reason, created_at FROM member_sanction WHERE member_id = ? ORDER BY created_at DESC`;


// ---------------------------------------------------------------- Neuigkeiten (F-NEWS)

/** So lange steht „Wichtig“ oben auf „Heute“, wenn niemand ein Ende gewählt hat. */
export const NEWS_IMPORTANT_DAYS = 14;
/** Ende von „Wichtig“ im Format der übrigen Zeitstempel (Millisekunden, Z), damit der Textvergleich stimmt. */
const newsImportantEnd = (n: string) => `coalesce(${n}.important_until, strftime('%Y-%m-%dT%H:%M:%fZ', ${n}.published_at, '+${NEWS_IMPORTANT_DAYS} days'))`;

/** `me`: Parameter der eigenen ID; Neuigkeiten blockierter Personen klappt die App zu, außer „Wichtig“ */
const newsColumns = (me: string) => `n.id, n.title, n.body, n.audience, (SELECT json_group_array(value) FROM ${newsTargets('n')}) AS rudel_ids, n.pinned_until, n.important, n.important_until, n.comments_enabled, n.publish_at,
  n.published, n.published_at, n.author_id, n.edited_at, n.moderated_at, n.created_at, a.display_name AS author_name, a.avatar_color AS author_color,
  (n.published = 1 AND n.pinned_until > ?2) AS pinned,
  (n.published = 1 AND n.important = 1 AND ${newsImportantEnd('n')} > ?2) AS important_now,
  (SELECT group_concat(r.name, ', ') FROM ${newsTargets('n')} j JOIN rudel r ON r.id = j.value) AS rudel_names,
  (SELECT count(*) FROM news_reaction x WHERE x.news_post_id = n.id) AS reaction_count,
  (SELECT count(*) FROM message m JOIN conversation c ON c.id = m.conversation_id
     WHERE c.kind = 'news' AND c.news_post_id = n.id AND m.deleted_at IS NULL AND m.system_type IS NULL) AS comment_count,
  (n.important = 0 AND EXISTS (SELECT 1 FROM member_block b WHERE b.member_id = ${me} AND b.blocked_member_id = n.author_id)) AS blocked`;

/**
 * Startseite (F-HOME AK4, F-NEWS-02 AK1): angeheftete, wichtige bis zu ihrem Ende und dazu die neuesten drei nicht angehefteten. „Angeheftet bis“ wertet
 * das Gerät mit ?2 = jetzt aus (reine Anzeige, ohne Folgen für Rechte). ?1 = ich.
 */
export const Q_NEWS_HOME = `
  SELECT ${newsColumns('?1')}
  FROM news_post n LEFT JOIN member a ON a.id = n.author_id
  WHERE n.published = 1 AND (n.pinned_until > ?2 OR (n.important = 1 AND ${newsImportantEnd('n')} > ?2)
    OR n.id IN (SELECT id FROM news_post WHERE published = 1 AND (pinned_until IS NULL OR pinned_until <= ?2)
      ORDER BY published_at DESC LIMIT 3))
  ORDER BY pinned DESC, n.published_at DESC`;

/** Feed „Alle Neuigkeiten“: veröffentlichte, neueste zuerst, angeheftete oben; ?3 = Rudel-Filter ('' = alle). */
export const Q_NEWS_FEED = `
  SELECT ${newsColumns('?1')}
  FROM news_post n LEFT JOIN member a ON a.id = n.author_id
  WHERE n.published = 1 AND (?3 = '' OR EXISTS (SELECT 1 FROM ${newsTargets('n')} j WHERE j.value = ?3))
  ORDER BY pinned DESC, n.published_at DESC
  LIMIT 200`;

/** Eigene Entwürfe und geplante Neuigkeiten (nur die verfassende Person hat sie auf dem Gerät). */
export const Q_NEWS_DRAFTS = `
  SELECT ${newsColumns('?1')}
  FROM news_post n LEFT JOIN member a ON a.id = n.author_id
  WHERE n.published = 0 AND n.author_id = ?1
  ORDER BY coalesce(n.publish_at, '9999'), n.created_at DESC`;

/** Rudel, die im Feed als Filter taugen: meine, an die es Neuigkeiten gibt. */
export const Q_NEWS_FILTER_RUDEL = `
  SELECT r.id, r.name FROM rudel r
  WHERE EXISTS (SELECT 1 FROM news_post n WHERE n.published = 1 AND r.id IN ${newsTargets('n')}) ORDER BY r.name`;

/** Eine Neuigkeit; ?1 = ID, ?2 = jetzt, ?3 = ich. */
export const Q_NEWS_POST = `
  SELECT ${newsColumns('?3')},
         (SELECT json_group_array(json_object('emoji', emoji, 'member_id', member_id)) FROM news_reaction x WHERE x.news_post_id = n.id) AS reactions,
         (SELECT count(*) FROM pending_command p WHERE p.target_id = n.id) AS pending
  FROM news_post n LEFT JOIN member a ON a.id = n.author_id
  WHERE n.id = ?1`;

/**
 * Rudel, in denen ich Neuigkeiten schreiben darf (NEWS_POST, SPEC.md § 4.2; nur als Hinweis, der Server prüft): Rudel-Admin,
 * Vereins-Admin als Mitglied oder ein passender Grant. Das Rudel „Alle Mitglieder“ steht für die Zielgruppe „Verein“.
 */
export const Q_NEWS_TARGETS = `
  SELECT r.id, r.name, r.kind FROM rudel_membership rm JOIN rudel r ON r.id = rm.rudel_id
  WHERE rm.member_id = ?1 AND r.archived_at IS NULL AND (
    rm.role = 'admin' OR coalesce((SELECT is_club_admin FROM member WHERE id = ?1), 0) = 1
    OR EXISTS (SELECT 1 FROM rudel_capability_grant g WHERE g.rudel_id = r.id AND g.capability = 'NEWS_POST'
               AND (g.subject_type = 'all_members' OR (g.subject_type = 'member' AND g.subject_id = ?1)
                    OR (g.subject_type = 'role' AND g.subject_id IN (SELECT club_role_id FROM member_role WHERE member_id = ?1)))))
  ORDER BY r.kind = 'all_members' DESC, r.name`;

/** Darf ich „Wichtig“ verschicken (Vereinsrolle mit Freigabe)? Nur Hinweis; die Empfängerzahl kommt vom Server. */
export const Q_MAY_SEND_IMPORTANT = `
  SELECT count(*) AS n FROM member_role mr JOIN club_role r ON r.id = mr.club_role_id WHERE mr.member_id = ?1 AND r.may_send_important = 1`;

/**
 * Darf ich die Teilnehmerliste exportieren (F-RSVP-05 AK2, § 4.3)? Verantwortliche des Termins oder Einzeltermins und
 * Admins eines Rudels des Termins (nicht bei Teilnehmerliste nur für Verantwortliche); nur Hinweis für den Knopf, die
 * Prüfung macht der Server.
 */
export const Q_CAN_EXPORT_PARTICIPANTS = `
  SELECT ((SELECT count(*) FROM event_responsible er WHERE er.event_id = o.event_id AND er.member_id = ?2)
          + (SELECT count(*) FROM json_each(coalesce(o.responsible_ids, '[]')) j WHERE j.value = ?2)
          + (SELECT count(*) FROM ${eventTargets('e')} r
               JOIN rudel_membership rm ON rm.rudel_id = r.value AND rm.member_id = ?2 AND rm.role = 'admin'
             WHERE e.participants_visibility <> 'responsible')) > 0 AS may_export
  FROM occurrence o JOIN event e ON e.id = o.event_id WHERE o.id = ?1`;

// ---------------------------------------------------------------- Integrationen (SPEC-plattform § 4.4)

/**
 * Bausteine abgeschalteter und nicht freigegebener Plugins bleiben im Sync; ausgeblendet wird nach `GET /plugins/off`, zuletzt gespeichert von
 * `storePluginsOff`. Ohne gespeicherte Antwort (älterer Server) bleibt alles sichtbar.
 */
const EXT_ON = `namespace NOT IN (SELECT value FROM json_each((SELECT body FROM server_answer WHERE id = '${PLUGINS_OFF}')))`;

/** Karten der Startseite: am Verein, an meinen Rudeln oder an mir (was ankommt, entscheidet der Sync). */
export const Q_EXT_HOME_CARDS = `
  SELECT id, namespace, type, key, owner_type, owner_id, data, source_name, names_sender FROM extension_record
  WHERE type = 'ui.card' AND ${EXT_ON} AND (owner_type = 'club' OR (owner_type = 'rudel' AND owner_id IN (SELECT rudel_id FROM rudel_membership WHERE member_id = ?1))
                             OR (owner_type = 'member' AND owner_id = ?1))`;

/** Abschnitte eines Termins: am Vorkommen selbst oder an seiner Serie. */
export const Q_EXT_SECTIONS = `
  SELECT id, namespace, type, key, owner_type, owner_id, data, source_name, names_sender FROM extension_record
  WHERE type = 'ui.section' AND ${EXT_ON} AND ((owner_type = 'occurrence' AND owner_id = ?1)
                                 OR (owner_type = 'event' AND owner_id = (SELECT event_id FROM occurrence WHERE id = ?1)))`;

/** Menüeinträge (Profil → Integrationen). */
export const Q_EXT_MENU = `
  SELECT id, namespace, type, key, owner_type, owner_id, data, source_name FROM extension_record
  WHERE type = 'ui.menu' AND ${EXT_ON} AND (owner_type = 'club' OR (owner_type = 'rudel' AND owner_id IN (SELECT rudel_id FROM rudel_membership WHERE member_id = ?1))
                             OR (owner_type = 'member' AND owner_id = ?1))`;

/** Datensätze einer Plugin-Sammlung mit `sync: true`, neueste zuerst; ?3 NULL = an allen Besitzern, die ich sehe. */
export const Q_PLUGIN_RECORDS = `
  SELECT id, data, EXISTS (SELECT 1 FROM extension_record_own o WHERE o.id = extension_record.id) AS mine FROM extension_record
  WHERE namespace = ?1 AND type = ?2 AND (?3 IS NULL OR (owner_type = ?3 AND owner_id IS ?4))
  ORDER BY created_at DESC, id DESC`;

/**
 * Was darf ich mit Datensätzen eines Plugins an diesem Besitzer? Spiegel von `cf_plugin_may`, gemeinsame Fälle in
 * `server/tests/plugin_records/owners.json`; der Server entscheidet. ?1 Art, ?2 ID, ?3 freigegebene Gruppen als JSON
 * (NULL = nicht beschränkt, leer = nirgends), ?4 ich, ?5 Schreibrecht über eine Plugin-Rolle, ?6 ohne Rolle schreibt nur, wer den Besitzer
 * bearbeiten darf.
 *
 * `can_read`: nie an Privatem. `approved`: Die Freigabe erlaubt hier neue Einträge. `can_create`: dazu Mitgliedschaft oder
 * Bearbeitungsrecht; die Rolle ersetzt nur das, nie die Freigabe. Ein Termin auf dem Gerät ist einer, den ich sehe.
 * `event.rudel_ids` enthält nur nicht private Ziele.
 */
export const Q_PLUGIN_OWNER = `
  WITH me AS (SELECT coalesce((SELECT is_club_admin FROM member WHERE id = ?4), 0) AS admin),
    mine AS (SELECT rudel_id, role FROM rudel_membership WHERE member_id = ?4),
    grp AS (SELECT id, archived_at IS NULL AND (?3 IS NULL OR id IN (SELECT value FROM json_each(?3))) AS free FROM rudel WHERE visibility <> 'private'),
    ev AS (
      SELECT e.id, e.visibility = 'club' AS club, coalesce(e.rudel_ids, '[]') AS rudel_ids, e.created_by, e.responsible_ids,
             CASE ?1 WHEN 'occurrence' THEN (SELECT responsible_ids FROM occurrence WHERE id = ?2) END AS occ_responsible
      FROM event e WHERE ?1 IN ('event', 'occurrence') AND e.visibility <> 'private'
        AND e.id = CASE ?1 WHEN 'event' THEN ?2 ELSE (SELECT event_id FROM occurrence WHERE id = ?2) END),
    own AS (
      SELECT 1 AS can_read, ?3 IS NULL AS approved, 1 AS member, 0 AS edit WHERE ?1 = 'club'
      UNION ALL
      SELECT 1, ?3 IS NULL OR EXISTS (SELECT 1 FROM grp WHERE free AND (?5 OR id IN (SELECT rudel_id FROM mine))), 1, 0 WHERE ?1 = 'member' AND ?2 = ?4
      UNION ALL
      SELECT 1, free, id IN (SELECT rudel_id FROM mine), me.admin OR id IN (SELECT rudel_id FROM mine WHERE role = 'admin')
      FROM grp, me WHERE ?1 = 'rudel' AND id = ?2
      UNION ALL
      SELECT 1, ?3 IS NULL OR (club AND EXISTS (SELECT 1 FROM grp WHERE free)) OR EXISTS (SELECT 1 FROM json_each(rudel_ids) WHERE value IN (SELECT value FROM json_each(?3))), 1,
             me.admin OR created_by IS ?4 OR ?4 IN (SELECT value FROM json_each(coalesce(responsible_ids, '[]')))
             OR ?4 IN (SELECT value FROM json_each(coalesce(occ_responsible, '[]')))
             OR EXISTS (SELECT 1 FROM ${eventTargets('ev')} t JOIN mine ON mine.rudel_id = t.value WHERE mine.role = 'admin')
      FROM ev, me WHERE club OR rudel_ids <> '[]')
  SELECT can_read, approved, approved AND (?5 OR CASE WHEN ?6 THEN edit ELSE member END) AS can_create FROM own`;

/** Personenfeld eines Plugin-Formulars, auch ich selbst; in ?1 steht ein Backslash vor `%`, `_` und Backslash. */
export const Q_PLUGIN_MEMBERS = `
  SELECT id, display_name FROM member
  WHERE status = 'active' AND display_name LIKE '%' || ?1 || '%' ESCAPE '\\'
  ORDER BY display_name LIMIT 8`;

// ------------------------------------------------------------------------------------------------- Anhänge

/** Spalten eines Anhangs samt Strecke (GPX); `pending` > 0, solange `attachment.add` noch nicht beim Server ist. */
const ATTACHMENT_COLUMNS = `
  a.id, a.file_id, a.owner_type, a.owner_id, a.kind, a.mime, a.size, a.name, a.width, a.height, a.has_preview, a.sort,
  a.created_by, a.created_at, a.review_state, a.video_status, a.duration_ms,
  r.id AS route_id, r.name AS route_name, r.status AS route_status, r.distance_m, r.ascent_m, r.descent_m, r.ele_min,
  r.ele_max, r.is_loop, r.start_lat, r.start_lon, r.end_lat, r.end_lon, r.line, r.profile, r.point_count, r.trimmed_m,
  r.had_timestamps AS route_had_timestamps,
  (SELECT count(*) FROM pending_command p WHERE p.target_id = a.id) AS pending`;

/** Anhänge eines Besitzers; ?1 = owner_type, ?2 = owner_id. */
export const Q_ATTACHMENTS_OF_OWNER = `
  SELECT ${ATTACHMENT_COLUMNS}
  FROM attachment a LEFT JOIN route r ON r.attachment_id = a.id
  WHERE a.owner_type = ?1 AND a.owner_id = ?2
  ORDER BY a.sort, a.created_at`;

/** Anhänge eines Termins und seines Events (F-EVT-10); ?1 = Termin, ?2 = Event. Die Strecken-Regel wendet `mergeOccurrenceAttachments` an. */
export const Q_ATTACHMENTS_OF_OCCURRENCE = `
  SELECT ${ATTACHMENT_COLUMNS}
  FROM attachment a LEFT JOIN route r ON r.attachment_id = a.id
  WHERE (a.owner_type = 'occurrence' AND a.owner_id = ?1) OR (a.owner_type = 'event' AND a.owner_id = ?2)
  ORDER BY a.owner_type = 'occurrence' DESC, a.sort, a.created_at`;

/** Anhänge aller Nachrichten einer Unterhaltung (F-CHAT-03 AK7); ?1 = Unterhaltung. */
export const Q_ATTACHMENTS_OF_CONVERSATION = `
  SELECT ${ATTACHMENT_COLUMNS}
  FROM message m JOIN attachment a ON a.owner_type = 'message' AND a.owner_id = m.id
  LEFT JOIN route r ON r.attachment_id = a.id
  WHERE m.conversation_id = ?1
  ORDER BY a.sort, a.created_at`;

/** Nachrichten mit Bildern in einer Unterhaltung, zum Blättern in der Großansicht; ?1 = Unterhaltung. */
export const Q_IMAGE_MESSAGES = `
  SELECT m.id, m.author_id, p.display_name, m.created_at, m.deleted_at, m.moderation_state, m.expires_at
  FROM message m LEFT JOIN member p ON p.id = m.author_id
  WHERE m.conversation_id = ?1
    AND EXISTS (SELECT 1 FROM attachment a WHERE a.owner_type = 'message' AND a.owner_id = m.id AND a.kind = 'image')`;

/** Profilbilder aller Mitglieder, die eines haben: eine Abfrage für alle Avatare in Listen (F-MEM-04); ?1 = ich. Ausgeblendete sieht nur die Person selbst. */
export const Q_MEMBER_PHOTOS = `
  SELECT owner_id AS member_id, id FROM attachment
  WHERE owner_type = 'member' AND kind = 'image' AND (coalesce(review_state, 'ok') = 'ok' OR created_by = ?1) ORDER BY created_at`;

/** Eigene Bilder der Gruppen (F-RUD-05 AK5), eine Abfrage für alle Kacheln; ?1 = ich. Ausgeblendete sieht nur, wer sie hochgeladen hat. */
export const Q_GROUP_IMAGES = `
  SELECT owner_id AS rudel_id, id FROM attachment
  WHERE owner_type = 'rudel' AND kind = 'image' AND (coalesce(review_state, 'ok') = 'ok' OR created_by = ?1) ORDER BY created_at`;

/** Erstes Bild je Neuigkeit für das Vorschaubild auf Karten; ?1 = ich. Eigene ausgeblendete bleiben (deren Zeile kommt ohne `has_preview`), sonst verriete die Lücke die Meldung. */
export const Q_NEWS_THUMBS = `
  SELECT owner_id AS news_post_id, id FROM attachment
  WHERE owner_type = 'news_post' AND kind = 'image'
    AND ((has_preview = 1 AND coalesce(review_state, 'ok') = 'ok') OR (created_by = ?1 AND review_state <> 'ok')) ORDER BY sort, created_at`;

// ------------------------------------------------------------------------------------------------- Suche

/*
 * Anreicherung der Server-Treffer vom Gerät (Suche): Der Server liefert IDs, Ausschnitt und Fundart; Namen, Farben,
 * eigene Antwort, Plätze und Strecken stehen schon lokal. Fehlt eine Zeile (außerhalb des Sync-Fensters), zeigt die App
 * den Treffer schlicht. ?n = JSON-Array der IDs.
 */

/** Einzeltermine der Treffer wie im Kalender, dazu Antwortregeln und die Linie der Strecke; ?1 = ich, ?2 = IDs. */
export const Q_SEARCH_OCCURRENCES = `
  SELECT o.id, o.start_at, o.end_at, o.cancelled_at,
         coalesce(o.title_override, e.title) AS title, coalesce(o.location_override, e.location) AS location, coalesce(o.meeting_override, e.meeting) AS meeting,
         coalesce(o.capacity_override, e.capacity) AS capacity, e.id AS event_id, e.allow_maybe, e.rsvp_deadline_min, o.rsvp_opens_at,
         c.status AS my_status, c.waitlist_pos AS my_waitlist_pos,
         s.going, s.maybe, s.waitlist, s.guests, e.min_participants,
         (SELECT count(*) FROM pending_command p WHERE p.target_id = o.id) AS pending,
         e.color, ${EVENT_GROUPS}, ${RIDE_SUMMARY('?1')}, ${ROUTE_BADGE('o.id', 'e.id')},
         (SELECT r.line FROM route r WHERE r.status = 'ok'
            AND ((r.owner_type = 'occurrence' AND r.owner_id = o.id) OR (r.owner_type = 'event' AND r.owner_id = e.id))
            ORDER BY r.owner_type = 'occurrence' DESC, r.created_at LIMIT 1) AS route_line
  FROM occurrence o
  JOIN event e ON e.id = o.event_id
  LEFT JOIN commitment c ON c.occurrence_id = o.id AND c.member_id = ?1
  LEFT JOIN occurrence_stats s ON s.id = o.id
  WHERE o.id IN (SELECT value FROM json_each(?2))`;

/** Unterhaltungen der Nachrichtentreffer mit dem, was `conversationTitle` braucht; ?1 = ich, ?2 = IDs. */
export const Q_SEARCH_CONVERSATIONS = `
  SELECT c.id, c.kind, c.subject, r.name AS rudel_name, r.color AS rudel_color,
         coalesce(o.title_override, ev.title) AS event_title, o.start_at AS event_start, n.title AS news_title,
         (SELECT group_concat(mm.display_name, ', ') FROM json_each(c.participant_ids) j
            JOIN member mm ON mm.id = j.value WHERE j.value <> ?1 AND c.kind = 'dm') AS dm_names
  FROM conversation c
  LEFT JOIN rudel r ON r.id = c.rudel_id
  LEFT JOIN ride rd ON rd.id = c.ride_id
  LEFT JOIN occurrence o ON o.id = coalesce(c.occurrence_id, rd.occurrence_id)
  LEFT JOIN event ev ON ev.id = o.event_id
  LEFT JOIN news_post n ON n.id = c.news_post_id
  WHERE c.id IN (SELECT value FROM json_each(?2))`;

// Suche auf dem Gerät (Entwurf „Suche verfeinern“, A1): sofort beim Tippen und auch offline, für das, was im Sync liegt.
// ?1 = je Suchwort eine Liste aus Wort und Synonymen (`wordGroups`): Von jeder muss eines vorkommen, irgendwo im Text (wie
// `instr`); Synonyme mitten im Wort sortiert `matchOf` danach aus. SQLite senkt nur ASCII; große Umlaute von Hand.
const LOW = (expr: string) => `lower(replace(replace(replace(${expr}, 'Ä', 'ä'), 'Ö', 'ö'), 'Ü', 'ü'))`;
const ALL_WORDS = (hay: string) => `NOT EXISTS (SELECT 1 FROM json_each(?1) g WHERE NOT EXISTS (SELECT 1 FROM json_each(g.value) w WHERE instr(${LOW(hay)}, w.value) > 0))`;
const RANGE = (col: string) => `(?2 IS NULL OR ${col} >= ?2) AND (?3 IS NULL OR ${col} < ?3)`;

/**
 * Einzeltermine, deren Titel, Beschreibung oder Ort alle Wörter enthält; ?1 = Wörter mit Synonymen (JSON), ?2/?3 = Zeitraum (ISO,
 * Ende ausschließlich) oder NULL, ?4 = Person (angelegt oder verantwortlich), ?5 = Gruppe, ?6 = jetzt. Je Event nimmt
 * die App den ersten (kommend vor vergangen, wie `NEXT_OCCURRENCE` auf dem Server).
 */
export const Q_LOCAL_SEARCH_OCCURRENCES = `
  SELECT o.id AS occurrence_id, e.id AS event_id, coalesce(o.title_override, e.title) AS title,
         coalesce(o.description_override, e.description, '') AS description,
         coalesce(o.location_override, e.location, '') AS location, o.start_at
  FROM occurrence o JOIN event e ON e.id = o.event_id
  WHERE ${ALL_WORDS("coalesce(o.title_override, e.title, '') || ' ' || coalesce(o.description_override, e.description, '') || ' ' || coalesce(o.location_override, e.location, '')")}
    AND ${RANGE('o.start_at')}
    AND (?4 IS NULL OR e.created_by = ?4 OR EXISTS (SELECT 1 FROM json_each(coalesce(e.responsible_ids, '[]')) r WHERE r.value = ?4))
    AND (?5 IS NULL OR EXISTS (SELECT 1 FROM ${eventTargets('e')} g WHERE g.value = ?5))
  ORDER BY o.end_at < ?6, CASE WHEN o.end_at >= ?6 THEN o.start_at END, o.start_at DESC
  LIMIT 300`;

/** Nachrichten mit allen Wörtern, neueste zuerst; Parameter wie oben, Gruppe über den Kanal bzw. das Thema. Ohne
 * System-, gelöschte, abgelaufene und von der Moderation verborgene Nachrichten. */
export const Q_LOCAL_SEARCH_MESSAGES = `
  SELECT m.id, m.conversation_id, m.body, m.author_id, m.source_name, m.created_at
  FROM message m LEFT JOIN conversation c ON c.id = m.conversation_id
  WHERE m.deleted_at IS NULL AND m.system_type IS NULL AND (m.expires_at IS NULL OR m.expires_at > ?6)
    AND coalesce(m.moderation_state, '') NOT IN ('removed', 'hidden', 'under_review')
    AND ${ALL_WORDS("coalesce(m.body, '')")}
    AND ${RANGE('m.created_at')}
    AND (?4 IS NULL OR m.author_id = ?4) AND (?5 IS NULL OR c.rudel_id = ?5)
  ORDER BY m.created_at DESC
  LIMIT 50`;

/** Veröffentlichte Neuigkeiten (und eigene Entwürfe) mit allen Wörtern in Titel oder Text; ?7 = ich. */
export const Q_LOCAL_SEARCH_NEWS = `
  SELECT n.id, n.title, n.body, n.author_id, n.published_at
  FROM news_post n
  WHERE (n.published = 1 OR n.author_id = ?7)
    AND ${ALL_WORDS("coalesce(n.title, '') || ' ' || coalesce(n.body, '')")}
    AND ${RANGE('n.published_at')}
    AND (?4 IS NULL OR n.author_id = ?4)
    AND (?5 IS NULL OR EXISTS (SELECT 1 FROM ${newsTargets('n')} g WHERE g.value = ?5))
  ORDER BY n.published_at DESC
  LIMIT 30`;

/** Namen und Titel auf dem Gerät, aus denen „Meintest du …“ ähnliche Wörter nimmt; keine Nachrichtentexte. */
export const Q_SEARCH_VOCABULARY = `
  SELECT title AS text FROM event WHERE title IS NOT NULL
  UNION ALL SELECT name FROM rudel WHERE archived_at IS NULL
  UNION ALL SELECT display_name FROM member WHERE display_name IS NOT NULL
  UNION ALL SELECT title FROM news_post WHERE published = 1 AND title IS NOT NULL`;

/** Wer zuletzt geschrieben hat, als Beispiel für „von …“ auf der leeren Suche; ?1 = ich. */
export const Q_RECENT_WRITERS = `
  SELECT m.id, m.display_name AS name, max(x.created_at) AS at
  FROM message x JOIN member m ON m.id = x.author_id
  WHERE x.author_id <> ?1 AND x.deleted_at IS NULL AND x.system_type IS NULL
  GROUP BY m.id ORDER BY at DESC LIMIT 5`;

export const Q_RECENT_SEARCHES = 'SELECT id, term FROM recent_search ORDER BY searched_at DESC';

/** Schnellzugriff der Suche: Einzeltermine eines Zeitraums auf dem Gerät; ?1/?2 = Zeitraum (ISO, Ende ausschließlich). */
export const Q_BROWSE_WEEK = `
  SELECT o.id AS occurrence_id, e.id AS event_id, coalesce(o.title_override, e.title) AS title, '' AS description, o.start_at
  FROM occurrence o JOIN event e ON e.id = o.event_id
  WHERE o.start_at >= ?1 AND o.start_at < ?2
  ORDER BY o.start_at LIMIT 100`;

/** Nachrichten anderer, die mich oder alle erwähnen, neueste zuerst; ?1 = ich, ?2 = jetzt. */
export const Q_BROWSE_MENTIONS = `
  SELECT m.id, m.conversation_id, m.body, m.author_id, m.source_name, m.created_at
  FROM message m
  WHERE m.deleted_at IS NULL AND m.system_type IS NULL AND (m.expires_at IS NULL OR m.expires_at > ?2)
    AND coalesce(m.moderation_state, '') NOT IN ('removed', 'hidden', 'under_review')
    AND m.author_id IS NOT ?1
    AND EXISTS (SELECT 1 FROM json_each(coalesce(m.mention_ids, '[]')) j WHERE j.value = ?1 OR j.value = '*')
  ORDER BY m.created_at DESC LIMIT 50`;

/** Dateien und Strecken auf dem Gerät, neueste zuerst, mit dem Ziel zum Öffnen. Profilbilder zählen nicht; ein Anhang am
 * ganzen Event führt zu dessen nächstem Einzeltermin; ?1 = jetzt. */
export const Q_BROWSE_FILES = `
  SELECT a.id, a.name, a.kind, a.created_by, a.created_at,
         CASE a.owner_type
           WHEN 'occurrence' THEN a.owner_id
           WHEN 'event' THEN (SELECT o.id FROM occurrence o WHERE o.event_id = a.owner_id ORDER BY o.end_at < ?1, abs(julianday(o.start_at) - julianday(?1)) LIMIT 1)
         END AS occurrence_id,
         CASE a.owner_type WHEN 'message' THEN m.conversation_id END AS conversation_id,
         CASE a.owner_type WHEN 'news_post' THEN a.owner_id END AS news_id
  FROM attachment a LEFT JOIN message m ON a.owner_type = 'message' AND m.id = a.owner_id
  WHERE a.owner_type IN ('event', 'occurrence', 'message', 'news_post')
    AND (m.id IS NULL OR (m.deleted_at IS NULL AND (m.expires_at IS NULL OR m.expires_at > ?1)
         AND coalesce(m.moderation_state, '') NOT IN ('removed', 'hidden', 'under_review')))
  ORDER BY a.created_at DESC LIMIT 50`;

/** Mitfahrten der Treffer: wer fährt, Plätze, Belegung; ?1 = IDs. */
export const Q_SEARCH_RIDES = `
  SELECT r.id, r.driver_id, m.display_name AS driver, r.depart_at, r.meeting_point, r.seats, r.taken
  FROM ride r LEFT JOIN member m ON m.id = r.driver_id
  WHERE r.id IN (SELECT value FROM json_each(?1))`;

/** Dateitreffer mit Strecke (GPX) und Vorschau; ?1 = IDs. */
export const Q_SEARCH_ATTACHMENTS = `
  SELECT ${ATTACHMENT_COLUMNS}
  FROM attachment a LEFT JOIN route r ON r.attachment_id = a.id
  WHERE a.id IN (SELECT value FROM json_each(?1))`;
