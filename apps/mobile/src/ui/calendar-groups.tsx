/**
 * Kalender und Gruppen: Der Kalender zeigt Vereinstermine und die Termine der eigenen Gruppen. Ein Hinweis sagt das und
 * führt zu einer Liste der offenen und „auf Anfrage“-Gruppen, denen man direkt hier beitritt, ohne den Tab zu wechseln.
 * Private Gruppen stehen nicht darin (sie sind nicht synchronisiert). Die Rechte bleiben, wie sie sind: Termine einer
 * Gruppe kommen erst nach dem Beitritt per Sync.
 */
import { CALENDAR_GROUPS_HINT, calendarGroupsHint, cap, dismissHint, joinRudel, parseDismissedHints, Q_JOINABLE_RUDEL, Q_MY_DISMISSED_HINTS, type RudelVisibility } from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useDiscoverRudel, useMyRudel } from '../data';
import { useCalm } from '../display';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { Info, Users, X } from './icons';
import { Avatar, Button, EmptyState, Group, IconButton, ListRow, Tag, Text } from './kit';
import { accentText, CARD_RADIUS, FONT, RADIUS, useTheme } from './theme';

/** Eigene Gruppen (wie „Meine“ in der Gruppenliste) und beitretbare ohne offene Anfrage. */
export function useGroupCounts() {
  const mine = useMyRudel();
  const discover = useDiscoverRudel();
  return {
    loading: mine.isLoading || discover.isLoading,
    myGroups: mine.data.filter((r) => !r.hidden && !r.archived_at).length,
    joinable: discover.data.filter((r) => r.request_status !== 'pending').length,
  };
}

export interface GroupsHintState {
  loading: boolean;
  myGroups: number;
  joinable: number;
  dismissed: boolean;
}

/**
 * Was der Hinweis zum Entscheiden braucht. Der Kalender lädt es neben den Terminen und reicht es durch: Fragte der Hinweis
 * selbst erst beim Erscheinen, käme er nach der Liste und schöbe sie unter dem Finger weg.
 */
export function useGroupsHint(): GroupsHintState {
  const counts = useGroupCounts();
  // Je Person auf dem Server (alle Geräte, übersteht das Abmelden); früher nur lokal weggeklickt zählt weiter
  const hints = useQuery<{ dismissed_hints: string | null }>(Q_MY_DISMISSED_HINTS, [useMe()]);
  const local = useQuery('SELECT id FROM dismissed_banner WHERE id = ?', [CALENDAR_GROUPS_HINT]);
  return {
    ...counts,
    loading: counts.loading || hints.isLoading || local.isLoading,
    dismissed: local.data.length > 0 || parseDismissedHints(hints.data[0]?.dismissed_hints).includes(CALENDAR_GROUPS_HINT),
  };
}

/**
 * Hinweis über der Terminliste. `upcoming`: Zahl der kommenden Termine (null in der Wochenansicht); bei keinem eigenen
 * Rudel bzw. wenigen Terminen bleibt die Erklärung stehen, sonst lässt sie sich wegklicken (je Gerät). `previews`: Zahl
 * der sichtbaren Vorschauen anderer Gruppen (Migration 0032); dann sagt der Text, was sie sind.
 */
export function CalendarGroupsHint({ state, upcoming, previews = 0 }: { state: GroupsHintState; upcoming: number | null; previews?: number }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const E = useAllTerms().event;
  const db = usePowerSync();
  const me = useMe();
  const calm = useCalm();
  const [open, setOpen] = useState(false);
  const kind = state.loading ? 'none' : calendarGroupsHint({ ...state, upcoming });
  if (kind === 'none') return null;
  const dismiss = () => void dismissHint(db, me, CALENDAR_GROUPS_HINT);
  const preview = tr('calendar.previewHint', { groups: g.other });
  let text: string;
  if (state.myGroups === 0) {
    const base = tr('calendar.noneInGroup', { noneDat: g.none.dat, events: E.other });
    text = previews ? `${base}. ${preview}` : `${base}${tr('calendar.noneJoin', { events: E.other, aGen: g.a.gen })}`;
  } else {
    const base = tr('calendar.yourGroups', { events: E.other, groups: g.other, count: state.myGroups });
    if (previews) text = `${base} ${preview}`;
    else if (kind === 'explain') text = `${base} ${tr('calendar.moreEvents', { events: E.other, groups: g.other })}`;
    else text = base;
  }
  const discover = state.myGroups === 0 ? tr('calendar.discover', { groups: g.other }) : tr('calendar.discoverMore', { groups: g.other });
  // „Minimalistisch“ (F-DAR-04 AK9): leise Textzeile unter den Tagen statt Kasten über dem Kalender
  if (calm)
    return (
      <>
        <View testID="calendar-groups-hint" accessibilityRole="summary" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 4, maxWidth: 720 }}>
          <Text testID="calendar-groups-text" style={{ flex: 1, color: t.muted, fontSize: FS.sm, lineHeight: 20, paddingVertical: 12 }}>
            {text}{' '}
            <Text testID="calendar-groups-discover" accessibilityRole="link" onPress={() => setOpen(true)} style={{ color: t.text, fontWeight: '700', textDecorationLine: 'underline' }}>
              {discover}
            </Text>
          </Text>
          {kind === 'hint' ? <IconButton testID="calendar-groups-dismiss" icon={X} size={16} label={tr('calendar.hideHint')} onPress={dismiss} /> : null}
        </View>
        {open ? <JoinGroupsSheet onClose={() => setOpen(false)} /> : null}
      </>
    );
  return (
    <>
      <View
        testID="calendar-groups-hint"
        accessibilityRole="summary"
        style={[styles.hint, { backgroundColor: t.surface, borderColor: kind === 'explain' ? accentText(t) : t.divider, borderWidth: kind === 'explain' || !t.dark ? 1 : 0 }]}
      >
        <Info size={18} color={accentText(t)} strokeWidth={2} />
        <View style={{ flex: 1, gap: 6 }}>
          <Text testID="calendar-groups-text" style={{ color: t.text, fontSize: FS.sm, lineHeight: 20 }}>
            {text}
          </Text>
          <View style={{ flexDirection: 'row' }}>
            <Button
              testID="calendar-groups-discover"
              kind={kind === 'explain' ? 'primary' : 'secondary'}
              label={discover}
              onPress={() => setOpen(true)}
            />
          </View>
        </View>
        {kind === 'hint' ? <IconButton testID="calendar-groups-dismiss" icon={X} size={18} label={tr('calendar.hideHint')} onPress={dismiss} /> : null}
      </View>
      {open ? <JoinGroupsSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

interface JoinableRow {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  visibility: RudelVisibility;
  member_count: number;
  department_name: string | null;
  request_status: string | null;
  member: number;
  matches: number;
}

/** Offene und „auf Anfrage“-Gruppen zum Beitreten, ohne Tab-Wechsel; nach dem Beitritt bleibt die Zeile mit „beigetreten“. */
export function JoinGroupsSheet({ onClose }: { onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const { member: M, event: E } = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const insets = useSafeAreaInsets();
  const status = useStatus();
  const { data } = useQuery<JoinableRow>(Q_JOINABLE_RUDEL, [me]);
  // in dieser Sitzung beigetreten: bleiben sichtbar, damit man sieht, dass es geklappt hat
  const [joined, setJoined] = useState<string[]>([]);
  const rows = data.filter((r) => !r.member || joined.includes(r.id));
  const join = (r: JoinableRow) => void joinRudel(db, me, r.id, r.visibility).then(() => setJoined((j) => [...j, r.id]));
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={tr('common.close')} accessibilityRole="button" />
      <View testID="groups-sheet" style={[styles.sheet, { backgroundColor: t.surface, paddingBottom: Math.max(insets.bottom, 16) }]}>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Users size={22} color={accentText(t)} strokeWidth={2} />
            <Text accessibilityRole="header" style={[FONT.heading, { flex: 1, fontSize: FS.xl, color: t.text }]}>
              {tr('calendar.discover', { groups: g.other })}
            </Text>
            <IconButton testID="groups-sheet-close" icon={X} label={tr('common.close')} onPress={onClose} />
          </View>
          <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
            {tr('calendar.joinExplain', { events: E.other, aGen: g.a.gen, members: M.other })}
          </Text>
          {rows.length === 0 ? (
            <Text testID="groups-sheet-empty" style={{ fontSize: FS.sm, color: t.muted }}>
              {tr('calendar.noMoreOpen', { groups: g.other })}
            </Text>
          ) : (
            <Group>
              {rows.map((r) => {
                const member = !!r.member || (joined.includes(r.id) && r.visibility === 'open');
                const pending = r.request_status === 'pending' || (joined.includes(r.id) && r.visibility === 'request');
                return (
                  <ListRow
                    key={r.id}
                    testID={`sheet-rudel-${r.id}`}
                    chevron={false}
                    leading={<Avatar name={r.name} color={r.color} size={36} />}
                    title={r.name}
                    subtitle={[r.description, `${r.member_count} ${M.other}, ${tr(`calendar.visibility.${r.visibility}`)}`].filter(Boolean).join(' · ')}
                    trailing={
                      member ? (
                        <Tag testID={`sheet-joined-${r.id}`} tone="chip" label={tr('calendar.joined')} />
                      ) : pending ? (
                        <Tag testID={`sheet-requested-${r.id}`} tone="outline" label={tr('calendar.requested')} />
                      ) : (
                        <Button testID={`sheet-join-${r.id}`} kind="secondary" label={r.visibility === 'open' ? tr('calendar.join') : tr('calendar.request')} onPress={() => join(r)} />
                      )
                    }
                  />
                );
              })}
            </Group>
          )}
          {joined.length ? (
            <Text testID="groups-sheet-sync" style={{ fontSize: FS.sm, color: t.muted }}>
              {status.connected
                ? tr('calendar.sheetSync', { events: E.other })
                : tr('calendar.sheetOffline', { events: E.other })}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <Button
              testID="groups-sheet-all"
              kind="ghost"
              label={tr('calendar.seeAllGroups', { groups: g.other })}
              onPress={() => {
                onClose();
                router.push('/rudel');
              }}
            />
            <Button testID="groups-sheet-done" label={tr('common.done')} onPress={onClose} />
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

/**
 * Termin-Link ohne Termin: Termine einer Gruppe sind für Nicht-Mitglieder nicht synchronisiert, das Gerät weiß also
 * nicht, zu welcher Gruppe er gehört. Darum allgemein erklären und das Beitreten anbieten, ohne etwas zu verraten.
 */
export function NotVisibleEvent() {
  const { t: tr } = useI18n();
  const g = useTerms();
  const { event: E, member: M } = useAllTerms();
  const counts = useGroupCounts();
  const [open, setOpen] = useState(false);
  return (
    <>
      <EmptyState
        testID="occurrence-missing"
        action={counts.joinable > 0 ? { label: tr('calendar.discover', { groups: g.other }), onPress: () => setOpen(true), testID: 'occurrence-missing-discover' } : undefined}
      >
        {tr('calendar.notVisible', { thisAcc: cap(E.this.acc), events: E.other, aGen: g.a.gen, members: M.other })}
      </EmptyState>
      {open ? <JoinGroupsSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  hint: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: CARD_RADIUS, maxWidth: 720 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: RADIUS * 2, borderTopRightRadius: RADIUS * 2, width: '100%', maxWidth: 560, alignSelf: 'center', maxHeight: '90%' },
});
