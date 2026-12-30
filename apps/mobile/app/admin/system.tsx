/**
 * Verwaltung › System (Entwurf Diagnose § 3.1): Versionen im Einsatz als Zahlen, ohne Namen. Hilft bei der Frage, ob die
 * Mindestversion der App angehoben werden kann. Dazu die Plugins mit neuen Fassungen und, was für die installierten Apps
 * bereitliegt. Nur Vereins-Admins, nur online über REST.
 */
import { APP_PLATFORMS, type AppPlatform, type AppRelease, manifestText, type PluginOverview, pluginUpdate } from '@clubforge/core';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useClubConfig, useModule } from '../../src/club-config';
import { useIsClubAdmin } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, BigNumber, Hint, TableHead, useAdminAction } from '../../src/ui/admin';
import { useLeaveGuard } from '../../src/ui/back';
import { Topic } from '../../src/ui/admin-forms';
import { FS } from '../../src/ui/fonts';
import { Button, Group, Section, Skeleton, Tag, Text, TextField } from '../../src/ui/kit';
import { MenuRow, Panel } from '../../src/ui/profile-kit';
import { useTheme } from '../../src/ui/theme';

interface SystemInfo {
  server_version: string;
  server_build: string | null;
  min_app_version: string;
  days: number;
  active: number;
  supported: number;
  unknown: number;
  /** Es gibt Versionen ohne Zahl; sie fehlen in den Summen */
  partial: boolean;
  /** Kleinere Zahlen kommen als `null` */
  few: number;
  /** Alle Zahlen sind auf diese Stufe abgerundet, nie exakt */
  step: number;
  versions: { version: string | null; platform: string | null; count: number | null; supported: boolean }[];
  systems: { platform: string | null; os_major: number; count: number }[];
}

export default function AdminSystem() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const admin = useIsClubAdmin();
  const { auth } = useSession();
  const [info, setInfo] = useState<SystemInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const integrations = useModule('integrations');
  const action = useAdminAction();

  useEffect(() => {
    if (!admin) return;
    let cancelled = false;
    auth
      .apiGet<SystemInfo>('/api/v1/admin/system')
      .then((r) => !cancelled && (setInfo(r), setError(null)))
      .catch((e) => !cancelled && setError(errorText(e)));
    return () => {
      cancelled = true;
    };
  }, [admin, auth, errorText]);

  const platform = (p: string | null) => tr(`diag.platform.${p ?? 'unknown'}`, undefined, p ?? '');
  const count = (n: number | null) => (n === null ? tr('diag.system.few', { count: info?.few ?? 0 }) : tr('diag.system.at_least', { count: n }));
  const total = (n: number) => (n ? count(n) : info?.partial ? '–' : 0);
  const cell = { fontSize: FS.md, color: t.text } as const;
  const row = { flexDirection: 'row', gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: 1, borderTopColor: t.divider, alignItems: 'center' } as const;
  return (
    <AdminPage testID="admin-system-page" title={tr('diag.system.title')} action={{ error: error ?? action.error, done: action.done }}>
      {!info ? (
        error ? null : <Skeleton />
      ) : (
        <>
          <Panel style={{ paddingVertical: 0, paddingHorizontal: 14, gap: 0, overflow: 'hidden' }}>
            <View style={{ marginBottom: -1 }}>
            <MenuRow title={tr('diag.system.server')} trailing={<Text selectable style={cell}>{info.server_build ? `${info.server_version} (${info.server_build})` : info.server_version}</Text>} />
            <MenuRow title={tr('diag.system.minimum')} trailing={<Text selectable style={cell}>{info.min_app_version}</Text>} />
            </View>
          </Panel>
          {integrations ? <Plugins a={action} /> : null}
          <Releases a={action} />
          <Section title={tr('diag.system.versions')} testID="system-versions">
            {info.versions.length ? <TableHead cols={[{ label: tr('diag.system.version'), flex: 2 }, { label: tr('diag.system.platform'), flex: 2 }, { label: tr('diag.system.count'), flex: 2 }]} /> : <Hint>{tr('diag.system.none')}</Hint>}
            {info.versions.map((v) => (
              <View key={`${v.version}-${v.platform}`} style={row}>
                <View style={{ flex: 2, flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <Text style={cell}>{v.version ?? tr('diag.system.no_version')}</Text>
                  {v.version && !v.supported ? <Tag tone="signal" label={tr('diag.system.too_old')} /> : null}
                </View>
                <Text style={{ ...cell, flex: 2 }}>{platform(v.platform)}</Text>
                <Text style={{ ...cell, flex: 2 }}>{count(v.count)}</Text>
              </View>
            ))}
          </Section>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 28 }}>
            <View>
              <BigNumber testID="system-active" value={total(info.active)} />
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('diag.system.active')}</Text>
            </View>
            <View>
              <BigNumber testID="system-share" value={total(info.supported)} />
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('diag.system.supported')}</Text>
            </View>
          </View>
          <Group>
            <Topic testID="system-help" title={tr('diag.system.how')} sub={tr('diag.system.subtitle', { days: info.days })} open={help} onToggle={() => setHelp(!help)}>
              <View style={{ gap: 8 }}>
                <Hint testID="system-supported">{tr('diag.system.supported_hint')}</Hint>
                <Hint testID="system-rounded">{tr('diag.system.rounded', { step: info.step })}</Hint>
                {info.partial ? <Hint>{tr('diag.system.partial', { count: info.few })}</Hint> : null}
                {info.unknown ? <Hint testID="system-unknown">{tr('diag.system.unknown', { count: info.unknown })}</Hint> : null}
                <Hint>{tr('diag.system.systems_hint')}</Hint>
              </View>
            </Topic>
          </Group>
          {info.systems.length ? (
            <Section title={tr('diag.system.systems')} testID="system-os">
              <TableHead cols={[{ label: tr('diag.system.platform'), flex: 2 }, { label: tr('diag.system.os'), flex: 2 }, { label: tr('diag.system.count'), flex: 2 }]} />
              {info.systems.map((s) => (
                <View key={`${s.platform}-${s.os_major}`} style={row}>
                  <Text style={{ ...cell, flex: 2 }}>{platform(s.platform)}</Text>
                  <Text style={{ ...cell, flex: 2 }}>{s.os_major}</Text>
                  <Text style={{ ...cell, flex: 2 }}>{count(s.count)}</Text>
                </View>
              ))}
            </Section>
          ) : null}
        </>
      )}
    </AdminPage>
  );
}

type Action = ReturnType<typeof useAdminAction>;
const PLUGINS = '/api/v1/admin/plugins';

function Plugins({ a }: { a: Action }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const { wrap, say } = a;
  const [list, setList] = useState<PluginOverview['plugins'] | null>(null);
  const load = useCallback(async () => {
    const r = await wrap(() => auth.apiGet<PluginOverview>(PLUGINS));
    if (r) setList(r.plugins.filter((p) => p.version));
    return r;
  }, [auth, wrap]);
  useEffect(() => {
    void load();
  }, [load]);
  const checkable = (list ?? []).filter((p) => p.updates);
  const check = async () => {
    let failed = 0;
    const ok = await wrap(async () => {
      for (const p of checkable) {
        const r = await auth.apiSend<{ error: string | null }>('POST', `${PLUGINS}/${p.slug}/update/check`, {});
        if (r.error) failed += 1;
      }
      return true;
    });
    const now = ok && (await load());
    if (now) say([tr('diag.system.checked', { found: now.plugins.filter(pluginUpdate).length }), failed ? tr('diag.system.checkFailed', { count: failed }) : ''].filter(Boolean).join(' '));
  };
  return (
    <Section title={tr('diag.system.plugins')} testID="system-plugins">
      {!list ? (a.error ? null : <Skeleton />) : !list.length ? <Hint>{tr('diag.system.pluginsNone')}</Hint> : (
        <View style={{ gap: 14 }}>
          <Panel style={{ paddingVertical: 0, paddingHorizontal: 14, gap: 0, overflow: 'hidden' }}>
            <View style={{ marginBottom: -1 }}>
              {list.map((p) => {
                const found = pluginUpdate(p);
                const state = found ? tr('diag.system.pluginFound', { version: found.version }) : p.status !== 'enabled' ? tr('diag.system.pluginOff') : p.updates?.checked_at && !p.updates.error ? tr('diag.system.pluginCurrent') : tr('diag.system.pluginUnknown');
                return (
                  <MenuRow
                    key={p.slug}
                    testID={`system-plugin-${p.slug}`}
                    title={manifestText(p.name, locale)}
                    hint={p.manifest ? tr('profile.about.pluginBy', { name: p.manifest.publisher.name }) : undefined}
                    onPress={() => router.push('/admin/plugins')}
                    trailing={
                      <View style={{ alignItems: 'flex-end', gap: 4 }}>
                        <Text style={{ fontSize: FS.md, color: t.text }}>{p.version}</Text>
                        <Tag tone={found ? 'signal' : 'outline'} label={state} />
                      </View>
                    }
                  />
                );
              })}
            </View>
          </Panel>
          {checkable.length ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="system-plugins-check" kind="secondary" label={tr('diag.system.checkAll')} disabled={a.busy} onPress={() => void check()} />
            </View>
          ) : null}
        </View>
      )}
    </Section>
  );
}

const EMPTY: AppRelease = { version: '', url: '' };

/** Welche Version der installierten Apps wo bereitliegt (`app_releases`): Davon hängt ihr Hinweis ab. */
function Releases({ a }: { a: Action }) {
  const { t: tr } = useI18n();
  const saved = useClubConfig().app_releases;
  const [draft, setDraft] = useState<Partial<Record<AppPlatform, AppRelease>>>({});
  const [invalid, setInvalid] = useState(false);
  const value = (p: AppPlatform): AppRelease => draft[p] ?? saved?.[p] ?? EMPTY;
  const dirty = Object.keys(draft).length > 0;
  const [open, setOpen] = useState(false);
  const summary = APP_PLATFORMS.flatMap((p) => (saved?.[p] ? [`${tr(`diag.platform.${p}`)} ${saved[p].version}`] : [])).join(', ') || tr('diag.system.releasesNone');
  useLeaveGuard(dirty);
  const put = (p: AppPlatform, part: Partial<AppRelease>) => {
    setInvalid(false);
    setDraft((d) => ({ ...d, [p]: { ...value(p), ...part } }));
  };
  const save = async () => {
    const out: Partial<Record<AppPlatform, AppRelease>> = {};
    for (const p of APP_PLATFORMS) {
      const v = { version: value(p).version.trim(), url: value(p).url.trim() };
      if (!v.version && !v.url) continue;
      if (!/^\d+\.\d+\.\d+$/.test(v.version) || !/^https:\/\/[^\s/]+\.\S+$/.test(v.url)) return setInvalid(true);
      out[p] = v;
    }
    if (await a.save('app_releases', out)) setDraft({});
  };
  return (
    <Group>
      <Topic testID="system-releases" title={tr('diag.system.releases')} sub={summary} open={open || dirty} onToggle={() => setOpen(!open)}>
      <View style={{ gap: 16, maxWidth: 760 }}>
        <Hint>{tr('diag.system.releasesHelp')}</Hint>
        {APP_PLATFORMS.map((p) => (
          <View key={p} style={{ gap: 8 }}>
            <Text style={{ fontSize: FS.md, fontWeight: '700' }}>{tr(`diag.platform.${p}`)}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <View style={{ flexGrow: 1, flexBasis: 150 }}>
                <TextField testID={`release-version-${p}`} label={tr('diag.system.releaseVersion')} value={value(p).version} onChangeText={(version) => put(p, { version })} autoCapitalize="none" autoCorrect={false} maxLength={20} />
              </View>
              <View style={{ flexGrow: 3, flexBasis: 260 }}>
                <TextField testID={`release-url-${p}`} label={tr('diag.system.releaseUrl')} value={value(p).url} onChangeText={(url) => put(p, { url })} autoCapitalize="none" autoCorrect={false} maxLength={500} />
              </View>
            </View>
          </View>
        ))}
        {invalid || a.error ? <InvalidHint text={invalid ? tr('diag.system.releaseInvalid') : a.error!} /> : null}
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="release-save" label={tr('diag.system.releaseSave')} disabled={a.busy || !dirty} onPress={() => void save()} />
        </View>
      </View>
      </Topic>
    </Group>
  );
}

function InvalidHint({ text }: { text: string }) {
  const t = useTheme();
  return <Text testID="release-invalid" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>{text}</Text>;
}
