/** Rechnet aus Veranstaltungen und Eintragungen, was die Seite zeigt. Ohne Seite und Brücke, damit es sich testen lässt. */
export const ROLES = ['haupt', 'helfer', 'lehrling'];
/** Vorgaben je Art: so viele braucht es, so viele tragen höchstens die Hauptverantwortung */
export const KINDS = { intern: { helfer: 2, haupt: 1 }, oeffentlich: { helfer: 4, haupt: 2 } };
/** Bis so viele Tage vorher trägt man sich selbst aus; wie `decline_until_days` im Manifest */
export const DECLINE_DAYS = 14;

export const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** Feste Tage zuerst, der Reihe nach; offene danach nach Namen */
export function ofYear(events, year) {
  const key = ({ data: d }) => `${d.tag ?? '9'} ${d.beginn ?? ''} ${d.titel}`;
  return events.filter((e) => e.data.jahr === year).sort((a, b) => key(a).localeCompare(key(b)));
}

export function status(event, entries, today) {
  const of = entries.filter((x) => x.data.veranstaltung === event.id);
  const { helfer, haupt, tag, bis_tag } = event.data;
  const byRole = Object.fromEntries(ROLES.map((r) => [r, of.filter((x) => x.data.aufgabe === r)]));
  return {
    byRole,
    count: of.length,
    missing: Math.max(0, helfer - of.length), // alle zählen mit, auch Lehrlinge und wer selbst startet
    leadMissing: byRole.haupt.length === 0,
    leadFull: byRole.haupt.length >= haupt,
    mine: of.find((x) => x.mine) ?? null,
    past: !!tag && (bis_tag ?? tag) < today,
    closed: !!tag && daysBetween(today, tag) < DECLINE_DAYS,
  };
}

/** Dieses Jahr, solange dort noch etwas ansteht, sonst das nächste mit Plan */
export function firstYear(events, today) {
  const now = Number(today.slice(0, 4));
  const open = events.filter((e) => e.data.jahr > now || (e.data.jahr === now && (!e.data.tag || (e.data.bis_tag ?? e.data.tag) >= today)));
  return Math.min(...open.map((e) => e.data.jahr), ...(open.length ? [] : [now]));
}

export function years(events, today) {
  const now = Number(today.slice(0, 4));
  return [...new Set([now, now + 1, ...events.map((e) => e.data.jahr)])].sort((a, b) => a - b).slice(-4);
}

/** Vorjahr ohne Tage und Personen; der Monat bleibt als Anhaltspunkt */
export function copyYear(events, from, monthName) {
  return ofYear(events, from).map(({ data: { tag, bis_tag, ...rest } }) => ({
    ...rest,
    jahr: from + 1,
    ...(tag ? { zeitraum: monthName(tag) } : {}),
  }));
}
