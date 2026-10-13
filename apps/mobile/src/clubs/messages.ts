import type { ClubErrorCode } from '@clubforge/core';

/** Texte zu `ClubError`: verständlich, ohne Technik. */
const TEXT: Record<ClubErrorCode, string> = {
  empty: 'Bitte gib die Adresse deines Vereins ein.',
  invalid_host: 'Das ist keine gültige Adresse. Beispiel: bau.example.org',
  insecure: 'Nur sichere Verbindungen (https) sind erlaubt.',
  unreachable: 'Der Verein ist nicht erreichbar. Prüfe die Adresse und deine Internetverbindung.',
  invalid_manifest: 'Unter dieser Adresse läuft kein Clubforge-Verein.',
  unsupported_schema: 'Bitte aktualisiere die App, um diesen Verein zu verbinden.',
  app_too_old: 'Bitte aktualisiere die App, um diesen Verein zu verbinden.',
};

export const clubErrorText = (code: ClubErrorCode) => TEXT[code];
