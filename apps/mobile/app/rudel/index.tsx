/** Eigene Rudel mit Kanal (Mockup Bildschirm 5). */
import { fmtDay, fmtTime } from '@clubforge/core';
import { router } from 'expo-router';
import { View } from 'react-native';

import { useMyRudel } from '../../src/data';
import { Avatar, Body, Card, Empty, Muted, Row, Screen, Title } from '../../src/ui/kit';

export default function RudelList() {
  const { data, isLoading } = useMyRudel();
  return (
    <Screen testID="rudel-list">
      <Title>Deine Rudel</Title>
      {!isLoading && data.length === 0 ? <Empty>Du bist noch in keinem Rudel.</Empty> : null}
      {data.map((r) => (
        <Card key={r.id} testID={`rudel-${r.id}`} onPress={() => router.push(`/rudel/${r.id}`)}>
          <Row>
            <Avatar name={r.name} color={r.color} size={40} />
            <View style={{ flex: 1 }}>
              <Body style={{ fontWeight: '700' }}>{r.name}</Body>
              <Muted>
                {r.members} Mitglieder
                {r.last_message_at ? ` · zuletzt ${fmtDay(r.last_message_at)} ${fmtTime(r.last_message_at)}` : ''}
              </Muted>
            </View>
          </Row>
        </Card>
      ))}
    </Screen>
  );
}
