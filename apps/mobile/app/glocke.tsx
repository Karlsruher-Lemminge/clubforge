/** Glocke: Benachrichtigungen in der App (Mockup Bildschirm 9, F-NOT-01). */
import { fmtDay, fmtTime, markAllNotificationsRead, markNotificationRead } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { View } from 'react-native';

import { useAllTerms } from '../src/club-config';
import { useNotifications, useUnreadNotifications } from '../src/data';
import { useMe } from '../src/session';
import { FS } from '../src/ui/fonts';
import { Button, EmptyState, Group, ListRow, Screen, ScreenHeader, StatusPill, Text } from '../src/ui/kit';
import { useTheme } from '../src/ui/theme';

export default function Bell() {
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { data, isLoading } = useNotifications();
  const unread = useUnreadNotifications();
  const E = useAllTerms().event;
  return (
    <Screen testID="bell">
      <ScreenHeader
        title="Benachrichtigungen"
        actions={
          <>
            <Button testID="notification-settings" kind="secondary" label="Einstellungen" onPress={() => router.push('/profil/benachrichtigungen')} />
            <Button testID="notifications-read-all" kind="secondary" label="Alle als gelesen markieren" disabled={unread === 0} onPress={() => void markAllNotificationsRead(db, me)} />
          </>
        }
      />
      {!isLoading && data.length === 0 ? <EmptyState>{`Nichts Neues. Neue ${E.other}, Erwähnungen und Antworten erscheinen hier.`}</EmptyState> : null}
      {data.length ? (
        <View style={{ maxWidth: 720 }}>
          <Group>
            {data.map((n) => (
              <ListRow
                key={n.id}
                testID="notification"
                chevron={false}
                onPress={() => {
                  void markNotificationRead(db, n.id);
                  if (n.target_url) router.push(n.target_url as never);
                }}
                stripe={n.read_at ? undefined : t.accent}
                title={n.title}
                titleStyle={{ fontWeight: n.read_at ? '700' : '900' }}
                trailing={n.read_at ? undefined : <StatusPill testID="notification-unread" label="neu" color={t.primary} />}
                subtitle={
                  <View style={{ gap: 2 }}>
                    {n.body ? <Text style={{ fontSize: FS.sm, color: t.text }}>{n.body}</Text> : null}
                    <Text style={{ fontSize: FS.xs, color: t.muted }}>
                      {fmtDay(n.created_at)} {fmtTime(n.created_at)}
                    </Text>
                  </View>
                }
              />
            ))}
          </Group>
        </View>
      ) : null}
    </Screen>
  );
}
