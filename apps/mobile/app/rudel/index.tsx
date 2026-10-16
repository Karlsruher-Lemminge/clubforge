/** Rudel-Übersicht (F-RUD-01): „Meine Rudel“ und „Entdecken“, nach Abteilungen gruppiert (Mockup Bildschirm 5). */
import { fmtDay, fmtTime, forAll, joinRudel } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useMemo } from 'react';
import { View } from 'react-native';

import { type RudelRow, useDiscoverRudel, useIsClubAdmin, useMyRudel } from '../../src/data';
import { useMe } from '../../src/session';
import { Avatar, Button, EmptyState, Group, ListRow, PrimaryAction, Screen, ScreenHeader, Section, StatusPill } from '../../src/ui/kit';
import { VISIBILITY } from '../../src/ui/rudel-meta';
import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useTheme } from '../../src/ui/theme';

/** Schlüssel für Gruppen ohne Abteilung; angezeigt als „Für alle Abteilungen“ */
const NONE = '';

function group(rows: RudelRow[]): [string, RudelRow[]][] {
  const map = new Map<string, RudelRow[]>();
  for (const r of rows) map.set(r.department_name ?? NONE, [...(map.get(r.department_name ?? NONE) ?? []), r]);
  // Abteilungen in Reihenfolge ihrer Sortierung, die ohne Abteilung zuletzt
  return [...map.entries()].sort(([a, x], [b, y]) =>
    a === NONE ? 1 : b === NONE ? -1 : (x[0].department_sort ?? 0) - (y[0].department_sort ?? 0),
  );
}

function Groups({ rows, render }: { rows: RudelRow[]; render: (r: RudelRow) => ReactNode }) {
  const groups = useMemo(() => group(rows), [rows]);
  const none = forAll(useAllTerms().department);
  return (
    <>
      {groups.map(([name, items]) => (
        <Section key={name || 'none'} title={name || none}>
          <Group>{items.map(render)}</Group>
        </Section>
      ))}
    </>
  );
}

export default function RudelList() {
  const t = useTheme();
  const g = useTerms();
  const M = useAllTerms().member;
  const me = useMe();
  const db = usePowerSync();
  const mine = useMyRudel();
  const discover = useDiscoverRudel();
  const isAdmin = useIsClubAdmin();
  const visible = mine.data.filter((r) => !r.hidden && !r.archived_at);
  const hidden = mine.data.filter((r) => r.hidden && !r.archived_at);
  const archived = mine.data.filter((r) => r.archived_at);

  const mineRow = (r: RudelRow) => (
    <ListRow
      key={r.id}
      testID={`rudel-${r.id}`}
      onPress={() => router.push(`/rudel/${r.id}`)}
      leading={<Avatar name={r.name} color={r.color} size={40} />}
      title={r.name}
      subtitle={`${r.member_count} ${r.member_count === 1 ? M.one : M.other}${r.last_message_at ? `, zuletzt ${fmtDay(r.last_message_at)} ${fmtTime(r.last_message_at)}` : ''}`}
      trailing={r.my_role === 'admin' ? <StatusPill label="Admin" color={t.primary} /> : undefined}
    />
  );

  return (
    <Screen testID="rudel-list">
      <ScreenHeader title={g.other} actions={isAdmin ? <PrimaryAction testID="rudel-create" label={`${g.one} anlegen`} onPress={() => router.push('/rudel/neu')} /> : undefined} />
      {!mine.isLoading && visible.length === 0 ? <EmptyState>Du bist noch in {g.none.dat}. Unten findest du offene {g.other} zum Beitreten.</EmptyState> : null}
      <Groups rows={visible} render={mineRow} />
      {hidden.length ? (
        <Section testID="rudel-hidden" title="Ausgeblendet">
          <Group>{hidden.map(mineRow)}</Group>
        </Section>
      ) : null}

      <View testID="discover-list" style={{ gap: 16 }}>
        <Section title="Entdecken">
          {!discover.isLoading && discover.data.length === 0 ? <EmptyState>Keine weiteren {g.other} zum Beitreten.</EmptyState> : null}
        </Section>
        <Groups
          rows={discover.data}
          render={(r) => (
            <ListRow
              key={r.id}
              testID={`discover-${r.id}`}
              onPress={() => router.push(`/rudel/${r.id}`)}
              chevron={false}
              leading={<Avatar name={r.name} color={r.color} size={40} />}
              title={r.name}
              subtitle={`${r.member_count} ${r.member_count === 1 ? M.one : M.other}, ${VISIBILITY[r.visibility].label}`}
              trailing={
                r.request_status === 'pending' ? (
                  <StatusPill testID={`requested-${r.id}`} label="Angefragt" color={t.waitlist} />
                ) : (
                  <Button testID={`join-${r.id}`} kind="secondary" label={r.visibility === 'open' ? 'Beitreten' : 'Anfragen'} onPress={() => void joinRudel(db, me, r.id, r.visibility)} />
                )
              }
            />
          )}
        />
      </View>

      {archived.length ? (
        <Section testID="rudel-archived" title="Archiviert">
          <Group>{archived.map(mineRow)}</Group>
        </Section>
      ) : null}
    </Screen>
  );
}
