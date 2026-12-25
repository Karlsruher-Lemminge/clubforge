/** „Neu im Verein“ auf „Heute“: höchstens drei Neuigkeiten als Zeilen, der Rest unter „Alle“. */
import { dateLocale, fmtDay } from '@clubforge/core';
import { router } from 'expo-router';

import { useI18n } from '../../i18n';
import { type NewsRow, useNewsHome, useNewsTargets } from '../../news';
import { DAY } from '../calendar/parts';
import { Newspaper } from '../icons';
import { Button, Group, ListRow, Section, StatusPill, Tag } from '../kit';
import { useTheme } from '../theme';

/** „Wichtig“ steht so lange bei den Hinweisen, andere Neuigkeiten so lange im Abschnitt; angeheftete, solange angeheftet. */
const NEWS_IMPORTANT_DAYS = 14;
const NEWS_HOME_DAYS = 30;
const NEWS_ROWS = 3;

const since = (nowIso: string, days: number) => new Date(Date.parse(nowIso) - days * DAY).toISOString();

/** Merker für eine gelesene oder weggeklickte wichtige Neuigkeit (lokal); sie steht danach im Abschnitt. */
export const newsHintKey = (id: string) => `home-news:${id}`;

/** Wichtige Neuigkeit für die Hinweise ganz oben und die übrigen für „Neu im Verein“. */
export function useHomeNews(nowIso: string, dismissed: ReadonlySet<string>): { lead: NewsRow | undefined; rows: NewsRow[] } {
  const { data } = useNewsHome();
  const lead = data.find((n) => n.important && (n.published_at ?? '') > since(nowIso, NEWS_IMPORTANT_DAYS) && !dismissed.has(newsHintKey(n.id)));
  const rows = data.filter((n) => n !== lead && (n.pinned || (n.published_at ?? '') > since(nowIso, NEWS_HOME_DAYS))).slice(0, NEWS_ROWS);
  return { lead, rows };
}

export function HomeNews({ rows }: { rows: NewsRow[] }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const targets = useNewsTargets();
  const canWrite = targets.club || targets.rudel.length > 0;
  // Leer nur für alle, die schreiben dürfen: am Desktop ist das sonst der einzige Weg zu den Neuigkeiten
  if (!rows.length && !canWrite) return null;
  return (
    <Section
      testID="news-home"
      title={tr('home.news.title')}
      action={<Button testID="news-all" kind="ghost" label={tr('home.news.all')} a11yLabel={tr('home.news.allA11y')} onPress={() => router.push('/neuigkeiten')} />}
    >
      <Group>
        {rows.map((n) => (
          <ListRow
            key={n.id}
            testID={`news-${n.id}`}
            // Von einer blockierten Person: zugeklappt wie im Feed, auch dort erst auf Tippen sichtbar
            title={n.blocked ? tr('content.news.blocked') : n.title}
            subtitle={n.blocked ? undefined : [n.author_name, n.published_at ? fmtDay(n.published_at, dateLocale(locale)) : null].filter(Boolean).join(', ')}
            trailing={
              n.blocked ? undefined : n.important ? <StatusPill testID="news-important" label={tr('news.important')} color={t.signal} /> : n.pinned ? <Tag testID="news-pinned" tone="muted" label={tr('news.pinned')} /> : undefined
            }
            onPress={() => router.push(`/neuigkeiten/${n.id}`)}
          />
        ))}
        {rows.length ? null : <ListRow testID="news-home-write" icon={Newspaper} title={tr('news.write')} onPress={() => router.push('/neuigkeiten/neu')} />}
      </Group>
    </Section>
  );
}
