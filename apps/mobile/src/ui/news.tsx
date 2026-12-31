/**
 * Neuigkeiten in Listen (F-NEWS-02): Karte, Abschnitt der Startseite (angeheftete und die neuesten drei, F-HOME AK4),
 * Neuigkeiten eines Rudels und die Reaktionsleiste.
 *
 * Gestaltung nach dem Entwurf „Startblock“: oben die Marken (Wichtig, Angeheftet, Zielgruppe mit Farbquadrat), Bild über
 * die volle Breite, Titel halbfett, Auszug gedämpft, unten Verfasser, Tag, Reaktionen und Kommentare. „Wichtig“ hebt die
 * ganze Karte mit dem Signalton hervor. Die Karte steht so in Kalender, Gruppenseite und „Alle Neuigkeiten“.
 */
import { dateLocale, dismissBanner, fmtDay, fmtNear, fmtTerms, fmtTime, type Locale, markdownToPlain, setNewsReaction, translate } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import * as L from 'lucide-react-native';
import { createContext, type ReactNode, useContext, useMemo, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { useGroupTone } from '../group-tones';
import { useNewsThumb } from '../attachment-context';
import { useTerms } from '../clubs/branding';
import { useDismissed, useMyRudel } from '../data';
import { useI18n } from '../i18n';
import { activeLocale } from '../locale-active';
import { type NewsRow, useNewsFeed, useNewsHome, useNewsTargets } from '../news';
import { useMe } from '../session';
import { Photo } from './image-viewer';
import { FS } from './fonts';
import { type IconType, MessageCircle, Newspaper, X } from './icons';
import { Button, CONTROL_TEXT_MAX, EmptyState, IconButton, Section, Text, useTextScale } from './kit';
import { accentText, CARD_RADIUS, focusRing, INPUT_RADIUS, RADIUS, useTheme } from './theme';

const Pin = L.Pin as unknown as IconType;
const Heart = L.Heart as unknown as IconType;

export const NEWS_REACTIONS = ['👍', '❤️', '🎉', '👏'];

/** „Ada Admin · 12.10. · Schwimmen“; Entwürfe und geplante mit ihrem Stand. */
export function newsMeta(n: NewsRow, locale: Locale = activeLocale()): string {
  return [newsByline(n, locale), newsWhere(n, locale)].filter(Boolean).join(' · ');
}

/** Verfasser und Stand ohne Zielgruppe (die Karte zeigt sie als Marke). */
function newsByline(n: NewsRow, locale: Locale): string {
  const loc = dateLocale(locale);
  let when = translate(locale, 'news.draft');
  if (n.published_at) when = fmtNear(n.published_at, loc);
  else if (n.publish_at) {
    when = translate(locale, 'news.metaScheduled', { day: fmtDay(n.publish_at, loc), time: fmtTime(n.publish_at, loc) });
  }
  return [n.author_name, when].filter(Boolean).join(' · ');
}

const newsWhere = (n: NewsRow, locale: Locale) => (n.audience === 'club' ? translate(locale, 'news.club') : (n.rudel_names ?? ''));

const isColor = (c: string | null | undefined): c is string => /^#[0-9a-f]{6}$/i.test(c ?? '');

/**
 * Farben meiner Gruppen für das Quadrat der Zielgruppe. Einmal je Liste (nicht je Karte), damit ein langer Feed nicht
 * hunderte Abfragen beobachtet; ohne Liste darum bleibt das Quadrat gedämpft.
 */
const RudelColors = createContext<ReadonlyMap<string, string> | null>(null);

export function NewsColorsProvider({ children }: { children: ReactNode }) {
  const { data } = useMyRudel();
  const tone = useGroupTone();
  const map = useMemo(() => new Map(data.filter((r) => isColor(r.color)).map((r) => [r.id, tone(r.id, r.color) as string])), [data, tone]);
  return <RudelColors.Provider value={map}>{children}</RudelColors.Provider>;
}

/** Farbe der Zielgruppe: Verein in Textfarbe, sonst die Farbe der ersten Ziel-Gruppe, die ich kenne. */
function useWhereColor(n: NewsRow): string {
  const t = useTheme();
  const colors = useContext(RudelColors);
  return useMemo(() => {
    if (n.audience === 'club') return t.text;
    let ids: string[] = [];
    try {
      ids = JSON.parse(n.rudel_ids || '[]') as string[];
    } catch {
      ids = [];
    }
    const hit = ids.find((id) => colors?.has(id));
    return (hit && colors?.get(hit)) || t.muted;
  }, [n.audience, n.rudel_ids, colors, t]);
}

/** Kleine Marke der Karten (24 px hoch, gemeinsame Rundung). */
function Mark({ label, tone, icon: Icon, square, testID }: { label: string; tone: 'signal' | 'outline' | 'muted' | 'chip'; icon?: IconType; square?: string; testID?: string }) {
  const t = useTheme();
  const look =
    tone === 'signal'
      ? { backgroundColor: t.signal }
      : tone === 'muted'
        ? { backgroundColor: t.divider }
        : tone === 'chip'
          ? { backgroundColor: t.chip }
          : { borderWidth: 1, borderColor: t.border };
  const color = tone === 'signal' ? t.onSignal : tone === 'chip' ? t.onChip : t.text;
  return (
    <View testID={testID} style={[styles.mark, look]}>
      {square ? <View style={[styles.square, { backgroundColor: square }]} /> : null}
      {Icon ? <Icon size={12} color={color} strokeWidth={2.5} /> : null}
      <Text numberOfLines={1} style={{ color, fontSize: FS.sm - 1, fontWeight: '700', flexShrink: 1 }}>
        {label}
      </Text>
    </View>
  );
}

/** Neuigkeit einer blockierten Person: zugeklappt wie ihre Nachrichten im Chat, auf Tippen sichtbar. */
export function BlockedNews({ onShow, testID }: { onShow: () => void; testID?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View testID={testID} style={[styles.draft, { borderColor: t.border }]}>
      <Text style={{ flex: 1, fontSize: FS.md, color: t.muted }}>{tr('content.news.blocked')}</Text>
      <Button testID="news-blocked-show" kind="ghost" label={tr('content.news.show')} onPress={onShow} />
    </View>
  );
}

/** Anfang des Textes bis zur ersten Liste oder Überschrift: In einer Zeile liefen deren Punkte ineinander. */
function newsPreview(body: string): string {
  const parts = body.trim().split(/\n\s*\n/);
  const end = parts.findIndex((p) => /^\s*(#|[-*•]\s|\d+\.\s)/.test(p));
  return markdownToPlain((end > 0 ? parts.slice(0, end) : parts).join('\n\n'));
}

export function NewsCard({ n, testID }: { n: NewsRow; testID?: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const preview = useMemo(() => newsPreview(n.body), [n.body]);
  const thumb = useNewsThumb(n.id);
  const whereColor = useWhereColor(n);
  const where = newsWhere(n, locale);
  // Nach dem Ende von „Wichtig“ eine Neuigkeit wie jede andere; Entwürfe zeigen, was eingestellt ist
  const important = !!(n.published ? n.important_now : n.important);
  const [revealed, setRevealed] = useState(false);
  if (n.blocked && !revealed) return <BlockedNews testID={testID ?? `news-${n.id}`} onShow={() => setRevealed(true)} />;
  const counts = (
    <>
      {n.reaction_count ? (
        <View accessibilityLabel={tr('news.reactions', { count: n.reaction_count })} style={styles.count}>
          <Heart size={14} color={t.muted} strokeWidth={2} />
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{n.reaction_count}</Text>
        </View>
      ) : null}
      {n.comment_count ? (
        <View accessibilityLabel={tr('news.commentsCount', { count: n.comment_count })} style={styles.count}>
          <MessageCircle size={14} color={t.muted} strokeWidth={2} />
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{n.comment_count}</Text>
        </View>
      ) : null}
    </>
  );
  return (
    <Pressable
      testID={testID ?? `news-${n.id}`}
      accessibilityRole="button"
      onPress={() => router.push(`/news/${n.id}`)}
      style={(s) => [
        styles.card,
        important ? { backgroundColor: t.surface2, borderColor: t.signal } : { backgroundColor: t.surface, borderColor: t.dark ? 'transparent' : t.divider },
        (s as { focused?: boolean }).focused && focusRing(t),
        s.pressed && { opacity: 0.85 },
      ]}
    >
      <View style={styles.marks}>
        {important ? <Mark testID="news-important" label={tr('news.important')} tone="signal" /> : null}
        {n.pinned ? <Mark testID="news-pinned" label={tr('news.pinned')} tone="outline" icon={Pin} /> : null}
        {where ? <Mark label={where} tone="muted" square={whereColor} /> : null}
      </View>
      {thumb ? <Photo att={{ id: thumb, name: '', kind: 'image' }} variant="preview" style={styles.image} /> : null}
      <Text style={{ fontSize: FS.xl - 2, lineHeight: 24, fontWeight: '700', color: t.text }}>{n.title}</Text>
      {preview ? (
        <Text numberOfLines={3} style={{ fontSize: FS.md - 1, lineHeight: 21, color: t.muted }}>
          {preview}
        </Text>
      ) : null}
      <View style={styles.foot}>
        <Text numberOfLines={1} style={{ flex: 1, fontSize: FS.sm, color: t.muted }}>
          {newsByline(n, locale)}
        </Text>
        {counts}
      </View>
    </Pressable>
  );
}

/** Eigener Entwurf oder geplante Neuigkeit: schmale Zeile mit gestricheltem Rahmen (Entwurf „Deine Entwürfe“). */
export function NewsDraftRow({ n }: { n: NewsRow }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const moderated = !!n.moderated_at;
  const label = moderated ? tr('news.removed') : n.publish_at ? tr('news.scheduled') : tr('news.draft');
  return (
    <Pressable
      testID={`news-${n.id}`}
      accessibilityRole="button"
      onPress={() => router.push(`/news/${n.id}`)}
      style={(s) => [styles.draft, { borderColor: t.border }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.85 }]}
    >
      <Mark label={label} tone={n.publish_at && !moderated ? 'chip' : moderated ? 'muted' : 'outline'} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
          {n.title}
        </Text>
        <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
          {newsMeta(n, locale)}
        </Text>
      </View>
    </Pressable>
  );
}

/** Startseite: angeheftete und die neuesten drei meiner Zielgruppen, darunter „Alle Neuigkeiten“. */
export function NewsSection() {
  const { t: tr } = useI18n();
  const { data } = useNewsHome();
  const targets = useNewsTargets();
  const canWrite = targets.club || targets.rudel.length > 0;
  return (
    <Section
      title={tr('news.title')}
      testID="news-home"
      action={<Button testID="news-all" kind="ghost" label={tr('news.all')} onPress={() => router.push('/news')} />}
    >
      {data.length ? (
        <NewsColorsProvider>
          <View style={{ gap: 10, maxWidth: 720 }}>
            {data.map((n) => (
              <NewsCard key={n.id} n={n} />
            ))}
          </View>
        </NewsColorsProvider>
      ) : (
        <EmptyState
          testID="news-home-empty"
          icon={Newspaper}
          title={tr('news.empty')}
          action={canWrite ? { label: tr('news.write'), onPress: () => router.push('/news/new'), testID: 'news-home-write' } : undefined}
        >
          {tr('news.homeEmpty')}
        </EmptyState>
      )}
    </Section>
  );
}

const CHANNEL_CARD_DAYS = 14;
/** Darunter (Handy quer, 200 % Zoom) bliebe neben Kopf, Reitern und Eingabe kein Platz für die Nachrichten. */
const CHANNEL_CARD_MIN_HEIGHT = 560;

/**
 * Kanal einer Gruppe (F-RUD-02 AK3): die angeheftete oder neueste Neuigkeit an die Gruppe der letzten 14 Tage als Zeile
 * über dem Chat, nicht bei wenig Höhe. Wegklicken gilt je Neuigkeit und nur auf dem Gerät (`dismissed_banner`).
 */
export function useChannelNews(rudelId: string): { n: NewsRow; count: number } | null {
  const { data } = useNewsFeed(rudelId);
  const dismissed = useDismissed();
  const since = Date.now() - CHANNEL_CARD_DAYS * 86_400_000;
  const n = data.find((x) => !x.blocked && (x.pinned || Date.parse(x.published_at ?? '') >= since) && !dismissed.has(`news:${x.id}`));
  const low = useWindowDimensions().height / Math.max(1, useTextScale()) < CHANNEL_CARD_MIN_HEIGHT;
  // Bei wenig Höhe oder großer Schrift hat der Kanal Vorrang; die Neuigkeit steht weiter unter „Neuigkeiten“ der Gruppe
  return n && !low ? { n, count: data.length } : null;
}

export function ChannelNewsRow({ n, count, rudelId }: { n: NewsRow; count: number; rudelId: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const db = usePowerSync();
  return (
    <View testID="channel-news" style={{ minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 12, paddingRight: 2 }}>
      <Pressable
        testID={`channel-news-${n.id}`}
        accessibilityRole="button"
        onPress={() => router.push(`/news/${n.id}`)}
        style={(s) => [{ flex: 1, minWidth: 0, minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 6 }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
      >
        <Newspaper size={20} color={n.important_now ? t.signal : t.text} strokeWidth={2} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text numberOfLines={1} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
            {n.title}
          </Text>
          <Text numberOfLines={1} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.sm, color: t.muted }}>
            {n.important_now ? `${tr('news.important')}, ` : n.pinned ? `${tr('news.pinned')}, ` : ''}
            {fmtTerms(tr('news.channelCard'), g)} · {fmtNear(n.published_at ?? n.created_at, dateLocale(locale))}
          </Text>
        </View>
      </Pressable>
      {count > 1 ? (
        <Pressable testID="channel-news-all" accessibilityRole="link" onPress={() => router.push(`/news?group=${rudelId}`)} style={{ minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' }}>
          <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.sm, fontWeight: '700', color: accentText(t) }}>{tr('news.channelMore', { count })}</Text>
        </Pressable>
      ) : null}
      <IconButton testID="channel-news-hide" icon={X} size={18} label={tr('news.channelHide')} onPress={() => void dismissBanner(db, `news:${n.id}`)} />
    </View>
  );
}

/** Rudel-Seite: Neuigkeiten an dieses Rudel und „Neuigkeit schreiben“ für Berechtigte. */
export function RudelNews({ rudelId }: { rudelId: string }) {
  const { t: tr } = useI18n();
  const { data } = useNewsFeed(rudelId);
  const targets = useNewsTargets();
  const canWrite = targets.rudel.some((r) => r.id === rudelId);
  if (!data.length && !canWrite) return null;
  return (
    <Section
      title={tr('news.title')}
      testID="rudel-news"
      action={canWrite ? <Button testID="rudel-news-write" kind="secondary" label={tr('news.write')} onPress={() => router.push(`/news/new?group=${rudelId}`)} /> : undefined}
    >
      <NewsColorsProvider>
        <View style={{ gap: 10, maxWidth: 720 }}>
          {data.slice(0, 3).map((n) => (
            <NewsCard key={n.id} n={n} />
          ))}
        </View>
      </NewsColorsProvider>
      {data.length > 3 ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button kind="ghost" label={tr('news.all')} onPress={() => router.push(`/news?group=${rudelId}`)} />
        </View>
      ) : null}
    </Section>
  );
}

/** Reaktionen (F-NEWS-02 AK2): je Emoji Zahl und eigene Auswahl; offline über die Command-Queue. */
export function NewsReactions({ newsId, raw, disabled }: { newsId: string; raw: string; disabled?: boolean }) {
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const list = useMemo(() => {
    try {
      return (JSON.parse(raw || '[]') as { emoji: string; member_id: string }[]).filter((r) => r.emoji);
    } catch {
      return [];
    }
  }, [raw]);
  const emojis = [...new Set([...NEWS_REACTIONS, ...list.map((r) => r.emoji)])];
  const ring = t.text;
  return (
    <View testID="news-reactions" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
      {emojis.map((e) => {
        const n = list.filter((r) => r.emoji === e).length;
        const mine = list.some((r) => r.emoji === e && r.member_id === me);
        return (
          <Pressable
            key={e}
            testID={`news-react-${e}`}
            accessibilityRole="button"
            accessibilityState={{ selected: mine, disabled: !!disabled }}
            disabled={disabled}
            onPress={() => void setNewsReaction(db, me, newsId, e, !mine)}
            style={(s) => [
              styles.reaction,
              mine ? { backgroundColor: t.chip, borderColor: ring } : { backgroundColor: 'transparent', borderColor: t.border },
              (s as { focused?: boolean }).focused && focusRing(t),
              s.pressed && { opacity: 0.8 },
            ]}
          >
            <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: mine ? ring : t.text }}>{n ? `${e} ${n}` : e}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { gap: 8, padding: 14, borderRadius: CARD_RADIUS, borderWidth: 1 },
  marks: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  mark: { minHeight: 24, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, borderRadius: RADIUS, maxWidth: '100%' },
  square: { width: 8, height: 8, borderRadius: 2 },
  image: { width: '100%', height: 120, borderRadius: RADIUS },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  count: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  draft: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 12, borderRadius: CARD_RADIUS, borderWidth: 1, borderStyle: 'dashed' },
  reaction: { minHeight: 44, minWidth: 52, paddingHorizontal: 12, borderRadius: INPUT_RADIUS, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
});
