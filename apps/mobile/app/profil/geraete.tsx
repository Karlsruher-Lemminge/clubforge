/**
 * Profil › Geräte (F-NOT-01): Push in diesem Browser bzw. dieser App ein- und ausschalten, Geräte mit Push verwalten. Braucht eine
 * Verbindung. Im Browser am Computer dazu der Hinweis, die Web-App zu installieren (Issue #8, pwa.web.ts).
 */
import { dateLocale, fmtDay, fmtTime, MsgError } from '@clubforge/core';
import * as L from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { DESKTOP, SAME_ORIGIN } from '../../src/config';
import { DesktopSettings } from '../../src/desktop-shell';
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
import { useInstallOffer } from '../../src/pwa';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { type IconType, Smartphone } from '../../src/ui/icons';
import { Button, DetailScreen, Text } from '../../src/ui/kit';
import { IconTile, Panel } from '../../src/ui/profile-kit';
import { useTheme } from '../../src/ui/theme';

const Monitor = L.Monitor as unknown as IconType;

type Tr = ReturnType<typeof useI18n>['t'];

function deviceWhen(iso: string, locale: 'de' | 'en'): string {
  const dl = dateLocale(locale);
  return `${fmtDay(iso, dl)} ${fmtTime(iso, dl)}`;
}

/** Der Schalter zeigt auch rohe Fehler des Browsers (z. B. beim Abo); Hinweise von `push` und API-Fehler übersetzt `errorText`. */
function shownFailure(showError: (e: unknown) => string, e: unknown): string {
  return e instanceof Error && !(e instanceof MsgError) && !('status' in e) ? e.message : showError(e);
}

function pushStatus(tr: Tr, on: boolean, denied: boolean): string {
  if (on) return SAME_ORIGIN ? tr('profile.devices.on') : tr('profile.devices.app.on');
  if (denied) return SAME_ORIGIN ? tr('profile.devices.denied') : tr('profile.devices.app.denied');
  return SAME_ORIGIN ? tr('profile.devices.off') : tr('profile.devices.app.off');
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
  // Nur der Schalter zeigt rohe Fehler des Browsers; die Liste bleibt bei `errorText`
  const [fromPush, setFromPush] = useState(false);
  const support = pushSupport();
  const denied = notificationPermission() === 'denied';

  // `keepError`: Nach einer gescheiterten Aktion bleibt deren Meldung stehen, das Neuladen der Liste räumt sie nicht weg
  const load = useCallback(async (keepError = false) => {
    try {
      const [list, endpoint] = await Promise.all([listDevices(auth), thisBrowserEndpoint()]);
      setDevices(list);
      setMine(endpoint);
      if (keepError) return;
      setError(null);
      setFromPush(false);
    } catch (e) {
      if (keepError) return;
      setError(e);
      setFromPush(false);
    }
  }, [auth]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    let failed = false;
    try {
      await fn();
      setError(null);
      setFromPush(false);
    } catch (e) {
      failed = true;
      setError(e);
      setFromPush(true);
    } finally {
      setBusy(false);
      await load(failed);
    }
  };

  // Dieses Gerät zählt nur, wenn der Server es auch kennt (Browser-Abo allein reicht nicht)
  const thisOne = devices?.find((d) => d.endpoint === mine);
  const message = error == null ? null : fromPush ? shownFailure(showError, error) : showError(error);
  // Eine App ohne Push zeigt nur die Liste der anderen Geräte, keinen Schalter, der nichts kann
  const panel = SAME_ORIGIN || support !== 'unsupported';
  const pushable = support !== 'needs-install' && support !== 'unsupported';
  const { offer, install } = useInstallOffer();
  return (
    <DetailScreen testID="devices-page" title={tr('profile.devices.title')} back="/profil">
      <View style={{ maxWidth: 720, width: '100%', gap: 18 }}>
        <Text style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 21 }}>{panel ? tr('profile.devices.subtitle') : tr('profile.devices.app.listSubtitle')}</Text>

        {panel ? (
          <Panel testID="push-this-browser">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <IconTile icon={DESKTOP ? Monitor : Smartphone} size={48} filled={!!thisOne} />
              <Text accessibilityRole="header" style={{ flex: 1, fontSize: FS.lg, fontWeight: '700', color: t.text }}>
                {DESKTOP ? tr('profile.devices.thisApp') : SAME_ORIGIN ? tr('profile.devices.thisBrowser') : tr('profile.devices.thisDevice')}
              </Text>
            </View>
            {pushable ? (
              <>
                <Text testID="push-status" style={{ fontSize: FS.md, fontWeight: '700', lineHeight: 22, color: thisOne ? t.goingInk : denied ? t.signal : t.muted }}>
                  {pushStatus(tr, !!thisOne, denied)}
                </Text>
                {thisOne ? (
                  <Button testID="push-disable" kind="secondary" style={{ minHeight: 50 }} label={SAME_ORIGIN ? tr('profile.devices.disable') : tr('profile.devices.app.disable')} disabled={busy} onPress={() => void act(() => disablePush(auth, devices ?? []))} />
                ) : (
                  <Button testID="push-enable" style={{ minHeight: 50 }} label={SAME_ORIGIN ? tr('profile.devices.enable') : tr('profile.devices.app.enable')} disabled={busy || denied} onPress={() => void act(() => enablePush(auth))} />
                )}
              </>
            ) : support === 'unsupported' ? (
              <Text testID="push-unsupported" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
                {tr('profile.devices.unsupported')}
              </Text>
            ) : null}
            {message ? (
              <Text testID="push-error" style={{ fontSize: FS.sm, color: t.danger }}>
                {message}
              </Text>
            ) : null}
          </Panel>
        ) : message ? (
          <Text testID="push-error" style={{ fontSize: FS.sm, color: t.danger }}>
            {message}
          </Text>
        ) : null}

        <DesktopSettings />

        {support === 'needs-install' ? (
          <Panel dashed testID="push-needs-install" style={{ padding: 14, gap: 6 }}>
            <Text style={{ fontSize: FS.md - 1, color: t.text, lineHeight: 21 }}>{tr('profile.devices.needsInstall')}</Text>
          </Panel>
        ) : null}

        {offer !== 'none' ? (
          <Panel dashed testID="pwa-install" style={{ padding: 14, gap: 10 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <IconTile icon={Monitor} size={40} />
              <Text accessibilityRole="header" style={{ flex: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>
                {tr('profile.devices.installTitle')}
              </Text>
            </View>
            <Text style={{ fontSize: FS.md - 1, color: t.text, lineHeight: 21 }}>
              {offer === 'prompt' ? tr('profile.devices.installBody') : tr('profile.devices.installSafari')}
            </Text>
            {offer === 'prompt' ? (
              <Button testID="pwa-install-button" kind="secondary" style={{ minHeight: 44, alignSelf: 'flex-start', paddingHorizontal: 16 }} label={tr('profile.devices.installButton')} onPress={() => void install()} />
            ) : null}
          </Panel>
        ) : null}

        <View testID="push-devices">
          <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.muted, marginBottom: 4 }}>
            {tr('profile.devices.list')}
          </Text>
          {devices === null ? (
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{message ? '' : tr('profile.devices.loading')}</Text>
          ) : devices.length === 0 ? (
            <Text testID="push-devices-empty" style={{ fontSize: FS.md - 1, color: t.muted, marginTop: 8 }}>
              {tr('profile.devices.empty')}
            </Text>
          ) : (
            devices.map((d) => {
              const when = deviceWhen(d.created_at, locale);
              const delivered = d.last_success_at ? tr('profile.devices.delivered', { when: deviceWhen(d.last_success_at, locale) }) : '';
              const name = d.device_name ?? tr('profile.devices.browser');
              return (
                <View key={d.id} testID={`push-device-${d.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: t.divider }}>
                  <IconTile icon={d.endpoint === mine ? Smartphone : Monitor} size={40} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{name}</Text>
                    <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.devices.setup', { when, delivered })}</Text>
                    {d.endpoint === mine ? (
                      <Text testID="push-device-this" style={{ fontSize: FS.sm - 1, fontWeight: '700', color: t.goingInk }}>
                        {tr('profile.devices.thisDevice')}
                      </Text>
                    ) : null}
                  </View>
                  <Button
                    testID={`push-device-remove-${d.id}`}
                    kind="secondary"
                    style={{ minHeight: 44, paddingHorizontal: 12 }}
                    a11yLabel={`${tr('profile.remove')}: ${name}`}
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
              );
            })
          )}
        </View>
      </View>
    </DetailScreen>
  );
}
