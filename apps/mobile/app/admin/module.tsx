/**
 * Verwaltung › Module (SPEC-plattform § 4.3): Funktionen pro Verein ein- und ausschalten. Ausgeschaltet blendet die App
 * sie aus und der Server lehnt sie ab; vorhandene Daten bleiben und sind nach dem Einschalten wieder da.
 */
import { MODULES, type ModuleKey } from '@clubforge/core';

import { useClubConfig, useModules } from '../../src/club-config';
import { useClubs } from '../../src/clubs/context';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { Group, Section, SwitchRow } from '../../src/ui/kit';

export default function AdminModules() {
  const cfg = useClubConfig();
  const on = useModules();
  const { active } = useClubs();
  const a = useAdminAction();
  // Was der Server technisch nicht kann, meldet das Manifest in `unavailable` (Anhänge ohne Dateispeicher, S3)
  const missing = active?.manifest?.unavailable ?? [];
  const unavailable = (k: ModuleKey) => missing.includes(k) || (k === 'attachments' && active?.manifest?.attachments === false);
  const toggle = (k: ModuleKey, v: boolean) => void a.save('modules', { ...cfg.modules, [k]: v }, v ? 'Eingeschaltet.' : 'Ausgeschaltet.');
  return (
    <AdminPage testID="admin-modules" title="Module" subtitle="Funktionen für den ganzen Verein ein- und ausschalten" action={a}>
      <Section>
        <Hint testID="modules-keep-data">
          Ausschalten löscht nichts: Die App blendet die Funktion aus und der Server nimmt keine neuen Einträge mehr an. Vorhandene Daten (z. B. Fahrten, Direktnachrichten, Verzeichnisangaben) bleiben gespeichert und werden weiter auf die Geräte synchronisiert; nach dem Einschalten sind sie wieder sichtbar.
        </Hint>
        <Group>
          {MODULES.map((m) => (
            <SwitchRow
              key={m.key}
              testID={`module-${m.key}`}
              label={m.label}
              help={unavailable(m.key) ? `${m.help}. Auf diesem Server nicht verfügbar: kein Speicher für Dateien (S3) eingerichtet.` : m.help}
              value={on[m.key]}
              onChange={(v) => (unavailable(m.key) || a.busy ? undefined : toggle(m.key, v))}
            />
          ))}
        </Group>
      </Section>
    </AdminPage>
  );
}
