/** Glocke: Benachrichtigungen in der App (Mockup Bildschirm 9, F-NOT-01). */
import { fmtDay, fmtTime, markAllNotificationsRead, markNotificationRead } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';

import { useNotifications, useUnreadNotifications } from '../src/data';
import { useMe } from '../src/session';
import { Body, Button, Card, Empty, Muted, Pill, Row, Screen, Title } from '../src/ui/kit';
import { useTheme } from '../src/ui/theme';

export default function Bell() {
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { data, isLoading } = useNotifications();
  const unread = useUnreadNotifications();
  return (
    <Screen testID="bell">
      <Row style={{ justifyContent: 'space-between' }}>
        <Title>Benachrichtigungen</Title>
        <Button
          testID="notifications-read-all"
          kind="secondary"
          label="Alle als gelesen markieren"
          disabled={unread === 0}
          onPress={() => void markAllNotificationsRead(db, me)}
        />
      </Row>
      <Row>
        <Button testID="notification-settings" kind="secondary" label="Einstellungen" onPress={() => router.push('/profil/benachrichtigungen')} />
      </Row>
      {!isLoading && data.length === 0 ? <Empty>Nichts Neues.</Empty> : null}
      {data.map((n) => (
        <Card
          key={n.id}
          testID="notification"
          onPress={() => {
            void markNotificationRead(db, n.id);
            if (n.target_url) router.push(n.target_url as never);
          }}
          style={n.read_at ? undefined : { borderLeftWidth: 4, borderLeftColor: t.accent }}
        >
          {n.read_at ? null : <Pill testID="notification-unread" label="neu" color={t.accent} />}
          <Body style={{ fontWeight: n.read_at ? '500' : '700' }}>{n.title}</Body>
          {n.body ? <Body>{n.body}</Body> : null}
          <Muted style={{ fontSize: 12 }}>
            {fmtDay(n.created_at)} {fmtTime(n.created_at)}
          </Muted>
        </Card>
      ))}
    </Screen>
  );
}
