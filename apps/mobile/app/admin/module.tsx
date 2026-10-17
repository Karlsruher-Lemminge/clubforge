/**
 * Verwaltung › Module (SPEC-plattform § 4.3): Funktionen pro Verein ein- und ausschalten. Ausgeschaltet blendet die App
 * sie aus und der Server lehnt sie ab; vorhandene Daten bleiben und sind nach dem Einschalten wieder da.
 */
import { MODULES, type ModuleKey } from '@clubforge/core';

import { useClubConfig, useModules } from '../../src/club-config';
import { useClubs } from '../../src/clubs/context';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { Group, Section, SwitchRow } from '../../src/ui/kit';

export default function AdminModules() {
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
      <Section>
        <Hint testID="modules-keep-data">{tr('admin.modules.keep')}</Hint>
        <Group>
          {MODULES.map((m) => {
            const help = tr(`admin.modules.item.${m.key}.help`, undefined, m.help);
            return (
              <SwitchRow
                key={m.key}
                testID={`module-${m.key}`}
                label={tr(`admin.modules.item.${m.key}.label`, undefined, m.label)}
                help={unavailable(m.key) ? tr('admin.modules.unavailable', { help }) : help}
                value={on[m.key]}
                onChange={(v) => (unavailable(m.key) || a.busy ? undefined : toggle(m.key, v))}
              />
            );
          })}
        </Group>
      </Section>
    </AdminPage>
  );
}
