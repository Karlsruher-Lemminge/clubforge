/**
 * Was ins Protokoll der App darf (Entwurf Diagnose § 3.2): feste Ereigniscodes, je Ereignis die erlaubten Felder und je
 * Feld eine Positivliste oder ein Zahlenbereich. Freie Texte gibt es nicht; ein Wert außerhalb der Liste wird `other`.
 * Damit können Inhalte, Namen, Adressen und Tokens gar nicht erst hineingelangen, auch nicht über Fehlermeldungen.
 */
import type { CommandName } from './commands';

/** Alle Commands; `satisfies` hält die Liste vollständig, wenn ein neuer dazukommt. */
const COMMANDS = {
  'attachment.add': 1,
  'attachment.remove': 1,
  'attendance.set': 1,
  'command.seen': 1,
  'commitment.set': 1,
  'conversation.add_participants': 1,
  'conversation.archive_for_me': 1,
  'conversation.create_dm': 1,
  'conversation.create_topic': 1,
  'conversation.leave': 1,
  'conversation.mark_read': 1,
  'conversation.set_message_ttl': 1,
  'conversation.set_notify_level': 1,
  'conversation.update': 1,
  'event_notification_pref.set': 1,
  'ext.action': 1,
  'ext.delete': 1,
  'ext.submit': 1,
  'hint.dismiss': 1,
  'member.block': 1,
  'member.unblock': 1,
  'member_locale.set': 1,
  'message.delete': 1,
  'message.edit': 1,
  'message.remove_preview': 1,
  'message.send': 1,
  'news.create': 1,
  'news.delete': 1,
  'news.publish': 1,
  'news.set_reaction': 1,
  'news.update': 1,
  'notification.mark_all_read': 1,
  'notification.mark_read': 1,
  'notification_digest.set': 1,
  'notification_pref.set': 1,
  'notification_quiet_hours.set': 1,
  'onboarding.done': 1,
  'poll.add_option': 1,
  'poll.ballot': 1,
  'poll.close': 1,
  'poll.create': 1,
  'poll.create_event': 1,
  'poll.reopen': 1,
  'poll.vote': 1,
  'profile.clear_field': 1,
  'profile.set_display_name': 1,
  'profile.set_field': 1,
  'reaction.set': 1,
  'report.create': 1,
  'report.decide': 1,
  'ride.cancel': 1,
  'ride.join': 1,
  'ride.leave': 1,
  'ride.offer': 1,
  'ride.remove_passenger': 1,
  'ride.update': 1,
  'route.update': 1,
  'rudel.add_member': 1,
  'rudel.add_members': 1,
  'rudel.archive': 1,
  'rudel.create': 1,
  'rudel.decide_join_request': 1,
  'rudel.hide': 1,
  'rudel.join': 1,
  'rudel.leave': 1,
  'rudel.remove_member': 1,
  'rudel.set_capabilities': 1,
  'rudel.set_role': 1,
  'rudel.update': 1,
  'rudel_notification_pref.set': 1,
  'rules.accept': 1,
  'rules.update': 1,
  'sanction.lift': 1,
} satisfies Record<CommandName, 1>;
export const COMMAND_NAMES: ReadonlySet<string> = new Set(Object.keys(COMMANDS));

/** Fehlercodes des Servers (`Problem`) und der App. Ein neuer Code erscheint bis zum Eintrag hier als `other`. */
export const ERROR_CODES: ReadonlySet<string> = new Set([
  'event_over', 'not_sharing', 'no_result', 'vote_first', 'bulk_change', 'event_limit', 'event_past', 'no_source', 'removed_by_club', 'single_event',
  'webhook_disabled', 'test_pending', 'delivery_pending', 'cursor_expired',
  'access_denied', 'address_not_shared', 'already_voted', 'already_decided', 'already_driving', 'already_passenger', 'already_published', 'app_blocked', 'app_deletion_pending', 'app_too_old',
  'attachments_off', 'attendance_closed', 'attendance_too_early', 'audience_locked', 'bad_request', 'blocked', 'blocked_word', 'builtin', 'busy', 'cannot_archive', 'cannot_leave', 'capacity_full',
  'claim_missing', 'command_expired', 'comments_disabled', 'conflict', 'cookie_required', 'csrf', 'csv_missing', 'domain_not_allowed',
  'dry_run_required', 'no_delivery', 'duplicate_option', 'email_not_verified', 'email_required', 'empty', 'exists', 'external_id_taken', 'export_expired', 'export_pending', 'field_disabled',
  'forbidden', 'from_source', 'guests_full', 'guests_not_allowed', 'has_dependencies', 'id_taken', 'idempotency_conflict',
  'identity_conflict', 'identity_taken', 'image_in_review', 'image_too_large', 'important_fixed', 'insecure', 'invalid_challenge', 'invalid_client',
  'invalid_code', 'invalid_command', 'invalid_config', 'invalid_email', 'invalid_endpoint', 'invalid_event_type', 'invalid_file',
  'invalid_grant', 'invalid_host', 'invalid_id_token', 'invalid_input', 'invalid_key', 'invalid_keys', 'invalid_manifest',
  'invalid_mention', 'invalid_owner', 'invalid_query', 'invalid_range', 'invalid_record', 'invalid_redirect', 'invalid_rudel',
  'invalid_rule', 'invalid_service_account', 'invalid_session', 'invalid_state', 'invalid_target', 'invalid_token', 'invalid_url',
  'invalid_variant', 'is_poll', 'google_group_taken', 'google_managed', 'key_unreadable', 'last_admin', 'last_app_help', 'last_method', 'length_required', 'limited_to_groups', 'link_expired', 'locked', 'login_required', 'maintenance_cancelled', 'maybe_not_allowed',
  'member_blocked', 'meet_client_missing', 'meet_denied', 'meet_disconnected', 'meet_limit', 'meet_refused', 'meet_scope_missing', 'meet_unavailable', 'meet_unreachable', 'member_conflict', 'member_inactive', 'member_is_admin', 'message_deleted', 'message_moderated', 'message_not_found',
  'method_unavailable', 'missing_scope', 'moderated', 'module_disabled', 'muted', 'name_taken', 'namespace_full', 'network',
  'no_passkey', 'no_second_factor', 'own_account', 'passkey_exists', 'passkey_failed', 'second_factor_needed', 'second_factor_required',
  'second_factor_setup', 'setup_expired', 'too_many',
  'no_occurrences', 'not_a_candidate', 'not_a_group', 'not_club_admin', 'not_configured', 'not_found', 'not_in_audience', 'not_member', 'not_resolvable', 'not_scheduled',
  'notice_removed', 'occurrence_cancelled', 'occurrence_past', 'oidc_error', 'open_to_everyone', 'option_mismatch', 'own_ride', 'place_in_use', 'poll_closed',
  'poll_open', 'problem_report_limit', 'rate_limited', 'real_names', 'recipients_changed', 'report_limit', 'report_wrong_member', 'retention_expired', 'ride_cancelled',
  'ride_full', 'ride_unavailable', 'route_too_large', 'rsvp_closed', 'rsvp_not_open', 'rudel_archived', 'rules_not_accepted', 'rules_outdated',
  'run_pending', 'service_missing', 'seats_below_passengers', 'secret_ballot', 'secret_key_missing', 'server_error', 'server_unavailable', 'session_expired',
  'session_revoked', 'single_choice', 'source_none', 'source_not_chosen', 'storage_error', 'token_exchange_failed', 'token_expired', 'token_missing',
  'token_reused', 'too_large', 'too_many_attachments', 'too_many_images', 'too_many_options', 'too_many_participants', 'too_many_records',
  'too_many_routes', 'unauthenticated', 'unknown_command', 'unreachable', 'unsupported_schema', 'unsupported_type', 'upload_aborted', 'upload_busy',
  'upload_quota', 'value_missing', 'video_not_ready', 'video_too_large', 'wrong_member',
  // Keys für Programme
  'document_not_found', 'document_too_large', 'too_many_documents', 'drive_not_connected', 'drive_folder_missing', 'secret_key_given', 'invalid_recipient', 'no_backup_storage', 'not_revertable', 'drive_unreachable', 'invalid_subfolder', 'drive_read_only', 'no_group_folder', 'group_folder_failed', 'drive_file_too_large', 'drive_not_openable',
  'app_not_found', 'app_role_exists', 'app_role_not_found', 'key_not_found', 'login_required', 'right_not_granted', 'too_many_roles', 'too_many_apps', 'too_many_keys',
  // Plugins
  'access_required', 'app_required', 'clubforge_too_old', 'collection_not_found', 'consent_required', 'foreign_context', 'foreign_return', 'identity_none',
  'identity_required', 'invalid_cursor', 'field_invalid', 'invalid_form', 'invalid_group', 'form_restricted', 'submission_not_found', 'invalid_import', 'invalid_restriction', 'invalid_role', 'invalid_scope', 'invalid_setting', 'limit_reached', 'namespace_taken',
  'disabled_by_admin', 'no_files', 'no_previous', 'no_service', 'no_update_url', 'update_mismatch', 'update_unreachable', 'no_subject', 'not_approved', 'nothing_to_approve', 'online_only', 'own_host', 'package_required',
  'page_not_found', 'plugin_account', 'plugin_disabled', 'plugin_forbidden', 'plugin_not_found', 'public_restricted', 'quota_exceeded', 'record_id_taken', 'record_key_used', 'restriction_choice',
  'restriction_required', 'scope_conflict', 'scope_required', 'service_url_choice', 'service_url_required', 'setting_required', 'stale', 'stats_forbidden', 'period_open',
  'sync_fixed', 'unknown_file', 'unknown_person', 'use_records', 'version_changed', 'version_conflict', 'version_exists',
]);

/** Routen als Vorlage, nie mit IDs (`/events/[id]`); diag-log.test.ts vergleicht sie mit den Dateien unter app/. */
export const ROUTES: ReadonlySet<string> = new Set([
  '/', '/activity', '/admin', '/admin/sign-in', '/admin/privacy', '/admin/problem-reports', '/admin/google-calendar', '/admin/google-groups', '/admin/content',
  '/admin/integrations', '/admin/club-code', '/admin/deletion-requests', '/admin/reports', '/admin/members', '/admin/member-source', '/admin/modules',
  '/admin/screens', '/admin/places', '/admin/plugins', '/admin/profile', '/admin/apps', '/admin/programs', '/admin/audit-log', '/admin/config-history', '/admin/roles', '/admin/roles/[id]', '/admin/roles/club-admin', '/admin/defaults', '/admin/structure', '/admin/search', '/admin/system', '/admin/video-meetings', '/admin/drive',
  '/admin/club', '/admin/maintenance', '/admin/web-calendar', '/login', '/chats', '/chats/[id]', '/chats/archive', '/chats/new', '/chats/poll', '/chats/polls', '/contacts', '/submissions/[slug]', '/plugin/[slug]/[seite]', '/notifications', '/info/[id]',
  '/join', '/calendar', '/reports/[id]', '/news', '/news/[id]', '/news/edit/[id]', '/news/new', '/profile',
  '/profile/sign-in', '/profile/edit', '/profile/consents', '/profile/notifications', '/profile/appearance', '/profile/data', '/profile/calendar',
  '/profile/report-problem', '/profile/devices', '/profile/delete-account', '/profile/reports', '/profile/plugins', '/profile/apps', '/profile/programs', '/profile/rules', '/profile/about', '/groups',
  '/groups/[id]', '/groups/new', '/search', '/share', '/events/[id]', '/events/edit/[id]', '/events/new', '/club', '/members', '/members/[id]',
  '/preview/[id]', '/welcome',
]);

/** Klassen von Fehlern; `error.message` kommt nie ins Protokoll. */
export const ERROR_TYPES: ReadonlySet<string> = new Set([
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError', 'InternalError',
  'AbortError', 'NetworkError', 'NotAllowedError', 'NotFoundError', 'NotSupportedError', 'InvalidStateError', 'QuotaExceededError', 'SecurityError',
  'TimeoutError', 'DataCloneError', 'CodedError', 'ApiError', 'ClubError', 'MsgError', 'SessionRevokedError', 'WrongMemberError',
]);

/** Bereich der API: erstes Stück hinter `/api/v1/`, ohne den Rest der Adresse. */
export const API_AREAS: ReadonlySet<string> = new Set([
  'admin', 'auth', 'branding', 'calendar', 'commands', 'conversations', 'events', 'exports', 'files', 'healthz', 'ical', 'image-approvals', 'live', 'me', 'members',
  'messages', 'news',
  'notifications', 'occurrences', 'plugins', 'polls', 'problem-reports', 'push', 'readyz', 'reports', 'search', 'version', 'webapp',
]);

const PLATFORMS: ReadonlySet<string> = new Set(['ios', 'android', 'web', 'macos', 'windows', 'linux']);
const METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const DIRECTIVES: ReadonlySet<string> = new Set([
  'connect-src', 'default-src', 'font-src', 'frame-src', 'img-src', 'manifest-src', 'media-src', 'object-src', 'script-src', 'script-src-elem',
  'script-src-attr', 'style-src', 'style-src-elem', 'style-src-attr', 'worker-src',
]);

/** Feldarten: Positivliste oder Obergrenze einer ganzen Zahl. */
export const FIELD_KINDS = {
  command: COMMAND_NAMES,
  code: ERROR_CODES,
  route: ROUTES,
  error: ERROR_TYPES,
  area: API_AREAS,
  platform: PLATFORMS,
  method: METHODS,
  directive: DIRECTIVES,
  status: 599,
  ms: 600_000,
} as const;
export type FieldKind = keyof typeof FIELD_KINDS;

interface EventDef {
  /** Feldname ist zugleich die Feldart. */
  fields: readonly FieldKind[];
  /** Nur im ausführlichen Protokoll. */
  verbose?: true;
}
const e = <const F extends readonly FieldKind[]>(...fields: F) => ({ fields });
const v = <const F extends readonly FieldKind[]>(...fields: F) => ({ fields, verbose: true as const });

export const EVENTS = {
  'app.start': e('platform'),
  'app.foreground': v(),
  'app.background': v(),
  /** Absturz oder unbehandelter Fehler; den Stacktrace trägt der Absturz-Eintrag */
  'app.crash': e('error'),
  'app.unhandled': e('error'),
  'app.csp': e('directive'),
  'nav.open': v('route'),
  'api.failed': e('method', 'area', 'status', 'code'),
  'api.ok': v('method', 'area', 'ms'),
  'auth.login': e(),
  'auth.login_failed': e('status', 'code'),
  'auth.refresh_failed': e('status'),
  'auth.refreshed': v(),
  'auth.ended': e(),
  'auth.logout': e(),
  'club.connect_failed': e('code'),
  'club.join_link': e(),
  'command.rejected': e('command', 'status', 'code'),
  'command.retry': e('command', 'status'),
  'command.sent': v('command', 'ms'),
  'db.failed': e('error'),
  'db.opened': v('ms'),
  'push.failed': e('error'),
  'report.failed': e('status'),
  'report.sent': e(),
  'sync.connected': e(),
  'sync.disconnected': e(),
  'sync.download_error': e('error'),
  'sync.fallback_http': e(),
  'sync.first_done': e(),
  'sync.renewed': e(),
  'sync.upload_error': e('error'),
  'verbose.on': e(),
} satisfies Record<string, EventDef>;
export type EventCode = keyof typeof EVENTS;

type ValueOf<K extends FieldKind> = (typeof FIELD_KINDS)[K] extends number ? number : string;
export type EventFields<C extends EventCode> = { [K in (typeof EVENTS)[C]['fields'][number]]?: ValueOf<K> | null };
