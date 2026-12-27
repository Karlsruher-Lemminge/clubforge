/**
 * Terminvorschau offener Gruppen (Migration 0032): Gruppen können Titel und Zeit ihrer Termine für alle Mitglieder des
 * Vereins zeigen. Das Gerät kennt davon nur Titel, Zeit, Absage und Gruppe (eigene Tabelle `event_preview`), nie Ort,
 * Beschreibung oder Zusagen. Im Kalender stehen Vorschauen nach der Uhrzeit zwischen den echten Terminen, gedämpft und mit „Vorschau“; der
 * Tipp führt zu einer schmalen Seite mit „Beitreten“ bzw. „Anfragen“. Nach dem Beitritt kommt der echte Termin per Sync,
 * dann verschwindet die Vorschau (Q_EVENT_PREVIEWS).
 */
import { CALENDAR_PREVIEWS_OFF, cap, dateLocale, dismissBanner, fmtNear, fmtTime, fmtWhen, joinRudel, Q_EVENT_PREVIEW, Q_EVENT_PREVIEWS, type RudelVisibility } from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useGroupTone } from '../group-tones';
import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useI18n } from '../i18n';
import { type EventGroup, eventGroups, useDismissed } from '../data';
import { useMe } from '../session';
import { NotVisibleEvent } from './calendar-groups';
import { FS } from './fonts';
import { GroupAvatar } from './group-icon';
import { Button, CONTROL_TEXT_MAX, Group, ListRow, Loading, NavyHeader, Screen, SwitchRow, Tag, Text } from './kit';
import { CARD_RADIUS, statusFill, useTheme } from './theme';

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
  return (
    <View testID="calendar-previews">
      <SwitchRow
        testID="calendar-previews-toggle"
        label={tr('calendar.showOtherEvents', { events: E.other, groups: g.other })}
        help={tr('calendar.previewHelp')}
        value={shown}
        onChange={onChange}
      />
    </View>
  );
}

const back = () => (router.canGoBack() ? router.back() : router.replace('/kalender'));

/**
 * Seite einer Vorschau (Entwurf „Terminvorschau“): Titel und Zeit im Kopf wie beim Termin, der Hinweis auf Ort und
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
  // Bestätigung: beigetreten (offen) sagt, dass der Termin per Sync kommt; nur angefragt, dass die Admins entscheiden
  const joinedOpen = groups.some((r) => joined.includes(r.id) && r.visibility === 'open');
  const done = !joined.length
    ? null
    : !status.connected
      ? tr('calendar.offlineJoin')
      : joinedOpen
        ? tr('calendar.previewSync', { theNom: cap(E.the.nom) })
        : tr('calendar.previewPage.requested');
  const from = p.all_day ? fmtNear(p.start_at, fmtLocale) : fmtWhen(p.start_at, fmtLocale);
  const struck = p.cancelled_at ? 'line-through' : 'none';
  return (
    <View testID="preview-screen" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader
        onBack={back}
        backLabel={tr('common.back')}
        title={p.title}
        titleStyle={{ textDecorationLine: struck }}
        subtitle={
          <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md - 1, color: t.mutedOnNavy, fontVariant: ['tabular-nums'], textDecorationLine: struck }}>
            {`${from}${p.all_day ? `, ${tr('calendar.allDay')}` : ` ${tr('calendar.home.until', { time: fmtTime(p.end_at, fmtLocale) })}`}`}
          </Text>
        }
      />
      <Screen>
        <View style={{ gap: 16 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <Tag tone="muted" label={tr('calendar.previewPage.only')} />
            {p.cancelled_at ? <Tag testID="preview-cancelled" tone="signal" label={tr('calendar.cancelled')} /> : null}
          </View>
          <Text testID="preview-note" style={{ fontSize: FS.md, lineHeight: 23, color: t.text }}>
            {tr('calendar.previewNote', { members: M.other, theNom: E.the.nom })}
          </Text>
          <View style={{ gap: 8 }}>
          <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '500', color: t.muted }}>
            {groups.length > 1 ? tr('calendar.previewPage.forTheseGroups', { other: g.other }) : tr('calendar.previewPage.forThisGroup', { thisAcc: g.this.acc })}
          </Text>
          <Group>
            {groups.map((r) => {
              const member = !!r.member || (joined.includes(r.id) && r.visibility === 'open');
              const pending = !!r.requested || (joined.includes(r.id) && r.visibility === 'request');
              return (
                <ListRow
                  key={r.id}
                  testID={`preview-rudel-${r.id}`}
                  chevron={false}
                  leading={<GroupAvatar id={r.id} name={r.name} color={tone(r.id, r.color)} size={40} />}
                  title={r.name}
                  subtitle={r.visibility === 'open' ? tr('calendar.openJoin') : tr('calendar.requestJoin')}
                  trailing={
                    member ? (
                      <Tag testID={`preview-joined-${r.id}`} tone="chip" label={tr('calendar.joined')} />
                    ) : pending ? (
                      <Tag testID={`preview-requested-${r.id}`} tone="outline" label={tr('calendar.requested')} />
                    ) : (
                      <Button testID={`preview-join-${r.id}`} kind={groups.length > 1 ? 'secondary' : 'primary'} label={r.visibility === 'open' ? tr('calendar.join') : tr('calendar.request')} onPress={() => join(r)} />
                    )
                  }
                />
              );
            })}
          </Group>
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
  done: { paddingVertical: 12, paddingHorizontal: 14, borderRadius: CARD_RADIUS },
});
