/** Neuigkeiten der Startseite: wichtige bzw. angeheftete vorn, dazu die neueste. */
import { router } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { useCalm } from '../../display';
import { useI18n } from '../../i18n';
import { useNewsHome, useNewsTargets } from '../../news';
import { DAY, pressed } from '../calendar/parts';
import { FS } from '../fonts';
import { ChevronRight } from '../icons';
import { StatusPill, Tag, Text } from '../kit';
import { newsMeta } from '../news';
import { accentText, RADIUS, useTheme } from '../theme';

/** Startseite: „Wichtig“ steht so lange oben, die neueste Neuigkeit so lange darunter. */
const NEWS_IMPORTANT_DAYS = 14;
const NEWS_HOME_DAYS = 30;

/**
 * Neuigkeiten als kompakte Zeilen statt Karten: die angeheftete bzw. wichtige oben, dazu die neueste, je eine Zeile zur
 * Neuigkeit, darunter „Alle Neuigkeiten“. Ein Lesestand pro Person fehlt im Datenmodell, darum kein „ungelesen“.
 */
const since = (days: number) => new Date(Date.now() - days * DAY).toISOString();

/** Angeheftete bzw. „Wichtig“ (NEWS_IMPORTANT_DAYS lang): steht über allem, auch über Woche und Monat. */
function leadOf<N extends { pinned?: unknown; important?: unknown; published_at?: string | null }>(data: N[]): N | undefined {
  return data.find((n) => n.pinned || (n.important && (n.published_at ?? '') > since(NEWS_IMPORTANT_DAYS)));
}

/**
 * Über Woche und Monat nur die angeheftete bzw. wichtige Neuigkeit als eine Zeile (ohne sie nichts); die übrigen stehen
 * unter den Tagen (`skipLead`).
 */
export function NewsLead() {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const { data } = useNewsHome();
  const n = leadOf(data);
  if (!n) return null;
  const label = n.important ? tr('news.important') : tr('news.pinned');
  return (
    <View testID="news-lead" style={calm ? { maxWidth: 720 } : [styles.news, { borderColor: t.border }]}>
      <Pressable
        testID={`news-${n.id}`}
        accessibilityRole="button"
        onPress={() => router.push(`/neuigkeiten/${n.id}`)}
        style={(s) => [styles.newsRow, calm && { paddingHorizontal: 0 }, ...pressed(t)(s as never)]}
      >
        {calm ? (
          <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: FS.md - 1, color: t.muted }}>
            <Text style={{ fontWeight: '700', color: n.important ? t.signal : t.text }}>{label}: </Text>
            <Text style={{ color: t.text }}>{n.title}</Text>
          </Text>
        ) : (
          <>
            {n.important ? <StatusPill testID="news-important" label={label} color={t.signal} /> : <Tag testID="news-pinned" tone="muted" label={label} />}
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={1} style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>
                {n.title}
              </Text>
              <Text numberOfLines={1} style={{ fontSize: FS.sm - 1, color: t.muted }}>
                {newsMeta(n, locale)}
              </Text>
            </View>
          </>
        )}
        <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
      </Pressable>
    </View>
  );
}

export function NewsStrip({ skipLead }: { /** die Zeile über dem Kalender zeigt sie schon (`NewsLead`) */ skipLead?: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { data } = useNewsHome();
  const targets = useNewsTargets();
  const canWrite = targets.club || targets.rudel.length > 0;
  if (!data.length) {
    if (!canWrite) return null;
    return (
      <View testID="news-home" style={[styles.news, { borderColor: t.border }]}>
        <Pressable
          testID="news-home-write"
          accessibilityRole="button"
          onPress={() => router.push('/neuigkeiten/neu')}
          style={(s) => [styles.newsRow, ...pressed(t)(s as never)]}
        >
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>{tr('news.write')}</Text>
            <Text testID="news-home-empty" numberOfLines={2} style={{ fontSize: FS.sm - 1, color: t.muted }}>
              {tr('news.homeEmpty')}
            </Text>
          </View>
          <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
        </Pressable>
      </View>
    );
  }
  // Ältere fallen von der Startseite (unter „Alle Neuigkeiten“ bleiben sie): angeheftet solange angeheftet, „Wichtig“
  // NEWS_IMPORTANT_DAYS, sonst NEWS_HOME_DAYS nach dem Veröffentlichen
  const lead = leadOf(data);
  const newest = [...data]
    .filter((n) => n !== lead && (n.published_at ?? '') > since(NEWS_HOME_DAYS))
    .sort((a, b) => ((a.published_at ?? '') < (b.published_at ?? '') ? 1 : -1))[0];
  const rows = [skipLead ? undefined : lead, newest].filter((n): n is NonNullable<typeof n> => !!n);
  return (
    <View testID="news-home" style={[styles.news, { borderColor: t.border }]}>
      {rows.map((n, i) => (
        <Pressable
          key={n.id}
          testID={`news-${n.id}`}
          accessibilityRole="button"
          onPress={() => router.push(`/neuigkeiten/${n.id}`)}
          style={(s) => [styles.newsRow, i > 0 && { borderTopWidth: 1, borderTopColor: t.divider }, ...pressed(t)(s as never)]}
        >
          {n.important ? (
            <StatusPill testID="news-important" label={tr('news.important')} color={t.signal} />
          ) : n.pinned ? (
            <Tag testID="news-pinned" tone="muted" label={tr('news.pinned')} />
          ) : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text numberOfLines={1} style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>
              {n.title}
            </Text>
            <Text numberOfLines={1} style={{ fontSize: FS.sm - 1, color: t.muted }}>
              {newsMeta(n, locale)}
            </Text>
          </View>
          <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
        </Pressable>
      ))}
      <Pressable
        testID="news-all"
        accessibilityRole="button"
        onPress={() => router.push('/neuigkeiten')}
        style={(s) => [styles.newsAll, { borderTopColor: rows.length ? t.divider : 'transparent' }, ...pressed(t)(s as never)]}
      >
        <Text style={{ flex: 1, fontSize: FS.sm, fontWeight: '700', color: accentText(t) }}>{tr('news.all')}</Text>
        <ChevronRight size={16} color={accentText(t)} strokeWidth={2.2} />
      </Pressable>
    </View>
  );
}

/**
 * Neuigkeiten in der Ansicht „Minimalistisch“: eine Zeile mit der wichtigsten bzw. neuesten, daneben „Alle“. Ohne Neuigkeit nur
 * der Weg zum Schreiben (wer darf) bzw. zur Liste, damit der Weg zu den Neuigkeiten bleibt.
 */
export function CalmNews({ skipLead }: { skipLead?: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { data: all } = useNewsHome();
  const targets = useNewsTargets();
  const canWrite = targets.club || targets.rudel.length > 0;
  const top = skipLead ? leadOf(all) : undefined;
  const data = top ? all.filter((n) => n !== top) : all;
  const lead = data.find((n) => n.important || n.pinned) ?? [...data].sort((a, b) => ((a.published_at ?? '') < (b.published_at ?? '') ? 1 : -1))[0];
  if (!lead && !canWrite) return null;
  return (
    <View testID="news-home" style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: 720 }}>
      {lead ? (
        <Pressable
          testID={`news-${lead.id}`}
          accessibilityRole="button"
          onPress={() => router.push(`/neuigkeiten/${lead.id}`)}
          style={(s) => [{ flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center' }, ...pressed(t)(s as never)]}
        >
          <Text numberOfLines={1} style={{ fontSize: FS.md - 1, color: t.muted }}>
            <Text style={{ fontWeight: '700', color: t.text }}>{lead.important ? tr('news.important') : tr('calendar.calm.news')}: </Text>
            {lead.title}
          </Text>
        </Pressable>
      ) : (
        <Pressable
          testID="news-home-write"
          accessibilityRole="button"
          onPress={() => router.push('/neuigkeiten/neu')}
          style={(s) => [{ flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center' }, ...pressed(t)(s as never)]}
        >
          <Text numberOfLines={1} style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>
            {tr('news.write')}
          </Text>
        </Pressable>
      )}
      <Pressable
        testID="news-all"
        accessibilityRole="button"
        accessibilityLabel={tr('news.all')}
        onPress={() => router.push('/neuigkeiten')}
        style={(s) => [{ minHeight: 44, minWidth: 44, paddingHorizontal: 8, alignItems: 'center', justifyContent: 'center' }, ...pressed(t)(s as never)]}
      >
        <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text, textDecorationLine: 'underline' }}>{tr('calendar.calm.allNews')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  news: { borderWidth: 1, borderRadius: RADIUS, maxWidth: 720, overflow: 'hidden' },
  newsRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingVertical: 8, paddingHorizontal: 12 },
  newsAll: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, paddingHorizontal: 12, borderTopWidth: 1 },
});
