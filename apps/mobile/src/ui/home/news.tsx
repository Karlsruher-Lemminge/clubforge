/** Neuigkeiten für „Heute“: die wichtige für die Hinweise oben, die übrigen für „Aus dem Verein“. */
import { type NewsRow, useNewsHome } from '../../news';
import { DAY } from '../calendar/parts';

/** So lange stehen Neuigkeiten im Abschnitt; angeheftete, solange angeheftet. „Wichtig“ endet mit `important_now`. */
const NEWS_HOME_DAYS = 30;
const NEWS_ROWS = 3;

const since = (nowIso: string, days: number) => new Date(Date.parse(nowIso) - days * DAY).toISOString();

/** Merker für eine gelesene oder weggeklickte wichtige Neuigkeit (lokal); sie steht danach im Abschnitt. */
export const newsHintKey = (id: string) => `home-news:${id}`;

/** Wichtige Neuigkeit für die Hinweise ganz oben und die übrigen. */
export function useHomeNews(nowIso: string, dismissed: ReadonlySet<string>): { lead: NewsRow | undefined; rows: NewsRow[] } {
  const { data } = useNewsHome();
  const lead = data.find((n) => n.important_now && !dismissed.has(newsHintKey(n.id)));
  const rows = data.filter((n) => n !== lead && (n.pinned || n.important_now || (n.published_at ?? '') > since(nowIso, NEWS_HOME_DAYS))).slice(0, NEWS_ROWS);
  return { lead, rows };
}
