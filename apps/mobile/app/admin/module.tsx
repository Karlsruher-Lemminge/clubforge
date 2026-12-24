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
import { useCalm } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Text } from '../../src/ui/kit';
import { onFill, RADIUS, useTheme } from '../../src/ui/theme';

export default function AdminModules() {
  const t = useTheme();
  // „Minimalistisch“: flache Zeilen statt Karten, „An“/„Aus“ zeigt der Schalter selbst
  const calm = useCalm();
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const on = useModules();
  const { active } = useClubs();
  const a = useAdminAction();
  // Was der Server technisch nicht kann, meldet das Manifest in `unavailable` (Anhänge ohne Dateispeicher, S3; Videos
  // zusätzlich ohne den Dienst, der sie umwandelt)
  const missing = active?.manifest?.unavailable ?? [];
  const unavailable = (k: ModuleKey) => missing.includes(k) || (k === 'attachments' && active?.manifest?.attachments === false);
  const note = (k: ModuleKey) => tr(k === 'videos' && !unavailable('attachments') ? 'admin.modules.unavailableVideo' : 'admin.modules.unavailableNote');
  const toggle = (k: ModuleKey, v: boolean) => void a.save('modules', { ...cfg.modules, [k]: v }, v ? tr('admin.enabledDone') : tr('admin.disabledDone'));
  return (
    <AdminPage testID="admin-modules" title={tr('admin.home.modules')} subtitle={tr('admin.modules.subtitle')} action={a}>
      <Hint testID="modules-keep-data">{tr('admin.modules.keep')}</Hint>
      <View style={calm ? { borderTopWidth: 1, borderTopColor: t.divider } : { gap: 10 }}>
        {MODULES.map((m) => {
          const label = tr(`admin.modules.item.${m.key}.label`);
          const help = tr(`admin.modules.item.${m.key}.help`);
          const off = unavailable(m.key);
          const value = !off && on[m.key];
          const waits = !off && m.key === 'videos' && !on.attachments; // ohne Anhänge wirkt der Schalter nicht
          return (
            <View key={m.key} testID={`module-row-${m.key}`} style={[{ paddingVertical: 14, paddingHorizontal: 16, borderRadius: RADIUS, backgroundColor: t.surface, gap: 10, opacity: off ? 0.85 : 1 }, calm && { backgroundColor: 'transparent', paddingHorizontal: 0, borderRadius: 0, borderBottomWidth: 1, borderBottomColor: t.divider }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{label}</Text>
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text>
                </View>
                {calm && !off ? null : (
                  <Text style={{ fontSize: FS.sm, fontWeight: '700', color: value ? t.text : t.muted }}>
                    {off ? tr('admin.modules.stateUnavailable') : value ? tr('admin.modules.stateOn') : tr('admin.modules.stateOff')}
                  </Text>
                )}
                <Switch
                  testID={`module-${m.key}`}
                  accessibilityLabel={label}
                  value={value}
                  disabled={off || waits}
                  onValueChange={(v) => (off || waits || a.busy ? undefined : toggle(m.key, v))}
                  trackColor={{ true: onFill(t).bg, false: t.border }}
                  thumbColor={t.dark ? (value ? t.bg : t.text) : t.surface}
                  // react-native-web nimmt für „an“ einen eigenen Knopf (Vorgabe Türkis, nicht aus dem Theme)
                  {...({ activeThumbColor: t.dark ? t.bg : t.surface } as object)}
                />
              </View>
              {off ? (
                <Text style={{ fontSize: FS.sm, color: t.signal, lineHeight: 20 }}>{note(m.key)}</Text>
              ) : waits ? (
                <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{tr('admin.modules.needsAttachments')}</Text>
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
