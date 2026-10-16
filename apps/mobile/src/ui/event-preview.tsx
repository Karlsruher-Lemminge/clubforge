/**
 * Terminvorschau offener Gruppen (Migration 0032): Gruppen können Titel und Zeit ihrer Termine für alle Mitglieder des
 * Vereins zeigen. Das Gerät kennt davon nur Titel, Zeit, Absage und Gruppe (eigene Tabelle `event_preview`), nie Ort,
 * Beschreibung oder Zusagen. Im Kalender stehen Vorschauen gestrichelt und mit „Vorschau“ unter den echten Terminen; der
 * Tipp führt zu einer schmalen Seite mit „Beitreten“ bzw. „Anfragen“. Nach dem Beitritt kommt der echte Termin per Sync,
 * dann verschwindet die Vorschau (Q_EVENT_PREVIEWS).
 */
import { CALENDAR_PREVIEWS_OFF, cap, fmtDayLong, fmtTime, joinRudel, Q_EVENT_PREVIEW, Q_EVENT_PREVIEWS, type RudelVisibility } from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { type EventGroup, eventGroups, useDismissed } from '../data';
import { useMe } from '../session';
import { NotVisibleEvent } from './calendar-groups';
import { FAMILY, FS } from './fonts';
import { Avatar, Button, Group, GroupChips, ListRow, Loading, NavyHeader, Screen, Section, StatusPill, SwitchRow, Text } from './kit';
import { useTheme } from './theme';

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
  const set = (show: boolean) =>
    void (show
      ? db.execute('DELETE FROM dismissed_banner WHERE id = ?', [CALENDAR_PREVIEWS_OFF])
      : db.execute('INSERT OR REPLACE INTO dismissed_banner (id, dismissed_at) VALUES (?, ?)', [CALENDAR_PREVIEWS_OFF, new Date().toISOString()]));
  return [!off, set];
}

export function PreviewToggle({ shown, onChange }: { shown: boolean; onChange: (show: boolean) => void }) {
  const g = useTerms();
  const E = useAllTerms().event;
  return (
    <View testID="calendar-previews" style={{ maxWidth: 720 }}>
      <SwitchRow
        testID="calendar-previews-toggle"
        label={`${E.other} anderer ${g.other} zeigen`}
        help="Als Vorschau, nur Titel und Zeit."
        value={shown}
        onChange={onChange}
      />
    </View>
  );
}

/** Vorschau in der Terminliste: gestrichelt und gedämpft, mit „Vorschau“ und den Gruppen. */
export function PreviewCard({ p }: { p: PreviewRow }) {
  const t = useTheme();
  const cancelled = !!p.cancelled_at;
  const time = p.all_day ? 'ganztägig' : `${fmtTime(p.start_at)}–${fmtTime(p.end_at)}`;
  return (
    <Pressable
      testID={`preview-${p.id}`}
      accessibilityRole="button"
      accessibilityLabel={`Vorschau: ${p.title}, ${time}${cancelled ? ', abgesagt' : ''}`}
      onPress={() => router.push(`/vorschau/${p.id}`)}
      style={({ pressed }) => [styles.card, { borderColor: t.border, backgroundColor: t.bg }, pressed && { opacity: 0.8 }]}
    >
      <View style={styles.time}>
        <Text style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: t.muted }}>{p.all_day ? '–' : fmtTime(p.start_at)}</Text>
        {p.all_day ? null : <Text style={{ fontSize: FS.xs, color: t.muted }}>{fmtTime(p.end_at)}</Text>}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.muted, textDecorationLine: cancelled ? 'line-through' : 'none' }}>{p.title}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
          <StatusPill testID="preview-badge" label={cancelled ? 'Vorschau, abgesagt' : 'Vorschau'} color={t.surface2} />
          <GroupChips testID={`preview-groups-${p.id}`} groups={eventGroups(p)} />
        </View>
      </View>
    </Pressable>
  );
}

const back = () => (router.canGoBack() ? router.back() : router.replace('/'));

/** Schmale Seite einer Vorschau: Titel, Zeit, Gruppe, der Hinweis auf Ort und Details, Beitreten bzw. Anfragen. */
export function PreviewScreen({ id }: { id: string }) {
  const t = useTheme();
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
        <NavyHeader onBack={back} />
        {isLoading ? <Loading /> : <NotVisibleEvent />}
      </View>
    );

  const groups = eventGroups(p) as PreviewGroup[];
  const join = (r: PreviewGroup) => void joinRudel(db, me, r.id, r.visibility).then(() => setJoined((j) => [...j, r.id]));
  return (
    <View testID="preview-screen" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader onBack={back}>
        <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 33, color: t.onNavy }}>
          {p.title}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 10 }}>
          <Text style={{ fontSize: FS.md, color: t.mutedOnNavy }}>{fmtDayLong(p.start_at)}</Text>
          <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.onNavy }}>
            {p.all_day ? 'ganztägig' : `${fmtTime(p.start_at)}–${fmtTime(p.end_at)}`}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
          <StatusPill label="Vorschau" color={t.surface2} />
          {p.cancelled_at ? <StatusPill testID="preview-cancelled" label="Abgesagt" color={t.declined} /> : null}
          <GroupChips testID="preview-groups" groups={groups} onNavy />
        </View>
      </NavyHeader>
      <Screen>
        <Text testID="preview-note" style={{ fontSize: FS.md, lineHeight: 22, color: t.text, maxWidth: 720 }}>
          {`Nur ${M.other} sehen Ort und Details. Nach dem Beitritt steht ${E.the.nom} mit allem in deinem Kalender.`}
        </Text>
        <Section title={groups.length > 1 ? g.other : g.one}>
          <Group>
            {groups.map((r) => {
              const member = !!r.member || (joined.includes(r.id) && r.visibility === 'open');
              const pending = !!r.requested || (joined.includes(r.id) && r.visibility === 'request');
              return (
                <ListRow
                  key={r.id}
                  testID={`preview-rudel-${r.id}`}
                  chevron={false}
                  leading={<Avatar name={r.name} color={r.color} size={36} />}
                  title={r.name}
                  subtitle={r.visibility === 'open' ? 'Offen: Beitreten ohne Rückfrage' : 'Auf Anfrage: die Admins entscheiden'}
                  trailing={
                    member ? (
                      <StatusPill testID={`preview-joined-${r.id}`} label="beigetreten" color={t.going} />
                    ) : pending ? (
                      <StatusPill testID={`preview-requested-${r.id}`} label="angefragt" color={t.maybe} />
                    ) : (
                      <Button testID={`preview-join-${r.id}`} label={r.visibility === 'open' ? 'Beitreten' : 'Anfragen'} onPress={() => join(r)} />
                    )
                  }
                />
              );
            })}
          </Group>
        </Section>
        {joined.length ? (
          <Text testID="preview-sync" style={{ fontSize: FS.sm, color: t.muted }}>
            {status.connected
              ? `${cap(E.the.nom)} erscheint mit allen Details, sobald dein Gerät synchronisiert hat.`
              : `Du bist offline: Der Beitritt wird gesendet, sobald du wieder online bist.`}
          </Text>
        ) : null}
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1.5, borderStyle: 'dashed', borderRadius: 14, padding: 12 },
  time: { width: 48 },
});
