/** Angaben des Herausgebers der Store-App (Build-Variablen) und die Zustimmung zu seinen Nutzungsbedingungen. */

/** Adresse aus einer Build-Variablen; `null`, wenn sie fehlt oder kein https ist. */
export function httpsUrl(value: string | undefined): string | null {
  const v = value?.trim() ?? '';
  return /^https:\/\/[^\s/]+/.test(v) ? v : null;
}

/** Eintrag auf dem Gerät: welchen Bedingungen wann zugestimmt wurde. Neue Fassung heißt neue Adresse. */
export const termsRecord = (url: string, at: string): string => JSON.stringify({ url, at });

/** `url = null`: Dieser Build hat keine Bedingungen, es gibt nichts zuzustimmen. */
export function termsAccepted(stored: string | null, url: string | null): boolean {
  if (url === null) return true;
  try {
    return (JSON.parse(stored ?? 'null') as { url?: unknown } | null)?.url === url;
  } catch {
    return false;
  }
}
