/**
 * Verwaltung › Module (SPEC-plattform § 4.3): Funktionen pro Verein ein- und ausschalten. Ausgeschaltet blendet die App
 * sie aus und der Server lehnt sie ab; vorhandene Daten bleiben und sind nach dem Einschalten wieder da.
 *
 * Jeder Schalter speichert sofort (kein Sammeln mit „Speichern“ wie im Entwurf): Ein zweites schnelles Tippen kehrt den
 * gesendeten Stand um, nicht den des Syncs (`useAdminAction`, `markSent`).
 */
import { MODULES, type ModuleKey } from '@clubforge/core';
import { Switch, View } from 'react-native';

import { useClubConfig, useModules } from '../../src/club-config';
import { useClubs } from '../../src/clubs/context';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Text } from '../../src/ui/kit';
import { RADIUS, useTheme } from '../../src/ui/theme';

export default function AdminModules() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const on = useModules();
  const { active } = useClubs();
  const a = useAdminAction();
  // Was der Server technisch nicht kann, meldet das Manifest in `unavailable` (Anhänge ohne Dateispeicher, S3)
  const missing = active?.manifest?.unavailable ?? [];
  const unavailable = (k: ModuleKey) => missing.includes(k) || (k === 'attachments' && active?.manifest?.attachments === false);
  const toggle = (k: ModuleKey, v: boolean) => void a.save('modules', { ...cfg.modules, [k]: v }, v ? tr('admin.enabledDone') : tr('admin.disabledDone'));
  return (
    <AdminPage testID="admin-modules" title={tr('admin.home.modules')} subtitle={tr('admin.modules.subtitle')} action={a}>
      <Hint testID="modules-keep-data">{tr('admin.modules.keep')}</Hint>
      <View style={{ gap: 10 }}>
        {MODULES.map((m) => {
          const label = tr(`admin.modules.item.${m.key}.label`);
          const help = tr(`admin.modules.item.${m.key}.help`);
          const off = unavailable(m.key);
          const value = !off && on[m.key];
          return (
            <View key={m.key} testID={`module-row-${m.key}`} style={{ paddingVertical: 14, paddingHorizontal: 16, borderRadius: RADIUS, backgroundColor: t.surface, gap: 10, opacity: off ? 0.85 : 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{label}</Text>
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text>
                </View>
                <Text style={{ fontSize: FS.sm, fontWeight: '700', color: value ? t.text : t.muted }}>
                  {off ? tr('admin.modules.stateUnavailable') : value ? tr('admin.modules.stateOn') : tr('admin.modules.stateOff')}
                </Text>
                <Switch
                  testID={`module-${m.key}`}
                  accessibilityLabel={label}
                  value={value}
                  disabled={off}
                  onValueChange={(v) => (off || a.busy ? undefined : toggle(m.key, v))}
                  trackColor={{ true: t.primary, false: t.border }}
                  thumbColor={t.dark ? (value ? t.bg : t.text) : t.surface}
                />
              </View>
              {off ? (
                <Text style={{ fontSize: FS.sm, color: t.signal, lineHeight: 20 }}>{tr('admin.modules.unavailableNote')}</Text>
              ) : !value ? (
                <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{tr(`admin.modules.item.${m.key}.off`)}</Text>
              ) : null}
            </View>
          );
        })}
      </View>
    </AdminPage>
  );
}
