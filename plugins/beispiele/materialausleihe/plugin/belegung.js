/** Rechnen mit Tagen und Ausleihen, ohne Brücke und Seite. Ein Tag ist ein Text wie `2027-05-01`. */
export const isoDay = (d) => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');

export function addDays(day, n) {
  const d = new Date(`${day}T12:00Z`); // UTC: Die Zeitumstellung verschiebt sonst einen Tag
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Tage von `a` bis `b`, 0 am selben Tag */
export const between = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** Nicht zurückgegeben heißt: noch weg, auch wenn die Zeit abgelaufen ist */
const end = (loan, today) => (loan.bis < today ? today : loan.bis);

/** So viele Stücke sind an jedem Tag von `von` bis `bis` frei */
export function free(count, loans, von, bis, today) {
  let most = 0;
  for (let day = von; day <= bis; day = addDays(day, 1)) {
    most = Math.max(most, loans.filter((l) => l.von <= day && day <= end(l, today)).length);
  }
  return Math.max(0, count - most);
}

/** Erster Tag nach `von`, ab dem es genauso lange zu haben ist; null, wenn das in `days` Tagen nicht vorkommt */
export function nextFree(count, loans, von, bis, today, days) {
  for (let i = 1; i <= days; i++) {
    if (free(count, loans, addDays(von, i), addDays(bis, i), today) > 0) return addDays(von, i);
  }
  return null;
}
