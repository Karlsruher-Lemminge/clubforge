/** Rudel-Übersicht (F-RUD-01): „Meine Rudel“ und „Entdecken“, nach Abteilungen gruppiert (Mockup Bildschirm 5). */
import { fmtDay, fmtTime, joinRudel } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useMemo } from 'react';
import { View } from 'react-native';

import { type RudelRow, useDiscoverRudel, useIsClubAdmin, useMyRudel } from '../../src/data';
import { useMe } from '../../src/session';
import { Avatar, Body, Button, Card, Empty, Muted, Pill, Row, Screen, Title } from '../../src/ui/kit';
import { VISIBILITY } from '../../src/ui/rudel-meta';

const NONE = 'Abteilungsübergreifend';

function group(rows: RudelRow[]): [string, RudelRow[]][] {
  const map = new Map<string, RudelRow[]>();
  for (const r of rows) map.set(r.department_name ?? NONE, [...(map.get(r.department_name ?? NONE) ?? []), r]);
  // Abteilungen in Reihenfolge ihrer Sortierung, abteilungsübergreifend zuletzt
  return [...map.entries()].sort(([a, x], [b, y]) =>
    a === NONE ? 1 : b === NONE ? -1 : (x[0].department_sort ?? 0) - (y[0].department_sort ?? 0),
  );
}

function Groups({ rows, render }: { rows: RudelRow[]; render: (r: RudelRow) => ReactNode }) {
  const groups = useMemo(() => group(rows), [rows]);
  return (
    <>
      {groups.map(([name, items]) => (
        <View key={name} style={{ gap: 8 }}>
          <Muted style={{ fontWeight: '700', textTransform: 'uppercase', fontSize: 12 }}>{name}</Muted>
          {items.map(render)}
        </View>
      ))}
    </>
  );
}

export default function RudelList() {
  const me = useMe();
  const db = usePowerSync();
  const mine = useMyRudel();
  const discover = useDiscoverRudel();
  const isAdmin = useIsClubAdmin();
  const visible = mine.data.filter((r) => !r.hidden && !r.archived_at);
  const hidden = mine.data.filter((r) => r.hidden && !r.archived_at);
  const archived = mine.data.filter((r) => r.archived_at);

  const mineCard = (r: RudelRow) => (
    <Card key={r.id} testID={`rudel-${r.id}`} onPress={() => router.push(`/rudel/${r.id}`)}>
      <Row>
        <Avatar name={r.name} color={r.color} size={40} />
        <View style={{ flex: 1 }}>
          <Body style={{ fontWeight: '700' }}>{r.name}</Body>
          <Muted>
            {r.member_count} Mitglieder
            {r.last_message_at ? ` · zuletzt ${fmtDay(r.last_message_at)} ${fmtTime(r.last_message_at)}` : ''}
          </Muted>
        </View>
        {r.my_role === 'admin' ? <Pill label="Admin" color="#095291" /> : null}
      </Row>
    </Card>
  );

  return (
    <Screen testID="rudel-list">
      <Row style={{ justifyContent: 'space-between' }}>
        <Title>Deine Rudel</Title>
        {isAdmin ? <Button testID="rudel-create" label="Rudel anlegen" onPress={() => router.push('/rudel/neu')} /> : null}
      </Row>
      {!mine.isLoading && visible.length === 0 ? <Empty>Du bist noch in keinem Rudel.</Empty> : null}
      <Groups rows={visible} render={mineCard} />
      {hidden.length ? (
        <View testID="rudel-hidden" style={{ gap: 8 }}>
          <Muted style={{ fontWeight: '700', textTransform: 'uppercase', fontSize: 12 }}>Ausgeblendet</Muted>
          {hidden.map(mineCard)}
        </View>
      ) : null}

      <Title style={{ marginTop: 16 }}>Entdecken</Title>
      <View testID="discover-list" style={{ gap: 12 }}>
        {!discover.isLoading && discover.data.length === 0 ? <Empty>Keine weiteren Rudel zum Beitreten.</Empty> : null}
        <Groups
          rows={discover.data}
          render={(r) => (
            <Card key={r.id} testID={`discover-${r.id}`} onPress={() => router.push(`/rudel/${r.id}`)}>
              <Row>
                <Avatar name={r.name} color={r.color} size={40} />
                <View style={{ flex: 1 }}>
                  <Body style={{ fontWeight: '700' }}>{r.name}</Body>
                  <Muted>
                    {r.member_count} Mitglieder · {VISIBILITY[r.visibility].label}
                  </Muted>
                </View>
                {r.request_status === 'pending' ? (
                  <Pill testID={`requested-${r.id}`} label="Angefragt" color="#7c3aed" />
                ) : (
                  <Button
                    testID={`join-${r.id}`}
                    label={r.visibility === 'open' ? 'Beitreten' : 'Anfragen'}
                    onPress={() => void joinRudel(db, me, r.id, r.visibility)}
                  />
                )}
              </Row>
            </Card>
          )}
        />
      </View>

      {archived.length ? (
        <View testID="rudel-archived" style={{ gap: 8 }}>
          <Muted style={{ fontWeight: '700', textTransform: 'uppercase', fontSize: 12 }}>Archiviert</Muted>
          {archived.map(mineCard)}
        </View>
      ) : null}
    </Screen>
  );
}
