/**
 * Verwaltung › Google-Kalender (SPEC.md F-CAL-02, optionales Modul `gcal`): Service-Account-Schlüssel hinterlegen,
 * einschalten, gemeinsamen Kalender und Kalender je Abteilung oder Rudel festlegen, neu abgleichen. Nur Vereins-Admins,
 * nur online über `/api/v1/admin/gcal`; den Schlüssel zeigt der Server nie wieder an. Der Inhalt steckt in
 * `GcalPanel`, damit ihn der Admin-Bereich (Module/Einstellungen) einhängen kann; `app/admin/google-kalender.tsx` ist
 * die eigenständige Seite.
 */
import { fmtDay, fmtTime } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { errorText } from '../online';
import { useSession } from '../session';
import { FS } from './fonts';
import { Button, Chip, ConfirmButton, Group, ListRow, Section, StatusPill, SwitchRow, Text, TextField } from './kit';
import { useTheme } from './theme';

interface Status {
  configured: boolean;
  enabled: boolean;
  client_email: string | null;
  default_calendar_id: string | null;
  last_sync_at: string | null;
  last_error: string | null;
  queue: number;
  mapped: number;
  purge_pending: boolean;
  targets: { id: string; kind: 'rudel' | 'department'; ref_id: string; name: string; calendar_id: string }[];
  departments: { id: string; name: string }[];
  rudel: { id: string; name: string }[];
}

const BASE = '/api/v1/admin/gcal';
const when = (iso: string | null) => (iso ? `${fmtDay(iso)}, ${fmtTime(iso)}` : '–');

export function GcalPanel() {
  const t = useTheme();
  const g = useTerms();
  const { event: E, department: D } = useAllTerms();
  const n = (k: number) => `${k} ${k === 1 ? E.one : E.other}`;
  const { auth } = useSession();
  const [s, setS] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const [defaultCal, setDefaultCal] = useState<string | null>(null);
  const [pick, setPick] = useState<{ kind: 'rudel' | 'department'; id: string } | null>(null);
  const [cal, setCal] = useState('');
  // Ausschalten oder „Alles entfernen“: erst fragen, ob die übertragenen Termine in Google bleiben sollen
  const [ask, setAsk] = useState<'off' | 'purge' | null>(null);

  const load = useCallback(async () => {
    try {
      setS(await auth.apiGet<Status>(BASE));
    } catch (e) {
      setError(errorText(e));
    }
  }, [auth]);
  useEffect(() => void load(), [load]);

  const send = async (method: 'PUT' | 'POST' | 'DELETE', path: string, body: unknown, ok: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await auth.apiSend(method, BASE + path, body);
      setDone(ok);
      await load();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!s) return error ? <Text testID="admin-error" style={{ color: t.danger }}>{error}</Text> : null;
  const defaultValue = defaultCal ?? s.default_calendar_id ?? '';

  return (
    <View testID="gcal-panel" style={{ maxWidth: 720, gap: 20 }}>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>
        {E.other} an den Verein gehen automatisch in den gemeinsamen Google-Kalender, {E.other} offener {g.other} nur in einen ausdrücklich zugeordneten
        Kalender {g.the.gen} oder {D.the.gen}. Private {E.other} und private {g.other} nie, Namen von Teilnehmenden auch nicht. Wie der Zugang eingerichtet wird, steht in der Betriebsanleitung unter „Google-Kalender“.
      </Text>
      {error ? <Text testID="admin-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
      {done ? <Text testID="admin-done" style={{ fontSize: FS.sm, color: t.text }}>{done}</Text> : null}

      <Section title="Zugang" testID="gcal-access">
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <StatusPill label={s.enabled ? 'eingeschaltet' : s.configured ? 'eingerichtet, aus' : 'nicht eingerichtet'} color={s.enabled ? t.going : t.muted} />
          {s.client_email ? <Text testID="gcal-client-email" style={{ fontSize: FS.sm, color: t.text }}>{s.client_email}</Text> : null}
        </View>
        <TextField
          testID="gcal-key"
          label={s.configured ? 'Neuen Schlüssel hinterlegen (JSON)' : 'Schlüssel des Service Accounts (JSON)'}
          help="Inhalt der JSON-Datei aus der Google Cloud Console. Er wird verschlüsselt gespeichert und nie wieder angezeigt."
          value={key}
          onChangeText={setKey}
          multiline
          autoCapitalize="none"
        />
        <Button
          testID="gcal-key-save"
          kind="secondary"
          label="Schlüssel speichern"
          disabled={busy || !key.trim()}
          onPress={() => void send('PUT', '', { service_account: key.trim() }, 'Schlüssel gespeichert.').then((ok) => ok && setKey(''))}
        />
        <SwitchRow
          testID="gcal-enabled"
          label="Abgleich eingeschaltet"
          help={s.configured ? 'Änderungen gehen binnen einer Minute an Google.' : 'Erst einen Schlüssel hinterlegen.'}
          value={s.enabled}
          onChange={(v) =>
            !v && s.mapped > 0 ? setAsk('off') : void send('PUT', '', { enabled: v }, v ? 'Abgleich eingeschaltet.' : 'Abgleich ausgeschaltet.')
          }
        />
        {ask ? (
          <View testID="gcal-ask" style={{ gap: 8 }}>
            <Text style={{ fontSize: FS.sm, color: t.text }}>
              {n(s.mapped)} {s.mapped === 1 ? 'steht' : 'stehen'} in Google. Sollen sie dort gelöscht werden? Sonst bleiben sie stehen und werden nicht mehr aktualisiert.
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button
                testID="gcal-purge-confirm"
                kind="secondary"
                color={t.danger}
                label="Ausschalten und aus Google entfernen"
                disabled={busy}
                onPress={() => void send('POST', '/purge', {}, `Ausgeschaltet; die ${E.other} werden aus Google entfernt.`).then(() => setAsk(null))}
              />
              {ask === 'off' ? (
                <Button
                  testID="gcal-off-keep"
                  kind="secondary"
                  label="Nur ausschalten"
                  disabled={busy}
                  onPress={() => void send('PUT', '', { enabled: false }, 'Abgleich ausgeschaltet.').then(() => setAsk(null))}
                />
              ) : null}
              <Button testID="gcal-ask-cancel" kind="ghost" label="Abbrechen" onPress={() => setAsk(null)} />
            </View>
          </View>
        ) : null}
        <Text testID="gcal-state" style={{ fontSize: FS.sm, color: t.muted }}>
          Zuletzt abgeglichen: {when(s.last_sync_at)} · {n(s.mapped)} in Google · {s.queue} warten
        </Text>
        {s.purge_pending ? (
          <Text testID="gcal-purge-pending" style={{ fontSize: FS.sm, color: t.muted }}>
            Wird aus Google entfernt …
          </Text>
        ) : null}
        {s.last_error ? <Text testID="gcal-last-error" style={{ fontSize: FS.sm, color: t.danger }}>Letzter Fehler: {s.last_error}</Text> : null}
        <Button testID="gcal-resync" kind="ghost" label="Jetzt alles neu abgleichen" disabled={busy || !s.configured} onPress={() => void send('POST', '/resync', {}, 'Wird neu abgeglichen.')} />
        <Button
          testID="gcal-purge"
          kind="ghost"
          color={t.danger}
          label="Alles aus Google entfernen"
          disabled={busy || !s.configured || s.mapped === 0 || s.purge_pending}
          onPress={() => setAsk('purge')}
        />
      </Section>

      <Section title="Kalender" testID="gcal-calendars">
        <TextField
          testID="gcal-default"
          label="Gemeinsamer Kalender"
          help={`Kalender-ID, z. B. …@group.calendar.google.com. Nur für ${E.other} an den Verein; leer lassen, um sie nicht zu übertragen.`}
          value={defaultValue}
          onChangeText={setDefaultCal}
          autoCapitalize="none"
          keyboardType="email-address"
          inputMode="email"
          autoCorrect={false}
        />
        <Button
          testID="gcal-default-save"
          kind="secondary"
          label="Speichern"
          disabled={busy || defaultValue === (s.default_calendar_id ?? '')}
          onPress={() => void send('PUT', '', { default_calendar_id: defaultValue.trim() }, 'Gemeinsamer Kalender gespeichert.').then(() => setDefaultCal(null))}
        />
        {s.targets.length ? (
          <Group>
            {s.targets.map((x) => (
              <ListRow
                key={x.id}
                testID={`gcal-target-${x.ref_id}`}
                chevron={false}
                title={`${x.kind === 'department' ? D.one : g.one} ${x.name}`}
                subtitle={x.calendar_id}
                trailing={<ConfirmButton testID={`gcal-target-remove-${x.ref_id}`} label="Entfernen" confirm="Zuordnung entfernen" disabled={busy} onPress={() => void send('DELETE', `/targets/${x.id}`, undefined, 'Zuordnung entfernt.')} />}
              />
            ))}
          </Group>
        ) : null}
        <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>Eigener Kalender für {D.a.acc} oder {g.a.acc}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {s.departments.map((d) => (
            <Chip key={d.id} testID={`gcal-pick-department-${d.id}`} label={d.name} selected={pick?.id === d.id} onPress={() => setPick({ kind: 'department', id: d.id })} />
          ))}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {s.rudel.map((r) => (
            <Chip key={r.id} testID={`gcal-pick-rudel-${r.id}`} label={r.name} selected={pick?.id === r.id} onPress={() => setPick({ kind: 'rudel', id: r.id })} />
          ))}
        </View>
        <TextField testID="gcal-target-calendar" label="Kalender-ID" value={cal} onChangeText={setCal} autoCapitalize="none" keyboardType="email-address" inputMode="email" autoCorrect={false} />
        <Button
          testID="gcal-target-add"
          kind="secondary"
          label="Zuordnen"
          disabled={busy || !pick || cal.trim().length < 3}
          onPress={() =>
            void send(
              'POST',
              '/targets',
              { [pick!.kind === 'rudel' ? 'rudel_id' : 'department_id']: pick!.id, calendar_id: cal.trim() },
              'Kalender zugeordnet.',
            ).then((ok) => {
              if (ok) {
                setPick(null);
                setCal('');
              }
            })
          }
        />
      </Section>
    </View>
  );
}
