/** Profil › Geräte (F-NOT-01): Push in diesem Browser ein- und ausschalten, Geräte mit Push verwalten. Braucht eine Verbindung. */
import { dateLocale, fmtDay, fmtTime } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useErrorText, useI18n } from '../../src/i18n';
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

type Tr = ReturnType<typeof useI18n>['t'];

/** Sätze, die `push` als `Error` wirft; der Katalog hält das Deutsche wortgleich. */
const PUSH_ERROR: Record<string, string> = {
  'Dieser Browser kann keine Push-Benachrichtigungen empfangen.': 'profile.devices.unsupported',
  'Benachrichtigungen sind für diese Seite nicht erlaubt. Das lässt sich in den Browser-Einstellungen ändern.': 'profile.devices.notAllowed',
  'Der Service Worker konnte nicht gestartet werden.': 'profile.devices.worker',
  'Push ist in der App noch nicht verfügbar.': 'profile.devices.nativeUnavailable',
};

function deviceWhen(iso: string, locale: 'de' | 'en'): string {
  const dl = dateLocale(locale);
  return `${fmtDay(iso, dl)} ${fmtTime(iso, dl)}`;
}

function shownFailure(tr: Tr, showError: (e: unknown) => string, e: unknown): string {
  if (e instanceof Error && !('status' in e)) {
    const key = PUSH_ERROR[e.message];
    return key ? tr(key) : e.message;
  }
  return showError(e);
}

function browserStatus(tr: Tr, on: boolean, denied: boolean): string {
  if (on) return tr('profile.devices.on');
  if (denied) return tr('profile.devices.denied');
  return tr('profile.devices.off');
}

export default function Devices() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { auth } = useSession();
  const [devices, setDevices] = useState<PushDevice[] | null>(null);
  const [mine, setMine] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // Nur der Schalter zeigt die Klartext-Sätze von `push`; die Liste bleibt bei `errorText`
  const [fromPush, setFromPush] = useState(false);
  const support = pushSupport();
  const denied = notificationPermission() === 'denied';

  const load = useCallback(async () => {
    try {
      const [list, endpoint] = await Promise.all([listDevices(auth), thisBrowserEndpoint()]);
      setDevices(list);
      setMine(endpoint);
      setError(null);
      setFromPush(false);
    } catch (e) {
      setError(e);
      setFromPush(false);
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
      setFromPush(false);
    } catch (e) {
      setError(e);
      setFromPush(true);
    } finally {
      setBusy(false);
      await load();
    }
  };

  // Dieses Gerät zählt nur, wenn der Server es auch kennt (Browser-Abo allein reicht nicht)
  const thisOne = devices?.find((d) => d.endpoint === mine);
  const message = error == null ? null : fromPush ? shownFailure(tr, showError, error) : showError(error);
  return (
    <DetailScreen
      testID="devices-page"
      title={tr('profile.devices.title')}
      subtitle={tr('profile.devices.subtitle')}
      back="/profil"
    >
      <View style={{ maxWidth: 720, gap: 20 }}>
        <Section title={tr('profile.devices.thisBrowser')} testID="push-this-browser">
          {support === 'needs-install' ? (
            <Text testID="push-needs-install" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
              {tr('profile.devices.needsInstall')}
            </Text>
          ) : support === 'unsupported' ? (
            <Text testID="push-unsupported" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
              {tr('profile.devices.unsupported')}
            </Text>
          ) : (
            <>
              <Text testID="push-status" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
                {browserStatus(tr, !!thisOne, denied)}
              </Text>
              {thisOne ? (
                <Button testID="push-disable" kind="secondary" label={tr('profile.devices.disable')} disabled={busy} onPress={() => void act(() => disablePush(auth, devices ?? []))} />
              ) : (
                <Button testID="push-enable" label={tr('profile.devices.enable')} disabled={busy || denied} onPress={() => void act(() => enablePush(auth))} />
              )}
            </>
          )}
          {message ? (
            <Text testID="push-error" style={{ fontSize: FS.sm, color: t.danger }}>
              {message}
            </Text>
          ) : null}
        </Section>

        <Section title={tr('profile.devices.list')} testID="push-devices">
          {devices === null ? (
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{message ? '' : tr('profile.devices.loading')}</Text>
          ) : devices.length === 0 ? (
            <Text testID="push-devices-empty" style={{ fontSize: FS.sm, color: t.muted }}>
              {tr('profile.devices.empty')}
            </Text>
          ) : (
            <Group>
              {devices.map((d) => {
                const when = deviceWhen(d.created_at, locale);
                const delivered = d.last_success_at ? tr('profile.devices.delivered', { when: deviceWhen(d.last_success_at, locale) }) : '';
                return (
                  <ListRow
                    key={d.id}
                    testID={`push-device-${d.id}`}
                    title={d.device_name ?? tr('profile.devices.browser')}
                    subtitle={tr('profile.devices.setup', { when, delivered })}
                    trailing={
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        {d.endpoint === mine ? <StatusPill testID="push-device-this" label={tr('profile.devices.thisDevice')} color={t.accent} /> : null}
                        <Button
                          testID={`push-device-remove-${d.id}`}
                          kind="ghost"
                          label={tr('profile.remove')}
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
                );
              })}
            </Group>
          )}
        </Section>
      </View>
    </DetailScreen>
  );
}
