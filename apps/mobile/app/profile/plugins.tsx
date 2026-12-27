/**
 * Profil › Plugins (Entwurf Plugin-System § 6.2): was jedes Plugin über die Person erfährt und für sie tun darf, Widerruf
 * einzeln oder ganz, auch bei abgeschalteten Plugins. Zu- und Absagen lassen sich hier freigeben, auch wenn das Plugin
 * keine eigene Seite hat. Nur online.
 */
import { consentText, dateLocale, fmtDayLong, manifestText, type MyPlugin, offerable, PLUGIN_CONSENT_SCOPES, type PluginGrant } from '@clubforge/core';
import { useState } from 'react';
import { View } from 'react-native';

import { useErrorText, useI18n } from '../../src/i18n';
import { useConsentTerms, useMyPlugins } from '../../src/plugins/data';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Plug } from '../../src/ui/icons';
import { Button, ConfirmButton, DetailScreen, EmptyState, Loading, SwitchRow, Text } from '../../src/ui/kit';
import { IconTile, Panel } from '../../src/ui/profile-kit';
import { useTheme } from '../../src/ui/theme';

/** Wie im Dialog: erst die Kennung, dann was dazukommt */
const sorted = (grants: PluginGrant[]) => [...grants].sort((a, b) => PLUGIN_CONSENT_SCOPES.indexOf(a.scope) - PLUGIN_CONSENT_SCOPES.indexOf(b.scope));

export default function MyPlugins() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const terms = useConsentTerms();
  const { auth } = useSession();
  const { data, error: loadError, reload } = useMyPlugins();
  const [failed, setFailed] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [forgot, setForgot] = useState<{ slug: string; ended: boolean } | null>(null);
  const error = failed ?? loadError;

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setForgot(null);
    try {
      await fn();
      setFailed(null);
    } catch (e) {
      setFailed(e);
    } finally {
      await reload();
      setBusy(false);
    }
  };
  const url = (p: MyPlugin) => `/api/v1/plugins/${encodeURIComponent(p.slug)}/consent`;
  const allow = (p: MyPlugin, scope: string) => act(() => auth.apiSend('PUT', url(p), { grants: [{ scope }] }));
  const revoke = (p: MyPlugin, scope?: string) => act(() => auth.apiSend('DELETE', url(p) + (scope ? `?scope=${encodeURIComponent(scope)}` : '')));

  const forget = (p: MyPlugin) =>
    act(async () => {
      const { ended } = (await auth.apiSend('DELETE', `/api/v1/plugins/${encodeURIComponent(p.slug)}/actions`)) as { ended: boolean };
      setForgot({ slug: p.slug, ended });
    });

  const mute = (p: MyPlugin, on: boolean) => act(() => auth.apiSend('PUT', `/api/v1/plugins/${encodeURIComponent(p.slug)}/mute`, { muted: on }));

  const muted = { fontSize: FS.md - 1, color: t.muted, lineHeight: 21 };
  const strong = { fontSize: FS.md, color: t.text, lineHeight: 22 };
  const day = (iso: string) => fmtDayLong(iso, dateLocale(locale), 'other');
  const when = (g: PluginGrant) =>
    [tr('plugins.since', { day: day(g.granted_at) }), ...(g.background && g.expires_at ? [tr('plugins.until', { day: day(g.expires_at) })] : [])].join(', ');

  return (
    <DetailScreen testID="plugins-page" title={tr('plugins.title')} back="/profile">
      <View style={{ maxWidth: 800, width: '100%', gap: 18 }}>
        <Text style={muted}>{tr('plugins.subtitle')}</Text>
        {error ? (
          <Text testID="plugins-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
            {showError(error)}
          </Text>
        ) : null}
        {!data && !error ? <Loading /> : null}
        {data && !data.length ? <EmptyState testID="plugins-none" icon={Plug} title={tr('plugins.none')} /> : null}
        {data?.map((p) => {
          const id = `my-plugin-${p.slug}`;
          return (
            <Panel key={p.slug} testID={id}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <IconTile icon={Plug} filled={p.enabled} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>{manifestText(p.name, locale)}</Text>
                  {p.enabled ? null : <Text style={muted}>{tr('plugins.off')}</Text>}
                </View>
              </View>
              {p.identity === 'none' && !p.grants.length ? (
                <Text style={muted}>{tr('plugins.anonymous')}</Text>
              ) : (
                <>
                  <Text style={muted}>{tr(p.grants.length ? 'plugins.granted' : p.enabled ? 'plugins.noGrants' : 'plugins.noGrantsOff')}</Text>
                  {sorted(p.grants).map((g) => (
                    <View key={g.scope} testID={`${id}-${g.scope}`} style={{ gap: 4 }}>
                      <Text style={strong}>{consentText(g.scope, locale, terms)}</Text>
                      <Text style={muted}>{when(g)}</Text>
                      {/* Die Kennung trägt alles Übrige: Sie zu entziehen ist „Alles widerrufen“ */}
                      {g.scope === 'identity' ? null : (
                        <View style={{ alignSelf: 'flex-start' }}>
                          <ConfirmButton testID={`${id}-${g.scope}-revoke`} label={tr('plugins.revoke')} confirm={tr('plugins.revokeConfirm')} disabled={busy} onPress={() => void revoke(p, g.scope)} />
                        </View>
                      )}
                    </View>
                  ))}
                  {offerable(p).map((s) => (
                    <View key={s} testID={`${id}-offer-${s}`} style={{ gap: 4 }}>
                      <Text style={muted}>{tr('plugins.offer')}</Text>
                      <Text style={strong}>{consentText(s, locale, terms)}</Text>
                      <Text style={muted}>{tr('plugins.background')}</Text>
                      <View style={{ alignSelf: 'flex-start' }}>
                        <Button testID={`${id}-${s}-allow`} kind="secondary" label={tr('plugins.allow')} disabled={busy} onPress={() => void allow(p, s)} />
                      </View>
                    </View>
                  ))}
                  <View style={{ gap: 4, alignItems: 'flex-start' }}>
                    <Text style={muted}>{tr('plugins.revokeAllHelp')}</Text>
                    <ConfirmButton testID={`${id}-revoke-all`} label={tr('plugins.revokeAll')} confirm={tr('plugins.revokeConfirm')} disabled={busy} onPress={() => void revoke(p)} />
                  </View>
                </>
              )}
              {p.notifies || p.muted ? (
                <SwitchRow testID={`${id}-notify`} label={tr('plugins.notify')} help={tr('plugins.notifyHelp')} value={!p.muted} disabled={busy} onChange={(on) => void mute(p, !on)} />
              ) : null}
              <View style={{ gap: 4, alignItems: 'flex-start' }}>
                <Text style={muted}>{tr('plugins.forgetHelp')}</Text>
                <ConfirmButton testID={`${id}-forget`} label={tr('plugins.forget')} confirm={tr('plugins.forgetConfirm')} disabled={busy} onPress={() => void forget(p)} />
                {forgot?.slug === p.slug ? (
                  <Text testID={`${id}-forgotten`} accessibilityLiveRegion="polite" style={strong}>
                    {tr(forgot.ended ? 'plugins.forgotten' : 'plugins.nothingToForget')}
                  </Text>
                ) : null}
              </View>
            </Panel>
          );
        })}
      </View>
    </DetailScreen>
  );
}
