/** Glocke: Benachrichtigungen in der App (Mockup Bildschirm 9). */
import { fmtDay, fmtTime } from '@clubforge/core';
import { router } from 'expo-router';

import { useNotifications } from '../src/data';
import { Body, Card, Empty, Muted, Screen, Title } from '../src/ui/kit';
import { useTheme } from '../src/ui/theme';

export default function Bell() {
  const t = useTheme();
  const { data, isLoading } = useNotifications();
  return (
    <Screen testID="bell">
      <Title>Benachrichtigungen</Title>
      {!isLoading && data.length === 0 ? <Empty>Nichts Neues.</Empty> : null}
      {data.map((n) => (
        <Card
          key={n.id}
          testID="notification"
          onPress={n.target_url ? () => router.push(n.target_url as never) : undefined}
          style={n.read_at ? undefined : { borderLeftWidth: 4, borderLeftColor: t.accent }}
        >
          <Body style={{ fontWeight: '700' }}>{n.title}</Body>
          {n.body ? <Body>{n.body}</Body> : null}
          <Muted style={{ fontSize: 12 }}>
            {fmtDay(n.created_at)} {fmtTime(n.created_at)}
          </Muted>
        </Card>
      ))}
    </Screen>
  );
}
