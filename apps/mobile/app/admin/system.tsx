/**
 * Verwaltung › System (Entwurf Diagnose § 3.1): Versionen im Einsatz als Zahlen, ohne Namen. Hilft bei der Frage, ob die
 * Mindestversion der App angehoben werden kann. Nur Vereins-Admins, nur online über REST.
 */
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useIsClubAdmin } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, BigNumber, Hint, TableHead } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Loading, Tag, Text } from '../../src/ui/kit';
import { MenuRow, MenuSection } from '../../src/ui/profile-kit';
import { useTheme } from '../../src/ui/theme';

interface SystemInfo {
  server_version: string;
  server_build: string | null;
  min_app_version: string;
  days: number;
  active: number;
  supported: number;
  unknown: number;
  /** Summen nur der sichtbaren Zahlen: Es können mehr sein */
  partial: boolean;
  /** Kleinere Zahlen kommen als `null` */
  few: number;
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
  const count = (n: number | null) => n ?? tr('diag.system.few', { count: info?.few ?? 0 });
  const total = (n: number) => (!info?.partial ? n : n ? `≥ ${n}` : '–');
  const cell = { fontSize: FS.md, color: t.text } as const;
  const row = { flexDirection: 'row', gap: 12, paddingHorizontal: 14, paddingVertical: 10, borderTopWidth: 1, borderTopColor: t.divider, alignItems: 'center' } as const;
  return (
    <AdminPage testID="admin-system-page" title={tr('diag.system.title')} action={{ error, done: null }}>
      {!info ? (
        error ? null : <Loading label={tr('common.loading')} />
      ) : (
        <>
          <Hint>{tr('diag.system.subtitle', { days: info.days })}</Hint>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 28 }}>
            <View>
              <BigNumber testID="system-active" value={total(info.active)} />
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('diag.system.active')}</Text>
            </View>
            <View>
              <BigNumber testID="system-share" value={info.partial ? total(info.supported) : info.active ? `${Math.floor((100 * info.supported) / info.active)} %` : '–'} />
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('diag.system.supported')}</Text>
            </View>
          </View>
          <View style={{ gap: 4 }}>
            <Hint testID="system-supported">{info.partial ? tr('diag.system.partial', { count: info.few }) : tr('diag.system.supported_hint', { count: info.supported, total: info.active })}</Hint>
            {info.unknown ? <Hint testID="system-unknown">{tr('diag.system.unknown', { count: info.unknown })}</Hint> : null}
          </View>
          <View>
            <MenuRow title={tr('diag.system.server')} trailing={<Text selectable style={cell}>{info.server_build ? `${info.server_version} (${info.server_build})` : info.server_version}</Text>} />
            <MenuRow title={tr('diag.system.minimum')} trailing={<Text selectable style={cell}>{info.min_app_version}</Text>} />
          </View>
          <MenuSection title={tr('diag.system.versions')} testID="system-versions">
            {info.versions.length ? <TableHead cols={[{ label: tr('diag.system.version'), flex: 2 }, { label: tr('diag.system.platform'), flex: 2 }, { label: tr('diag.system.count') }]} /> : <Hint>{tr('diag.system.none')}</Hint>}
            {info.versions.map((v) => (
              <View key={`${v.version}-${v.platform}`} style={row}>
                <View style={{ flex: 2, flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                  <Text style={cell}>{v.version ?? tr('diag.system.no_version')}</Text>
                  {v.version && !v.supported ? <Tag tone="signal" label={tr('diag.system.too_old')} /> : null}
                </View>
                <Text style={{ ...cell, flex: 2 }}>{platform(v.platform)}</Text>
                <Text style={{ ...cell, flex: 1 }}>{count(v.count)}</Text>
              </View>
            ))}
          </MenuSection>
          {info.systems.length ? null : <Hint>{tr('diag.system.systems_hint')}</Hint>}
          {info.systems.length ? (
            <MenuSection title={tr('diag.system.systems')} testID="system-os">
              <Hint>{tr('diag.system.systems_hint')}</Hint>
              <TableHead cols={[{ label: tr('diag.system.platform'), flex: 2 }, { label: tr('diag.system.os'), flex: 2 }, { label: tr('diag.system.count') }]} />
              {info.systems.map((s) => (
                <View key={`${s.platform}-${s.os_major}`} style={row}>
                  <Text style={{ ...cell, flex: 2 }}>{platform(s.platform)}</Text>
                  <Text style={{ ...cell, flex: 2 }}>{s.os_major}</Text>
                  <Text style={{ ...cell, flex: 1 }}>{s.count}</Text>
                </View>
              ))}
            </MenuSection>
          ) : null}
        </>
      )}
    </AdminPage>
  );
}
