/**
 * Lokales Schema (SPEC-v2 § 2.3). Spiegelt die synchronisierten Spalten aus deploy/powersync/sync-config.yaml.
 * Zusätzliche Spalten vom Server sind unschädlich (PowerSync speichert Zeilen als JSON, das Schema sind Views).
 */
import { column, Schema, Table } from '@powersync/common';

const member = new Table({
  display_name: column.text,
  first_name: column.text,
  last_name: column.text,
  avatar_color: column.text,
  status: column.text,
  is_club_admin: column.integer,
  /** steht unter „Hilfe zur App“, zählt nur bei Vereins-Admins */
  app_help: column.integer,
});

/** Eigene Profilfelder (F-MEM-03); `value` ist JSON. Fremde Felder stehen nur in den Projektionen unten. */
const member_profile_field = new Table(
  { member_id: column.text, field: column.text, value: column.text, visibility: column.text, /** `source`: aus der Mitgliederquelle, nur lesbar */ origin: column.text, created_at: column.text, updated_at: column.text },
  { indexes: { member: ['member_id'] } },
);

/** Nachweis jeder Änderung einer Freigabe, nur die eigenen Einträge. */
const consent_log = new Table(
  { member_id: column.text, field: column.text, old_visibility: column.text, new_visibility: column.text, at: column.text },
  { indexes: { member: ['member_id'] } },
);

/** Verzeichnis (F-MEM-01/02): eine Zeile pro aktivem Mitglied; die JSON-Spalten sind Listen von IDs bzw. {Feld: Wert}. */
const sync_member_public = new Table({
  display_name: column.text,
  first_name: column.text,
  last_name: column.text,
  avatar_color: column.text,
  joined_year: column.integer,
  department_ids: column.text,
  role_ids: column.text,
  rudel_ids: column.text,
  fields: column.text,
});

/** Felder „nur meine Rudel“ je gemeinsamem Rudel (Bucket pro Rudel). */
const sync_member_rudel_field = new Table(
  { rudel_id: column.text, member_id: column.text, fields: column.text },
  { indexes: { member: ['member_id'], rudel: ['rudel_id'] } },
);

const rudel = new Table({
  name: column.text,
  slug: column.text,
  description: column.text,
  color: column.text,
  icon: column.text,
  visibility: column.text,
  kind: column.text,
  archived_at: column.text,
  department_id: column.text,
  member_count: column.integer,
  /** Terminvorschau für Nicht-Mitglieder eingeschaltet (Migration 0032) */
  preview_events: column.integer,
});

/**
 * Terminvorschau offener Gruppen (Migration 0032): nur Titel und Zeit, je (Einzeltermin, Gruppe) eine Zeile. Eigene
 * Tabelle, damit nichts davon mit echten Terminen verwechselt wird; Ort und Details kennt das Gerät nicht.
 */
const event_preview = new Table(
  {
    occurrence_id: column.text,
    rudel_id: column.text,
    title: column.text,
    all_day: column.integer,
    start_at: column.text,
    end_at: column.text,
    cancelled_at: column.text,
    updated_at: column.text,
  },
  { indexes: { start: ['start_at'], occ: ['occurrence_id'] } },
);

const rudel_membership = new Table(
  { rudel_id: column.text, member_id: column.text, role: column.text, source: column.text, hidden: column.integer },
  { indexes: { member: ['member_id'], rudel: ['rudel_id'] } },
);

const department = new Table({ name: column.text, sort: column.integer });

/** Vereinseigene Orte (F-EVT-09) */
const place = new Table({ name: column.text, address: column.text, lat: column.real, lon: column.real, archived_at: column.text });

/** may_send_important: Rolle darf Neuigkeiten als „Wichtig“ verschicken (F-NEWS-01 AK2) */
const club_role = new Table({ name: column.text, description: column.text, show_in_profile: column.integer, show_as_contact: column.integer, may_send_important: column.integer, sort: column.integer });

const member_role = new Table({ member_id: column.text, club_role_id: column.text }, { indexes: { member: ['member_id'] } });

/** Beitrittsanfragen (F-RUD-03): die eigenen und die der Rudel, in denen ich Admin bin. */
const rudel_join_request = new Table(
  { rudel_id: column.text, member_id: column.text, status: column.text, decided_by: column.text, decided_at: column.text, created_at: column.text },
  { indexes: { rudel: ['rudel_id'], member: ['member_id'] } },
);

/** Capabilities der eigenen Rudel (F-RUD-06). subject_type: all_members | admins | role | member. */
const rudel_capability_grant = new Table(
  { rudel_id: column.text, capability: column.text, subject_type: column.text, subject_id: column.text },
  { indexes: { rudel: ['rudel_id'] } },
);

const event = new Table({
  title: column.text,
  description: column.text,
  location: column.text,
  /** Videotreffen als JSON (`meeting.ts`) */
  meeting: column.text,
  all_day: column.integer,
  local_start: column.text,
  duration_min: column.integer,
  rrule: column.text,
  visibility: column.text,
  participants_visibility: column.text,
  capacity: column.integer,
  min_participants: column.integer,
  waitlist: column.integer,
  allow_maybe: column.integer,
  rsvp_deadline_min: column.integer,
  /** Regel für den Zusagebeginn, nur für Vorlagen im Formular; es gilt `occurrence.rsvp_opens_at` */
  rsvp_open_min: column.integer,
  rsvp_open_days: column.integer,
  rsvp_open_time: column.text,
  /** Dienst oder Plugin, das den Termin angelegt hat („über …“, Migration 0074); bleibt nach dessen Entfernen */
  source_name: column.text,
  color: column.text,
  place_id: column.text,
  /** JSON-Array der Verantwortlichen (nur Anzeige; Rechte prüft der Server) */
  responsible_ids: column.text,
  /** JSON-Array der nicht privaten Ziel-Rudel (nur bei Sichtbarkeit „rudel“, sonst []); private über `event_rudel` */
  rudel_ids: column.text,
  created_by: column.text,
  /** Gäste erlaubt; höchstens so viele pro Zusage (F-RSVP-04) */
  allow_guests: column.integer,
  max_guests: column.integer,
});

const event_responsible = new Table({ event_id: column.text, member_id: column.text }, { indexes: { ev: ['event_id'] } });

/** Ziel-Rudel von Events und Neuigkeiten, nur für eigene Rudel (Migration 0045); gelesen über `eventTargets`/`newsTargets` */
const event_rudel = new Table({ event_id: column.text, rudel_id: column.text }, { indexes: { ev: ['event_id'] } });
const news_post_rudel = new Table({ news_post_id: column.text, rudel_id: column.text }, { indexes: { post: ['news_post_id'] } });

const occurrence = new Table(
  {
    event_id: column.text,
    original_local_date: column.text,
    start_at: column.text,
    end_at: column.text,
    /** ab wann Zusagen möglich sind, vom Server ausgerechnet (Migration 0073); leer: sofort */
    rsvp_opens_at: column.text,
    title_override: column.text,
    cancelled_at: column.text,
    cancel_reason: column.text,
    /** Abweichungen einzelner Termine (F-EVT-04); leer heißt: Wert des Events */
    location_override: column.text,
    /** `{}`: dieses Mal kein Videotreffen */
    meeting_override: column.text,
    description_override: column.text,
    capacity_override: column.integer,
    /** Gäste abweichend vom Event (A4); leer heißt: Wert des Events */
    allow_guests_override: column.integer,
    max_guests_override: column.integer,
    start_overridden: column.integer,
    modified: column.integer,
    /** JSON-Array: abweichende Verantwortliche dieses Termins, sonst [] */
    responsible_ids: column.text,
  },
  { indexes: { start: ['start_at'], ev: ['event_id'] } },
);

const occurrence_stats = new Table({
  going: column.integer,
  maybe: column.integer,
  declined: column.integer,
  waitlist: column.integer,
  /** Gäste der Zusagen „Dabei“; belegt = going + guests (F-RSVP-03 AK1) */
  guests: column.integer,
});

const commitment = new Table(
  {
    occurrence_id: column.text,
    member_id: column.text,
    status: column.text,
    waitlist_pos: column.integer,
    comment: column.text,
    set_by: column.text,
    updated_at: column.text,
  },
  { indexes: { occ: ['occurrence_id'], member: ['member_id'] } },
);

/**
 * Mitfahrten (F-RIDE): Angebote zu einem Termin; status active | cancelled | event_cancelled. Zeiten als ISO (UTC),
 * Rückfahrt rein informativ (null = keine). Mitfahrende mit ID stableId('ride_passenger', ride, member); `taken` zählt sie
 * auch dann, wenn sie bei eingeschränkter Teilnehmerliste nicht auf dem Gerät sind (Server-Trigger, Migration 0019).
 */
const ride = new Table(
  {
    occurrence_id: column.text,
    driver_id: column.text,
    depart_at: column.text,
    meeting_point: column.text,
    place_id: column.text,
    seats: column.integer,
    note: column.text,
    return_at: column.text,
    status: column.text,
    cancel_reason: column.text,
    cancelled_at: column.text,
    taken: column.integer,
    created_at: column.text,
  },
  { indexes: { occ: ['occurrence_id'] } },
);

const ride_passenger = new Table({ ride_id: column.text, member_id: column.text, joined_at: column.text }, { indexes: { ride: ['ride_id'], member: ['member_id'] } });

/**
 * kind: channel | topic | event | dm | ride | news. participant_ids: JSON-Array der Beteiligten (DM; Fahrt-Chat: alle, die je
 * dabei waren), sonst [].
 */
const conversation = new Table(
  {
    kind: column.text,
    rudel_id: column.text,
    occurrence_id: column.text,
    ride_id: column.text,
    /** Kommentare zu dieser Neuigkeit (kind = news) */
    news_post_id: column.text,
    subject: column.text,
    locked: column.integer,
    admins_only_post: column.integer,
    created_by: column.text,
    participant_ids: column.text,
    last_message_at: column.text,
    /** Selbstlöschende Nachrichten (F-CHAT-09): Postgres-Interval als Text, z. B. `7 days`; null = aus */
    message_ttl: column.text,
    created_at: column.text,
  },
  { indexes: { rudel: ['rudel_id'], occ: ['occurrence_id'] } },
);

/** Lesestand, Benachrichtigungsstufe (all | mentions | muted | NULL = Standard) und Archiv der eigenen Person (F-CHAT-04, F-NOT-02 AK2); fehlt die Zeile, ist alles ungelesen. */
const conversation_participant = new Table(
  { conversation_id: column.text, member_id: column.text, last_read_message_id: column.text, last_read_at: column.text, notify_level: column.text, archived: column.integer },
  { indexes: { conv: ['conversation_id'] } },
);

/** Eigene Blockaden (F-CHAT-06 AK3) */
const member_block = new Table({ member_id: column.text, blocked_member_id: column.text, created_at: column.text }, { indexes: { blocked: ['blocked_member_id'] } });

/** Lokal: Entwurf je Unterhaltung (F-CHAT-03 AK11); die ID ist die der Unterhaltung. Ein neuer Termin liegt unter `event-new`. */
const draft = new Table({ body: column.text, updated_at: column.text }, { localOnly: true });

const message = new Table(
  {
    conversation_id: column.text,
    author_id: column.text,
    /** Nachricht eines Plugins: sein Name, `author_id` ist dann leer */
    source_name: column.text,
    body: column.text,
    reply_to_id: column.text,
    /** JSON-Array: erwähnte Mitglieder, `*` heißt @alle */
    mention_ids: column.text,
    moderation_state: column.text,
    created_at: column.text,
    edited_at: column.text,
    deleted_at: column.text,
    deleted_by: column.text,
    /** Server setzt die Frist beim Eingang (F-CHAT-09); die App blendet Abgelaufenes sofort aus */
    expires_at: column.text,
    /** Systemnachricht, z. B. `ttl_changed` (body = Tage, `0` = aus) */
    system_type: column.text,
    /** JSON: Karte zum ersten Link (`parseLinkPreview`), vom Server geholt */
    link_preview: column.text,
  },
  { indexes: { conv: ['conversation_id', 'created_at'] } },
);

const message_reaction = new Table(
  { message_id: column.text, member_id: column.text, emoji: column.text },
  { indexes: { msg: ['message_id'] } },
);

const notification = new Table(
  {
    member_id: column.text,
    type: column.text,
    title: column.text,
    body: column.text,
    target_url: column.text,
    read_at: column.text,
    created_at: column.text,
  },
  { indexes: { created: ['created_at'] } },
);

/** Eigene Abweichungen vom Standard der Regel-Matrix (F-NOT-02 AK1): je Ereignistyp Push, Mail, Glocke; NULL = Standard. */
const notification_pref = new Table(
  { member_id: column.text, event_type: column.text, push: column.integer, mail: column.integer, bell: column.integer, updated_at: column.text },
  { indexes: { type: ['event_type'] } },
);

/** Eigene Ruhezeit (F-NOT-04); fehlt die Zeile, gilt 22:00–07:00. */
const member_setting = new Table({
  member_id: column.text,
  quiet_enabled: column.integer,
  quiet_from: column.text,
  quiet_to: column.text,
  /** Mail-Zusammenfassung: off | daily | weekly (F-NOT-01); ohne Zeile wöchentlich */
  digest: column.text,
  /** Onboarding erledigt oder übersprungen (F-AUTH-04) */
  onboarded_at: column.text,
  /** de | en; NULL = keine Festlegung, die App folgt dem Gerät */
  locale: column.text,
  /** JSON-Liste weggeklickter Hinweise (`hint.dismiss`), gilt auf allen Geräten */
  dismissed_hints: column.text,
  updated_at: column.text,
});

/** Pro Rudel: neue Themen abonnieren (F-NOT-02 AK3). */
const rudel_notification_pref = new Table(
  { member_id: column.text, rudel_id: column.text, subscribe_new_topics: column.integer, updated_at: column.text },
  { indexes: { rudel: ['rudel_id'] } },
);

/** Pro Event: neue Termine der Serie melden, Erinnerungsvorlauf in Minuten (NULL = Standard 2 h, 0 = aus) (F-NOT-02 AK4). */
const event_notification_pref = new Table(
  { member_id: column.text, event_id: column.text, notify_new_occurrences: column.integer, reminder_min: column.integer, updated_at: column.text },
  { indexes: { event: ['event_id'] } },
);

/** Umfragen (F-POLL, Migration 0015): eine Umfrage ist eine Nachricht (`id` = Nachricht). results_visibility: immediate | after_vote | after_close. */
const poll = new Table(
  {
    conversation_id: column.text,
    created_by: column.text,
    kind: column.text,
    question: column.text,
    multi: column.integer,
    allow_add_options: column.integer,
    anonymous: column.integer,
    results_visibility: column.text,
    deadline: column.text,
    closed_at: column.text,
    remind_before_deadline: column.integer,
    secret: column.integer,
    created_at: column.text,
  },
  { indexes: { conv: ['conversation_id'] } },
);

/** Optionen; bei Terminfindung `starts_at` (Datum: Mitternacht Vereinszeit mit `all_day`), optional `ends_at`. */
const poll_option = new Table(
  { poll_id: column.text, label: column.text, starts_at: column.text, ends_at: column.text, all_day: column.integer, sort: column.integer, added_by: column.text, created_at: column.text },
  { indexes: { poll: ['poll_id'] } },
);

/** Stimmen (answer: yes | maybe | no): die eigenen immer, fremde nur bei nicht anonymen Umfragen mit freigegebenem Ergebnis. */
const poll_vote = new Table(
  { poll_id: column.text, option_id: column.text, member_id: column.text, answer: column.text, updated_at: column.text },
  { indexes: { poll: ['poll_id', 'member_id'] } },
);

/** Geheime Wahl: nur die eigene Zeile und nur, dass man abgestimmt hat. Was, steht nirgends (Migration 0082). */
const poll_ballot = new Table({ poll_id: column.text, member_id: column.text }, { indexes: { poll: ['poll_id'] } });

/** Zahlen je Umfrage, vom Server gepflegt (`id` = Umfrage): counts = JSON {option_id: {yes, maybe, no}}, voters = Personen. */
const poll_result = new Table({ counts: column.text, voters: column.integer, updated_at: column.text });

/** Eigene Meldungen mit Ergebnis (F-CHAT-08 AK7), ohne Entscheidungsdetails; zugleich „für mich zugeklappt“ (AK2). */
const report = new Table(
  {
    target_type: column.text,
    target_id: column.text,
    reporter_id: column.text,
    reason: column.text,
    status: column.text,
    outcome: column.text,
    /** 0: gerade kann niemand außer der gemeldeten Person entscheiden (Migration 0061) */
    decidable: column.integer,
    created_at: column.text,
    decided_at: column.text,
    updated_at: column.text,
  },
  { indexes: { target: ['target_type', 'target_id'] } },
);

/** Eigene, nicht aufgehobene Sanktionen (Verwarnung, Schreibsperre); „aktiv“ entscheidet `until`. */
const member_sanction = new Table({
  member_id: column.text,
  kind: column.text,
  rudel_id: column.text,
  until: column.text,
  reason: column.text,
  created_at: column.text,
  updated_at: column.text,
});

/** Verhaltensregeln des Vereins (eine Zeile) und die eigenen Bestätigungen je Version (AK10). */
const club_rules = new Table({ version: column.integer, body: column.text, contact: column.text, updated_at: column.text });
const rules_acceptance = new Table({ member_id: column.text, rules_version: column.integer, accepted_at: column.text });


/**
 * Neuigkeiten (F-NEWS): veröffentlichte meiner Zielgruppen und die eigenen (auch Entwürfe: published = 0, geplant mit
 * publish_at). rudel_ids: JSON-Array der nicht privaten Ziel-Rudel (Anzeige-Kopie, private über `news_post_rudel`),
 * body: Markdown-light.
 */
const news_post = new Table(
  {
    title: column.text,
    body: column.text,
    audience: column.text,
    rudel_ids: column.text,
    pinned_until: column.text,
    important: column.integer,
    /** Ende von „Wichtig“ auf „Heute“; leer = 14 Tage ab Veröffentlichung */
    important_until: column.text,
    comments_enabled: column.integer,
    publish_at: column.text,
    published: column.integer,
    published_at: column.text,
    author_id: column.text,
    edited_at: column.text,
    /** Von der Moderation entfernt (M4): bleibt Entwurf der verfassenden Person, lässt sich nur noch löschen */
    moderated_at: column.text,
    created_at: column.text,
  },
  { indexes: { published: ['published_at'] } },
);

const news_reaction = new Table(
  { news_post_id: column.text, member_id: column.text, emoji: column.text, created_at: column.text },
  { indexes: { post: ['news_post_id'] } },
);

/**
 * Anhänge (F-CHAT-03 AK7, F-EVT-10, F-NEWS-01, F-MEM-04). `owner_type`: event | occurrence | message | news_post | member | rudel;
 * `kind`: image | file | gpx. Die Datei selbst liegt nur auf dem Server (Abruf über eine kurzlebige URL).
 */
const attachment = new Table(
  {
    file_id: column.text,
    owner_type: column.text,
    owner_id: column.text,
    kind: column.text,
    mime: column.text,
    size: column.integer,
    name: column.text,
    width: column.integer,
    height: column.integer,
    has_preview: column.integer,
    sort: column.integer,
    created_by: column.text,
    created_at: column.text,
    /** `ok`, `reported`, `pending`: ausgeblendete Bilder kommen als Platzhalter ohne Name und Datei (Migration 0061) */
    review_state: column.text,
    video_status: column.text,
    duration_ms: column.integer,
  },
  { indexes: { owner: ['owner_type', 'owner_id'] } },
);

/** Strecke einer GPX-Datei (F-EVT-11): `line` = JSON [[lon, lat], …] (≤ 1000), `profile` = JSON [[distanz_m, höhe_m], …] (≤ 500). */
const route = new Table(
  {
    attachment_id: column.text,
    owner_type: column.text,
    owner_id: column.text,
    name: column.text,
    status: column.text,
    distance_m: column.integer,
    ascent_m: column.integer,
    descent_m: column.integer,
    ele_min: column.integer,
    ele_max: column.integer,
    is_loop: column.integer,
    /** JSON [minLon, minLat, maxLon, maxLat] */
    bbox: column.text,
    start_lat: column.real,
    start_lon: column.real,
    end_lat: column.real,
    end_lon: column.real,
    line: column.text,
    profile: column.text,
    point_count: column.integer,
    trimmed_m: column.integer,
    had_timestamps: column.integer,
    created_at: column.text,
    updated_at: column.text,
  },
  { indexes: { owner: ['owner_type', 'owner_id'] } },
);

/** Command-Queue (SPEC-v2 § 2.5): landet nur in der Upload-Queue, nicht in der lokalen Datenbank. */
const command_queue = new Table({ name: column.text, payload: column.text, created_at: column.text }, { insertOnly: true });

/** Lokal: offene Commands (für „wartet auf Verbindung“) und Ergebnisse (für Hinweise). */
const pending_command = new Table(
  // `settled`: beantwortet, aber lokal steht noch die vorläufige Änderung (sync-confirm.ts, clearSettled)
  { name: column.text, target_id: column.text, created_at: column.text, settled: column.integer },
  { localOnly: true, indexes: { target: ['target_id'] } },
);
const command_result = new Table(
  { name: column.text, target_id: column.text, ok: column.integer, code: column.text, detail: column.text, result: column.text, about: column.text, created_at: column.text, seen: column.integer },
  { localOnly: true, indexes: { seen: ['seen', 'created_at'] } },
);

/**
 * Gäste einer Zusage (F-RSVP-04): ID stableId('commitment_guest', occurrence, host, String(pos)); der Server ersetzt die
 * Liste mit commitment.set. Die eigenen Gäste kommen immer, die anderer wie deren Zusage.
 */
const commitment_guest = new Table(
  { occurrence_id: column.text, commitment_id: column.text, host_member_id: column.text, pos: column.integer, name: column.text, note: column.text },
  { indexes: { occ: ['occurrence_id'], commitment: ['commitment_id'] } },
);

/**
 * Anwesenheit (F-RSVP-06): ID stableId('attendance', occurrence, member). Aufs Gerät kommen der eigene Eintrag und, für
 * Verantwortliche und Vereins-Admins, die der anderen.
 */
const attendance = new Table(
  { occurrence_id: column.text, member_id: column.text, present: column.integer, set_by: column.text, marked_at: column.text },
  { indexes: { occ: ['occurrence_id'] } },
);

/** Wartungsfenster und Systemhinweise (F-ADM-10): an alle, auch abgesagte; was gilt, entscheidet maintenanceState. */
const maintenance_window = new Table({ starts_at: column.text, ends_at: column.text, message: column.text, cancelled_at: column.text, created_at: column.text });
const system_notice = new Table({ message: column.text, level: column.text, expires_at: column.text, cancelled_at: column.text, created_at: column.text });

/** Erweiterungsdaten aus Integrationen (SPEC-plattform § 4.4): `data` als JSON-Text; die App zeigt die Typen ui.* */
const extension_record = new Table(
  {
    namespace: column.text,
    type: column.text,
    key: column.text,
    owner_type: column.text,
    owner_id: column.text,
    data: column.text,
    source_name: column.text,
    /** 1: von einem Plugin mit Identität, ein Knopf nennt ihm meine Kennung; fehlt bei älteren Servern */
    names_sender: column.integer,
    created_at: column.text,
    updated_at: column.text,
  },
  { indexes: { owner: ['owner_type', 'owner_id'], type: ['type'] } },
);

/**
 * Datensätze von Plugins, die ich selbst verfasst habe (`id` = `extension_record.id`). `extension_record` nennt die
 * verfassende Person absichtlich nicht. Der Sync liefert nur `id`; `created_at` steht hier, weil eine Tabelle eine Spalte braucht.
 */
const extension_record_own = new Table({ created_at: column.text });

/** Lokal: Antworten des Servers, die offline weiter gelten (`id` = Pfad, `body` = JSON); verschwinden beim Abmelden. */
const server_answer = new Table({ body: column.text, updated_at: column.text }, { localOnly: true });

/** Lokal: zuletzt gesuchte Begriffe (`id` = Begriff in Kleinbuchstaben); verschwinden beim Abmelden. */
const recent_search = new Table({ term: column.text, searched_at: column.text }, { localOnly: true });

/** Lokal: weggeklickte Hinweise (ID des Fensters bzw. Hinweises). */
const dismissed_banner = new Table({ dismissed_at: column.text }, { localOnly: true });

/** Vereinskonfiguration (SPEC-plattform § 4.2): ein Schlüssel je Zeile, Wert als JSON (club-config.ts). */
const club_setting = new Table({ key: column.text, value: column.text, updated_at: column.text }, { indexes: { key: ['key'] } });

/** Lokal: Antwort von „Heute“, die sich noch zurücknehmen lässt; die ID ist die des Termins, `command_id` die des späteren Commands (`holdAnswer`). */
const pending_answer = new Table({ status: column.text, created_at: column.text, command_id: column.text }, { localOnly: true });

export const AppSchema = new Schema({
  member,
  member_profile_field,
  consent_log,
  sync_member_public,
  sync_member_rudel_field,
  rudel,
  event_preview,
  rudel_membership,
  department,
  place,
  club_role,
  member_role,
  rudel_join_request,
  rudel_capability_grant,
  event,
  event_responsible,
  event_rudel,
  news_post_rudel,
  occurrence,
  occurrence_stats,
  commitment,
  ride,
  ride_passenger,
  conversation,
  conversation_participant,
  member_block,
  draft,
  message,
  message_reaction,
  notification,
  notification_pref,
  member_setting,
  rudel_notification_pref,
  event_notification_pref,
  poll,
  poll_option,
  poll_vote,
  poll_ballot,
  poll_result,
  report,
  member_sanction,
  club_rules,
  rules_acceptance,
  news_post,
  news_reaction,
  attachment,
  route,
  command_queue,
  pending_command,
  command_result,
  commitment_guest,
  attendance,
  maintenance_window,
  system_notice,
  extension_record,
  extension_record_own,
  server_answer,
  dismissed_banner,
  recent_search,
  pending_answer,
  club_setting,
});

export type Database = (typeof AppSchema)['types'];
