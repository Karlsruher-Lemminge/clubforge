/** Profil › Geräte (F-NOT-01): Push in diesem Browser ein- und ausschalten, Geräte mit Push verwalten. Braucht eine Verbindung. */
import { fmtDay, fmtTime } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { errorText } from '../../src/online';
import {
  disablePush,
  enablePush,
  listDevices,
  notificationPermission,
  type PushDevice,
  pushSupport,
  removeDevice,
  thisBrowserEndpoint,
} from '../../src/push';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, DetailScreen, Group, ListRow, Section, StatusPill, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const when = (iso: string) => `${fmtDay(iso)} ${fmtTime(iso)}`;

export default function Devices() {
  const t = useTheme();
  const { auth } = useSession();
  const [devices, setDevices] = useState<PushDevice[] | null>(null);
  const [mine, setMine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const support = pushSupport();
  const denied = notificationPermission() === 'denied';

  const load = useCallback(async () => {
    try {
      const [list, endpoint] = await Promise.all([listDevices(auth), thisBrowserEndpoint()]);
      setDevices(list);
      setMine(endpoint);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [auth]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      setError(null);
    } catch (e) {
      setError(e instanceof Error && !('status' in e) ? e.message : errorText(e));
    } finally {
      setBusy(false);
      await load();
    }
  };

  // Dieses Gerät zählt nur, wenn der Server es auch kennt (Browser-Abo allein reicht nicht)
  const thisOne = devices?.find((d) => d.endpoint === mine);
  return (
    <DetailScreen
      testID="devices-page"
      title="Geräte"
      subtitle="Push-Benachrichtigungen kommen auf die Geräte, die du hier einschaltest. Mail und Glocke stellst du unter Benachrichtigungen ein."
      back="/profil"
    >
      <View style={{ maxWidth: 720, gap: 20 }}>
        <Section title="Dieser Browser" testID="push-this-browser">
          {support === 'needs-install' ? (
            <Text testID="push-needs-install" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
              Auf dem iPhone und iPad gibt es Push nur für Apps auf dem Home-Bildschirm. Tippe in Safari auf „Teilen“ und „Zum Home-Bildschirm“, öffne die App von dort und schalte Push dann hier ein.
            </Text>
          ) : support === 'unsupported' ? (
            <Text testID="push-unsupported" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
              Dieser Browser kann keine Push-Benachrichtigungen empfangen.
            </Text>
          ) : (
            <>
              <Text testID="push-status" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
                {thisOne
                  ? 'Push ist in diesem Browser eingeschaltet.'
                  : denied
                    ? 'Benachrichtigungen sind für diese Seite blockiert. Erlaube sie in den Einstellungen des Browsers und schalte Push danach hier ein.'
                    : 'Push ist in diesem Browser aus.'}
              </Text>
              {thisOne ? (
                <Button testID="push-disable" kind="secondary" label="Push in diesem Browser ausschalten" disabled={busy} onPress={() => void act(() => disablePush(auth, devices ?? []))} />
              ) : (
                <Button testID="push-enable" label="Push in diesem Browser aktivieren" disabled={busy || denied} onPress={() => void act(() => enablePush(auth))} />
              )}
            </>
          )}
          {error ? (
            <Text testID="push-error" style={{ fontSize: FS.sm, color: t.danger }}>
              {error}
            </Text>
          ) : null}
        </Section>

        <Section title="Geräte mit Push" testID="push-devices">
          {devices === null ? (
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{error ? '' : 'Lade …'}</Text>
          ) : devices.length === 0 ? (
            <Text testID="push-devices-empty" style={{ fontSize: FS.sm, color: t.muted }}>
              Noch kein Gerät.
            </Text>
          ) : (
            <Group>
              {devices.map((d) => (
                <ListRow
                  key={d.id}
                  testID={`push-device-${d.id}`}
                  title={d.device_name ?? 'Browser'}
                  subtitle={`Eingerichtet ${when(d.created_at)}${d.last_success_at ? ` · zuletzt zugestellt ${when(d.last_success_at)}` : ''}`}
                  trailing={
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      {d.endpoint === mine ? <StatusPill testID="push-device-this" label="Dieses Gerät" color={t.accent} /> : null}
                      <Button
                        testID={`push-device-remove-${d.id}`}
                        kind="ghost"
                        label="Entfernen"
                        disabled={busy}
                        onPress={() =>
                          void act(async () => {
                            if (d.endpoint === mine) await disablePush(auth, devices);
                            else await removeDevice(auth, d.id);
                          })
                        }
                      />
                    </View>
                  }
                />
              ))}
            </Group>
          )}
        </Section>
      </View>
    </DetailScreen>
  );
}
