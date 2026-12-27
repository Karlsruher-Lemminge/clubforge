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
import { Topic } from '../../src/ui/admin-forms';
import { FS } from '../../src/ui/fonts';
import { Group, Section, Skeleton, Tag, Text } from '../../src/ui/kit';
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
    <AdminPage testID="admin-system-page" title={tr('diag.system.title')} action={{ error, done: null }}>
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
