/**
 * Verständliche Meldungen zu Login-Fehlern. Die Codes kommen vom Server (`LOGIN_ERRORS` in server/clubforge/auth.py):
 * im Web als `/anmelden?fehler=<code>`, in der App aus der Problem-Antwort von /auth/native/session.
 */
export interface LoginError {
  title: string;
  /** Der nächste Schritt. */
  hint: string;
}

const RETRY = 'Melde dich noch einmal an.';

const MESSAGES: Record<string, LoginError> = {
  not_member: {
    title: 'Zu dieser Adresse gibt es kein aktives Mitglied.',
    hint: 'Melde dich mit der Adresse an, die der Verein von dir kennt. Passt sie nicht, wende dich an die Mitgliederverwaltung.',
  },
  member_conflict: {
    title: 'Diese Adresse gehört zu mehreren Mitgliedern.',
    hint: 'Bitte wende dich an die Mitgliederverwaltung, damit sie das klärt.',
  },
  email_not_verified: {
    title: 'Deine E-Mail-Adresse ist noch nicht bestätigt.',
    hint: 'Bestätige sie über den Link in der Willkommens-Mail und melde dich danach an.',
  },
  invalid_state: {
    title: 'Der Anmeldevorgang ist abgelaufen oder wurde unterbrochen.',
    hint: 'Starte die Anmeldung einfach neu.',
  },
  oidc_error: {
    title: 'Die Anmeldung wurde abgebrochen.',
    hint: RETRY,
  },
  token_exchange_failed: {
    title: 'Der Anmeldedienst hat die Anmeldung nicht bestätigt.',
    hint: `${RETRY} Bleibt es dabei, melde dich bei der Vereinsverwaltung.`,
  },
  invalid_id_token: {
    title: 'Der Anmeldedienst hat die Anmeldung nicht bestätigt.',
    hint: `${RETRY} Bleibt es dabei, melde dich bei der Vereinsverwaltung.`,
  },
  app_blocked: {
    title: 'Dein Zugang zur App ist gesperrt.',
    hint: 'Bitte wende dich an den Verein.',
  },
  server_unavailable: {
    title: 'Der Anmeldedienst ist gerade nicht erreichbar.',
    hint: 'Versuche es in einer Minute noch einmal.',
  },
};

const FALLBACK: LoginError = { title: 'Die Anmeldung hat nicht geklappt.', hint: RETRY };

export const loginError = (code?: string | null): LoginError => (code && MESSAGES[code]) || FALLBACK;

/** Eine Zeile für die App (Anzeige unter dem Anmelden-Knopf). */
export const loginErrorText = (code?: string | null): string => {
  const e = loginError(code);
  return `${e.title} ${e.hint}`;
};
