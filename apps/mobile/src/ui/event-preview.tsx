/**
 * Terminvorschau offener Gruppen (Migration 0032): Gruppen können Titel und Zeit ihrer Termine für alle Mitglieder des
 * Vereins zeigen. Das Gerät kennt davon nur Titel, Zeit, Absage und Gruppe (eigene Tabelle `event_preview`), nie Ort,
 * Beschreibung oder Zusagen. Im Kalender stehen Vorschauen gestrichelt und mit „Vorschau“ unter den echten Terminen; der
 * Tipp führt zu einer schmalen Seite mit „Beitreten“ bzw. „Anfragen“. Nach dem Beitritt kommt der echte Termin per Sync,
 * dann verschwindet die Vorschau (Q_EVENT_PREVIEWS).
 */
import { CALENDAR_PREVIEWS_OFF, cap, dateLocale, dismissBanner, fmtDayLong, fmtTime, joinRudel, Q_EVENT_PREVIEW, Q_EVENT_PREVIEWS, type RudelVisibility } from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useGroupTone } from '../group-tones';
import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useCalm } from '../display';
import { useI18n } from '../i18n';
import { type EventGroup, eventGroups, useDismissed } from '../data';
import { useMe } from '../session';
import { NotVisibleEvent } from './calendar-groups';
import { FAMILY, FS } from './fonts';
import { Info } from './icons';
import { Avatar, Button, GroupChips, Loading, NavyHeader, Screen, SwitchRow, Tag, Text } from './kit';
import { currentRow } from './split';
import { focusRing, RADIUS, statusFill, useTheme } from './theme';

export interface PreviewRow {
  id: string;
  title: string;
  all_day: number;
  start_at: string;
  end_at: string;
  cancelled_at: string | null;
  /** JSON-Array der Gruppen (id, name, color) */
  groups: string;
}

interface PreviewGroup extends EventGroup {
  visibility: RudelVisibility;
  member: number;
  requested: number;
}

export function usePreviews(fromIso: string, toIso: string) {
  const me = useMe();
  return useQuery<PreviewRow>(Q_EVENT_PREVIEWS, [me, fromIso, toIso]);
}

/** Schalter im Kalender, je Gerät gemerkt (Standard: Vorschauen zeigen). */
export function usePreviewsShown(): [boolean, (show: boolean) => void] {
  const db = usePowerSync();
  const off = useDismissed().has(CALENDAR_PREVIEWS_OFF);
  const set = (show: boolean) => void dismissBanner(db, CALENDAR_PREVIEWS_OFF, !show);
  return [!off, set];
}

export function PreviewToggle({ shown, onChange }: { shown: boolean; onChange: (show: boolean) => void }) {
  const { t: tr } = useI18n();
  const g = useTerms();
  const E = useAllTerms().event;
  // „Minimalistisch“: nur die Zeile mit dem Schalter, die Erklärung steht auf der Vorschau selbst
  const calm = useCalm();
  return (
    <View testID="calendar-previews" style={{ maxWidth: 720 }}>
      <SwitchRow
        testID="calendar-previews-toggle"
        label={tr('calendar.showOtherEvents', { events: E.other, groups: g.other })}
        help={calm ? undefined : tr('calendar.previewHelp')}
        value={shown}
        onChange={onChange}
      />
    </View>
  );
}

/** Vorschau in der Terminliste: aufgebaut wie die Terminzeile, gestrichelt und gedämpft, mit „Vorschau“ und den Gruppen. */
export function PreviewCard({ p, opened }: { p: PreviewRow; /** steht rechts daneben offen */ opened?: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const cancelled = !!p.cancelled_at;
  const time = p.all_day ? tr('calendar.allDay') : tr('calendar.timeRange', { start: fmtTime(p.start_at, fmtLocale), end: fmtTime(p.end_at, fmtLocale) });
  const a11y = cancelled ? tr('calendar.previewTitleTimeCancelled', { title: p.title, time }) : tr('calendar.previewTitleTime', { title: p.title, time });
  return (
    <Pressable
      testID={`preview-${p.id}`}
      accessibilityRole="button"
      accessibilityLabel={a11y}
      {...currentRow(opened)}
      onPress={() => router.push(`/vorschau/${p.id}`)}
      style={({ pressed, focused }: { pressed: boolean; focused?: boolean }) => [
        styles.card,
        { borderColor: t.border },
        opened && { backgroundColor: t.surface2 },
        focused ? focusRing(t) : null,
        pressed && { opacity: 0.8 },
      ]}
    >
      <View style={styles.time}>
        {p.all_day ? (
          <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.muted }}>{tr('calendar.allDay')}</Text>
        ) : (
          <>
            <Text numberOfLines={1} style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: t.muted, fontVariant: ['tabular-nums'] }}>{fmtTime(p.start_at, fmtLocale)}</Text>
            <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{tr('calendar.home.until', { time: fmtTime(p.end_at, fmtLocale) })}</Text>
          </>
        )}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text style={{ fontSize: FS.lg, fontWeight: '700', lineHeight: 21, color: t.muted, textDecorationLine: cancelled ? 'line-through' : 'none' }}>{p.title}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <Tag testID="preview-badge" tone="muted" label={cancelled ? tr('calendar.previewCancelled') : tr('calendar.preview')} />
          <GroupChips testID={`preview-groups-${p.id}`} groups={eventGroups(p)} />
        </View>
      </View>
    </Pressable>
  );
}

const back = () => (router.canGoBack() ? router.back() : router.replace('/kalender'));

/**
 * Seite einer Vorschau (Entwurf „Terminvorschau“): gestrichelte Karte mit Titel und Zeit, der Hinweis auf Ort und
 * Details, darunter die Gruppen mit „Beitreten“ bzw. „Anfragen“ und nach dem Tippen die Bestätigung.
 */
export function PreviewScreen({ id }: { id: string }) {
  const tone = useGroupTone();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const fmtLocale = dateLocale(locale);
  const g = useTerms();
  const { member: M, event: E } = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const status = useStatus();
  const { data, isLoading } = useQuery<PreviewRow & { known: number }>(Q_EVENT_PREVIEW, [id, me]);
  const [joined, setJoined] = useState<string[]>([]);
  const p = data[0];
  // Nach dem Beitritt kennt das Gerät den echten Termin: dorthin wechseln
  useEffect(() => {
    if (p?.known) router.replace(`/termin/${id}`);
  }, [p?.known, id]);

  if (isLoading || !p)
    return (
      <View testID="preview-screen" style={{ flex: 1, backgroundColor: t.bg }}>
        <NavyHeader onBack={back} backLabel={tr('common.back')} title={tr('calendar.preview')} />
        {isLoading ? <Loading label={tr('common.loading')} /> : <NotVisibleEvent />}
      </View>
    );

  const groups = eventGroups(p) as PreviewGroup[];
  const join = (r: PreviewGroup) => void joinRudel(db, me, r.id, r.visibility).then(() => setJoined((j) => [...j, r.id]));
  const accent = t.text;
  // Bestätigung: beigetreten (offen) sagt, dass der Termin per Sync kommt; nur angefragt, dass die Admins entscheiden
  const joinedOpen = groups.some((r) => joined.includes(r.id) && r.visibility === 'open');
  const done = !joined.length
    ? null
    : !status.connected
      ? tr('calendar.offlineJoin')
      : joinedOpen
        ? tr('calendar.previewSync', { theNom: cap(E.the.nom) })
        : tr('calendar.previewPage.requested');
  return (
    <View testID="preview-screen" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader onBack={back} backLabel={tr('common.back')} title={tr('calendar.preview')} />
      <Screen>
        <View style={{ gap: 16, maxWidth: 720, width: '100%' }}>
          <View testID="preview-card" style={[styles.hero, { borderColor: t.border }]}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <Tag tone="muted" label={tr('calendar.previewPage.only')} />
              {p.cancelled_at ? <Tag testID="preview-cancelled" tone="signal" label={tr('calendar.cancelled')} /> : null}
            </View>
            <Text
              accessibilityRole="header"
              style={{ marginTop: 4, fontFamily: FAMILY.display, fontSize: FS.xxxl, lineHeight: 40, color: t.text, textDecorationLine: p.cancelled_at ? 'line-through' : 'none' }}
            >
              {p.title}
            </Text>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', flexWrap: 'wrap', gap: 14 }}>
              {p.all_day ? null : (
                <Text style={{ fontFamily: FAMILY.display, fontSize: 60, lineHeight: 58, color: accent, fontVariant: ['tabular-nums'] }}>{fmtTime(p.start_at, fmtLocale)}</Text>
              )}
              <View style={{ paddingBottom: 2, flexShrink: 1 }}>
                <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{fmtDayLong(p.start_at, fmtLocale, 'always')}</Text>
                <Text style={{ fontSize: FS.md - 1, color: t.muted }}>
                  {p.all_day ? tr('calendar.allDay') : tr('calendar.home.until', { time: fmtTime(p.end_at, fmtLocale) })}
                </Text>
              </View>
            </View>
            <GroupChips testID="preview-groups" groups={groups} />
            <View style={[styles.locked, { backgroundColor: t.surface }]}>
              <Info size={16} color={t.muted} strokeWidth={2} />
              <Text style={{ flex: 1, fontSize: FS.md - 1, color: t.muted }}>{tr('calendar.previewPage.locked')}</Text>
            </View>
          </View>
          <Text testID="preview-note" style={{ fontSize: FS.md, lineHeight: 23, color: t.text }}>
            {tr('calendar.previewNote', { members: M.other, theNom: E.the.nom })}
          </Text>
          <View style={{ gap: 8 }}>
            <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '500', color: t.muted }}>
              {groups.length > 1 ? tr('calendar.previewPage.forTheseGroups', { other: g.other }) : tr('calendar.previewPage.forThisGroup', { thisAcc: g.this.acc })}
            </Text>
            {groups.map((r) => {
              const member = !!r.member || (joined.includes(r.id) && r.visibility === 'open');
              const pending = !!r.requested || (joined.includes(r.id) && r.visibility === 'request');
              return (
                <View key={r.id} testID={`preview-rudel-${r.id}`} style={[styles.group, { backgroundColor: t.surface }]}>
                  <Avatar name={r.name} color={tone(r.id, r.color)} size={40} />
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{r.name}</Text>
                    <Text style={{ fontSize: FS.sm, color: t.muted }}>{r.visibility === 'open' ? tr('calendar.openJoin') : tr('calendar.requestJoin')}</Text>
                  </View>
                  {member ? (
                    <Tag testID={`preview-joined-${r.id}`} tone="chip" label={tr('calendar.joined')} />
                  ) : pending ? (
                    <Tag testID={`preview-requested-${r.id}`} tone="outline" label={tr('calendar.requested')} />
                  ) : (
                    <Button testID={`preview-join-${r.id}`} label={r.visibility === 'open' ? tr('calendar.join') : tr('calendar.request')} onPress={() => join(r)} />
                  )}
                </View>
              );
            })}
          </View>
          {done ? (
            <View testID="preview-sync" style={[styles.done, { backgroundColor: statusFill(t).bg }]}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', lineHeight: 22, color: statusFill(t).fg }}>{done}</Text>
            </View>
          ) : null}
          <Text style={{ fontSize: FS.sm, lineHeight: 20, color: t.muted }}>{tr('calendar.previewPage.footer', { groups: g.other })}</Text>
        </View>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: 14, borderWidth: 1, borderStyle: 'dashed', borderRadius: RADIUS, paddingVertical: 10, paddingHorizontal: 12, minHeight: 52 },
  // Mindestbreite statt fester Breite: die Uhrzeit bricht sonst je nach Schriftpaar und „Gut lesbar“ um
  time: { minWidth: 68, flexShrink: 0 },
  hero: { padding: 16, borderRadius: RADIUS, borderWidth: 1, borderStyle: 'dashed', gap: 8 },
  locked: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36, paddingVertical: 6, paddingHorizontal: 12, borderRadius: RADIUS, marginTop: 8 },
  group: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: RADIUS },
  done: { paddingVertical: 12, paddingHorizontal: 14, borderRadius: RADIUS },
});
