/** Dateiname für eine Datei im Cache: ohne Pfad und Steuerzeichen, nie versteckt, höchstens `max` Zeichen samt Endung. */
export function safeFileName(name: string, max = 100): string {
  const clean = name
    .normalize('NFC')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[/\\:*?"<>|%#]+/g, '-')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  if (!clean) return 'clubforge';
  const chars = [...clean];
  if (chars.length <= max) return clean;
  const ext = /\.[A-Za-z0-9]{1,8}$/.exec(clean)?.[0] ?? '';
  return chars.slice(0, max - ext.length).join('') + ext;
}
