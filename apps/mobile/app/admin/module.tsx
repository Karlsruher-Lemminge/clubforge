/**
 * Verwaltung › Module (SPEC-plattform § 4.3): Funktionen pro Verein ein- und ausschalten. Ausgeschaltet blendet die App
 * sie aus und der Server lehnt sie ab; vorhandene Daten bleiben und sind nach dem Einschalten wieder da.
 *
 * Jeder Schalter speichert sofort (kein Sammeln mit „Speichern“ wie im Entwurf): Ein zweites schnelles Tippen kehrt den
 * gesendeten Stand um, nicht den des Syncs (`useAdminAction`, `markSent`).
 */
import { MODULE_TOPICS, type ModuleKey } from '@clubforge/core';
import { router } from 'expo-router';
import { View } from 'react-native';

import { useAllTerms, useClubConfig, useModules } from '../../src/club-config';
import { useClubs } from '../../src/clubs/context';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Section, Switch, Text } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

/** Wo die Einstellungen zu einem Modul stehen; ohne Eintrag gibt es keine */
const SETTINGS: Partial<Record<ModuleKey, string>> = {
  attachments: 'standards',
  direct_messages: 'standards',
  directory: 'profil',
  gcal: 'google-kalender',
  integrations: 'integrationen',
  apps: 'apps',
  personal_api: 'programme',
  videos: 'standards',
};

export default function AdminModules() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const on = useModules();
  const terms = useAllTerms();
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
      {MODULE_TOPICS.map((topic) => (
        <Section key={topic.key} title={tr(`admin.modules.topic.${topic.key}`, { events: terms.event.other, members: terms.member.other })} testID={`modules-${topic.key}`}>
          <View style={{ gap: 10 }}>
            {topic.modules.map((key) => {
              const label = tr(`admin.modules.item.${key}.label`);
              const help = tr(`admin.modules.item.${key}.help`);
              const off = unavailable(key);
              const value = !off && on[key];
              const waits = !off && key === 'videos' && !on.attachments; // ohne Anhänge wirkt der Schalter nicht
              return (
                <View key={key} testID={`module-row-${key}`} style={[{ paddingVertical: 14, paddingHorizontal: 16, borderRadius: CARD_RADIUS, backgroundColor: t.surface, gap: 10, opacity: off ? 0.85 : 1 }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{label}</Text>
                      <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text>
                    </View>
                    <Text style={{ fontSize: FS.sm, fontWeight: '700', color: value ? t.text : t.muted }}>
                      {off ? tr('admin.modules.stateUnavailable') : value ? tr('admin.modules.stateOn') : tr('admin.modules.stateOff')}
                    </Text>
                    <Switch testID={`module-${key}`} label={label} value={value} disabled={off || waits} onChange={(v) => (off || waits || a.busy ? undefined : toggle(key, v))} />
                  </View>
                  {off ? (
                    <Text style={{ fontSize: FS.sm, color: t.signal, lineHeight: 20 }}>{note(key)}</Text>
                  ) : waits ? (
                    <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{tr('admin.modules.needsAttachments')}</Text>
                  ) : !value ? (
                    <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{tr(`admin.modules.item.${key}.off`)}</Text>
                  ) : null}
                  {SETTINGS[key] && value ? (
                    <View style={{ alignSelf: 'flex-start' }}>
                      <Button testID={`module-settings-${key}`} kind="secondary" label={tr('admin.modules.settings')} a11yLabel={tr('admin.modules.settingsNamed', { name: label })} onPress={() => router.push(`/admin/${SETTINGS[key]}` as never)} />
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        </Section>
      ))}
    </AdminPage>
  );
}
