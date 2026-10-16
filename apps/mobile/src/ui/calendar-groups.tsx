/**
 * Kalender und Gruppen: Der Kalender zeigt Vereinstermine und die Termine der eigenen Gruppen. Ein Hinweis sagt das und
 * führt zu einer Liste der offenen und „auf Anfrage“-Gruppen, denen man direkt hier beitritt, ohne den Tab zu wechseln.
 * Private Gruppen stehen nicht darin (sie sind nicht synchronisiert). Die Rechte bleiben, wie sie sind: Termine einer
 * Gruppe kommen erst nach dem Beitritt per Sync.
 */
import { CALENDAR_GROUPS_HINT, calendarGroupsHint, cap, joinRudel, Q_JOINABLE_RUDEL, type RudelVisibility } from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useDiscoverRudel, useDismissed, useMyRudel } from '../data';
import { useMe } from '../session';
import { FAMILY, FS } from './fonts';
import { Info, Users, X } from './icons';
import { Avatar, Button, EmptyState, Group, IconButton, ListRow, StatusPill, Text } from './kit';
import { VISIBILITY } from './rudel-meta';
import { useTheme } from './theme';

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

/**
 * Hinweis über der Terminliste. `upcoming`: Zahl der kommenden Termine (null in der Wochenansicht); bei keinem eigenen
 * Rudel bzw. wenigen Terminen bleibt die Erklärung stehen, sonst lässt sie sich wegklicken (je Gerät). `previews`: Zahl
 * der sichtbaren Vorschauen anderer Gruppen (Migration 0032); dann sagt der Text, was sie sind.
 */
export function CalendarGroupsHint({ upcoming, previews = 0 }: { upcoming: number | null; previews?: number }) {
  const t = useTheme();
  const g = useTerms();
  const E = useAllTerms().event;
  const db = usePowerSync();
  const dismissed = useDismissed().has(CALENDAR_GROUPS_HINT);
  const counts = useGroupCounts();
  const [open, setOpen] = useState(false);
  const kind = counts.loading ? 'none' : calendarGroupsHint({ ...counts, upcoming, dismissed });
  if (kind === 'none') return null;
  const dismiss = () =>
    void db.execute('INSERT OR REPLACE INTO dismissed_banner (id, dismissed_at) VALUES (?, ?)', [CALENDAR_GROUPS_HINT, new Date().toISOString()]);
  const preview = `Gestrichelt stehen Vorschauen anderer ${g.other}: nur Titel und Zeit, Ort und Details nach dem Beitritt.`;
  const text =
    counts.myGroups === 0
      ? `Du bist noch in ${g.none.dat}. Du siehst ${E.other} des Vereins` +
        (previews ? `. ${preview}` : `; ${E.other} ${g.a.gen} erscheinen, sobald du beitrittst.`)
      : `Du siehst ${E.other} des Vereins und deiner ${g.other} (${counts.myGroups}).` +
        (previews ? ` ${preview}` : kind === 'explain' ? ` ${E.other} weiterer ${g.other} erscheinen, sobald du beitrittst.` : '');
  return (
    <>
      <View
        testID="calendar-groups-hint"
        accessibilityRole="summary"
        style={[styles.hint, { backgroundColor: t.surface2, borderColor: kind === 'explain' ? t.primary : t.border }]}
      >
        <Info size={18} color={t.primary} strokeWidth={1.8} />
        <View style={{ flex: 1, gap: 6 }}>
          <Text testID="calendar-groups-text" style={{ color: t.text, fontSize: FS.sm, lineHeight: 20 }}>
            {text}
          </Text>
          <View style={{ flexDirection: 'row' }}>
            <Button
              testID="calendar-groups-discover"
              kind={kind === 'explain' ? 'primary' : 'secondary'}
              label={counts.myGroups === 0 ? `${g.other} entdecken` : `Weitere ${g.other} entdecken`}
              onPress={() => setOpen(true)}
            />
          </View>
        </View>
        {kind === 'hint' ? <IconButton testID="calendar-groups-dismiss" icon={X} size={18} label="Hinweis ausblenden" onPress={dismiss} /> : null}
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
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel="Schließen" accessibilityRole="button" />
      <View testID="groups-sheet" style={[styles.sheet, { backgroundColor: t.surface, paddingBottom: Math.max(insets.bottom, 16) }]}>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Users size={22} color={t.primary} strokeWidth={1.8} />
            <Text accessibilityRole="header" style={{ flex: 1, fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}>
              {`${g.other} entdecken`}
            </Text>
            <IconButton testID="groups-sheet-close" icon={X} label="Schließen" onPress={onClose} />
          </View>
          <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
            {`${E.other} ${g.a.gen} sehen nur ihre ${M.other}. Mit „Beitreten“ bist du sofort dabei, mit „Anfragen“ entscheiden die Admins.`}
          </Text>
          {rows.length === 0 ? (
            <Text testID="groups-sheet-empty" style={{ fontSize: FS.sm, color: t.muted }}>
              {`Gerade gibt es keine weiteren offenen ${g.other}.`}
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
                    subtitle={[r.description, `${r.member_count} ${M.other}, ${VISIBILITY[r.visibility].label}`].filter(Boolean).join(' · ')}
                    trailing={
                      member ? (
                        <StatusPill testID={`sheet-joined-${r.id}`} label="beigetreten" color={t.going} />
                      ) : pending ? (
                        <StatusPill testID={`sheet-requested-${r.id}`} label="angefragt" color={t.maybe} />
                      ) : (
                        <Button testID={`sheet-join-${r.id}`} kind="secondary" label={r.visibility === 'open' ? 'Beitreten' : 'Anfragen'} onPress={() => join(r)} />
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
                ? `Die ${E.other} erscheinen im Kalender, sobald dein Gerät synchronisiert hat.`
                : `Du bist offline: Der Beitritt wird gesendet, sobald du wieder online bist; danach erscheinen die ${E.other}.`}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
            <Button
              testID="groups-sheet-all"
              kind="ghost"
              label={`Alle ${g.other} ansehen`}
              onPress={() => {
                onClose();
                router.push('/rudel');
              }}
            />
            <Button testID="groups-sheet-done" label="Fertig" onPress={onClose} />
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
  const g = useTerms();
  const { event: E, member: M } = useAllTerms();
  const counts = useGroupCounts();
  const [open, setOpen] = useState(false);
  return (
    <>
      <EmptyState
        testID="occurrence-missing"
        action={counts.joinable > 0 ? { label: `${g.other} entdecken`, onPress: () => setOpen(true), testID: 'occurrence-missing-discover' } : undefined}
      >
        {`${cap(E.this.acc)} gibt es (für dich) nicht. ${E.other} ${g.a.gen} sehen nur ihre ${M.other}; nach dem Beitritt erscheinen sie hier.`}
      </EmptyState>
      {open ? <JoinGroupsSheet onClose={() => setOpen(false)} /> : null}
    </>
  );
}

const styles = StyleSheet.create({
  hint: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: 14, borderWidth: 1, maxWidth: 720 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, width: '100%', maxWidth: 560, alignSelf: 'center', maxHeight: '90%' },
});
