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
import { Topic } from '../../src/ui/admin-forms';
import { Group, Section, Switch } from '../../src/ui/kit';

/** Wo die Einstellungen zu einem Modul stehen; ohne Eintrag gibt es keine */
const SETTINGS: Partial<Record<ModuleKey, string>> = {
  attachments: 'defaults',
  direct_messages: 'defaults',
  directory: 'profile',
  gcal: 'google-calendar',
  integrations: 'integrations',
  apps: 'apps',
  personal_api: 'programs',
  videos: 'defaults',
  drive: 'drive',
};

export default function AdminModules() {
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
          <Group>
            {topic.modules.map((key) => {
              const label = tr(`admin.modules.item.${key}.label`);
              const off = unavailable(key);
              const value = !off && on[key];
              const waits = !off && key === 'videos' && !on.attachments; // ohne Anhänge wirkt der Schalter nicht
              const settings = value ? SETTINGS[key] : undefined;
              return (
                <View key={key} testID={`module-row-${key}`}>
                  <Topic
                    title={label}
                    sub={off ? note(key) : waits ? tr('admin.modules.needsAttachments') : [tr(`admin.modules.item.${key}.help`), value ? null : tr(`admin.modules.item.${key}.off`)].filter(Boolean).join(' ')}
                    leads={!!settings}
                    toggleID={`module-settings-${key}`}
                    open={false}
                    onToggle={() => router.push(`/admin/${settings}` as never)}
                    trailing={<Switch testID={`module-${key}`} label={label} value={value} disabled={off || waits} onChange={(v) => (off || waits || a.busy ? undefined : toggle(key, v))} />}
                  />
                </View>
              );
            })}
          </Group>
        </Section>
      ))}
    </AdminPage>
  );
}
