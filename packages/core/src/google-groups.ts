/** Fehler des Abgleichs mit Google-Gruppen (Server `google_groups.py`); Texte unter `admin.ggroups.error`. */
export const GOOGLE_GROUP_ERRORS = [
  'access', 'unreachable', 'key_unreadable', 'api_disabled', 'forbidden', 'not_found', 'refused', 'bad_response', 'too_large',
  'nested_unreadable', 'whole_domain', 'unknown_member', 'internal',
] as const;
export type GoogleGroupError = (typeof GOOGLE_GROUP_ERRORS)[number];

/** Ein neuerer Server kann Fehler nennen, die diese App nicht kennt. */
export const googleGroupError = (code: string): GoogleGroupError => GOOGLE_GROUP_ERRORS.find((c) => c === code) ?? 'internal';

export const GOOGLE_GROUP_STATUSES = ['pending', 'ok', 'incomplete', 'held', 'error'] as const;
export type GoogleGroupStatus = (typeof GOOGLE_GROUP_STATUSES)[number];
