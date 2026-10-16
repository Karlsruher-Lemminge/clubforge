/**
 * Verwaltung › Mitgliederquelle (F-ADM-03/04, SPEC.md § 8.2): Quelle wählen und einrichten (keine, CSV, easyVerein),
 * Probelauf mit Vorschau, Abgleich, Bericht und Konflikte. Nur Vereins-Admins, nur online über REST (der Server prüft
 * das Recht; die Daten gehen nie an Geräte). Ausgeführt werden Läufe im Worker; die Seite fragt den Stand ab.
 * Web zuerst (SPEC-v2 B6), auf dem Handy benutzbar. Erreichbar über Verwaltung › Mitgliederquelle und das Profil.
 */
import {
  CHANGE_FIELD,
  CHANGE_OP,
  CONFLICT_KIND,
  fmtDay,
  fmtReportValue,
  fmtTime,
  LOGIN_REJECTION,
  RUN_STATUS,
  runSummary,
  type SourceConfig,
  type SourceKind,
  type SourceState,
  type SyncConflict,
  type SyncRun,
} from '@clubforge/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useIsClubAdmin, useMemberSearch } from '../../src/data';
import { errorText } from '../../src/online';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, Chip, DetailScreen, EmptyState, Group, ListRow, Loading, Section, Segmented, StatusPill, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const BASE = '/api/v1/admin/member-source';
const when = (iso: string | null) => (iso ? `${fmtDay(iso)}, ${fmtTime(iso)} Uhr` : '–');

/** Datei wählen (nur Web); auf dem Handy bleibt das Einfügen ins Textfeld. */
function pickFile(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv,text/plain';
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      void f.text().then(resolve);
    };
    input.click();
  });
}

function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export default function MemberSourceAdmin() {
  const t = useTheme();
  const g = useTerms();
  const { member: M, department: D } = useAllTerms();
  const { auth } = useSession();
  const admin = useIsClubAdmin();
  const [state, setState] = useState<SourceState | null>(null);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Formular der Quelle
  const [kind, setKind] = useState<SourceKind>('none');
  const [token, setToken] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [mapping, setMapping] = useState<[string, string][]>([]);
  const [provision, setProvision] = useState(false);
  const [invite, setInvite] = useState(false);
  const [csv, setCsv] = useState('');
  const [openRun, setOpenRun] = useState<SyncRun | null>(null);
  const [confirm, setConfirm] = useState(false);
  const polling = useRef<string | null>(null);

  const load = useCallback(async () => {
    const [s, c] = await Promise.all([auth.apiGet<SourceState>(BASE), auth.apiGet<{ conflicts: SyncConflict[] }>(`${BASE}/conflicts`)]);
    setState(s);
    setConflicts(c.conflicts);
    return s;
  }, [auth]);

  const reset = useCallback((s: SourceState) => {
    setKind(s.kind);
    setWorkspace(s.config.workspace_field ?? '');
    setMapping(Object.entries(s.config.departments ?? {}));
    setProvision(!!s.config.provision_zitadel);
    setInvite(!!s.config.invite_new);
    setToken('');
  }, []);

  useEffect(() => {
    if (admin) void load().then(reset).catch((e) => setError(errorText(e)));
  }, [admin, load, reset]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await fn();
      if (ok) setDone(ok);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const showRun = async (id: string) => setOpenRun(await auth.apiGet<SyncRun>(`${BASE}/runs/${id}`));

  /** Lauf anlegen und abfragen, bis der Worker fertig ist. */
  const start = (body: Record<string, unknown>, label: string) =>
    act(async () => {
      const { id } = await auth.apiSend<{ id: string }>('POST', `${BASE}/runs`, body);
      polling.current = id;
      setConfirm(false);
      setDone(`${label} gestartet …`);
      for (let i = 0; i < 600 && polling.current === id; i++) {
        const r = await auth.apiGet<SyncRun>(`${BASE}/runs/${id}`);
        if (r.status !== 'queued' && r.status !== 'running') {
          setOpenRun(r);
          setDone(`${label}: ${RUN_STATUS[r.status]}`);
          break;
        }
        await new Promise((res) => setTimeout(res, 1000));
      }
      await load();
    });

  const save = () =>
    act(async () => {
      const config: SourceConfig = {
        departments: Object.fromEntries(mapping.filter(([k, v]) => k.trim() && v)),
        workspace_field: workspace.trim() || null,
        provision_zitadel: provision,
        invite_new: provision && invite,
      };
      if (state?.config.easyverein_url) config.easyverein_url = state.config.easyverein_url;
      const s = await auth.apiSend<SourceState>('PUT', BASE, { kind, config, ...(token.trim() ? { token: token.trim() } : {}) });
      setState(s);
      reset(s);
    }, 'Gespeichert. Vor dem nächsten Abgleich ist ein Probelauf nötig.');

  if (!admin)
    return (
      <DetailScreen testID="member-source-admin" title="Mitgliederquelle" back="/admin">
        <EmptyState>Diese Seite ist nur für Vereins-Admins.</EmptyState>
      </DetailScreen>
    );

  if (!state)
    return (
      <DetailScreen testID="member-source-admin" title="Mitgliederquelle" back="/admin">
        {error ? <Text testID="ms-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : <Loading />}
      </DetailScreen>
    );

  const latestDry = state.runs.find((r) => r.can_apply);
  const stats = openRun?.stats;
  const mustConfirm = !!(openRun && openRun.dry_run && stats?.would_abort);

  return (
    <DetailScreen
      testID="member-source-admin"
      title="Mitgliederquelle"
      subtitle={`Woher die ${M.other} kommen: Name, Status, Adressen und ${D.other} pflegt die Quelle, nicht die App.`}
      back="/admin"
    >
      <View style={{ maxWidth: 820, gap: 20 }}>
        {error ? <Text testID="ms-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
        {done ? <Text testID="ms-done" style={{ fontSize: FS.sm, color: t.text }}>{done}</Text> : null}

        <Section title="Quelle" testID="ms-source">
          <Segmented
            value={kind}
            onChange={setKind}
            options={[
              { key: 'none', label: 'Keine', testID: 'ms-kind-none' },
              { key: 'csv', label: 'CSV-Datei', testID: 'ms-kind-csv' },
              { key: 'easyverein', label: 'easyVerein', testID: 'ms-kind-easyverein' },
            ]}
          />
          <Text style={{ fontSize: FS.sm, color: t.muted }}>
            {kind === 'none'
              ? `${M.other} kommen nur über die Verwaltung (Einladung oder durch die Technik).`
              : kind === 'csv'
                ? `Die Datei enthält alle ${M.other}. Wer fehlt, wird deaktiviert; mehr als 5 % nur nach Bestätigung.`
                : 'Stündlicher Abgleich mit easyVerein. Das Token erneuert der Server selbst, bevor es abläuft.'}
          </Text>
          {kind === 'easyverein' ? (
            <>
              <TextField
                testID="ms-token"
                label="API-Token"
                help={
                  state.has_token
                    ? `Gespeichert seit ${when(state.token_set_at)}; leer lassen, um es zu behalten.`
                    : // ohne Token (noch nie gesetzt oder mit einer neuen easyVerein-Adresse verworfen) geht kein Abgleich
                      'Kein Token gespeichert, ein neues ist nötig (auch nach einer neuen easyVerein-Adresse). In easyVerein unter Einstellungen › API erzeugen.'
                }
                value={token}
                onChangeText={setToken}
                secureTextEntry
                autoCapitalize="none"
              />
              <TextField testID="ms-workspace" label="Zusatzfeld mit Workspace-Adresse (optional)" value={workspace} onChangeText={setWorkspace} maxLength={200} />
            </>
          ) : null}
          {kind !== 'none' ? (
            <>
              <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{D.other}</Text>
              <Text style={{ fontSize: FS.sm, color: t.muted }}>Gruppe bzw. Abteilung in der Quelle (Name oder Kürzel) → {D.one} im Verein. {g.other} {D.the.gen} folgen automatisch.</Text>
              {mapping.map(([key, dept], i) => (
                <View key={i} style={{ gap: 6 }}>
                  <TextField
                    testID={`ms-map-key-${i}`}
                    label={`Gruppe ${i + 1}`}
                    value={key}
                    onChangeText={(v) => setMapping(mapping.map((m, j) => (j === i ? [v, m[1]] : m)))}
                    maxLength={200}
                  />
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {state.departments.map((d) => (
                      <Chip key={d.id} label={d.name} selected={dept === d.id} onPress={() => setMapping(mapping.map((m, j) => (j === i ? [m[0], d.id] : m)))} />
                    ))}
                    <Chip label="Entfernen" onPress={() => setMapping(mapping.filter((_, j) => j !== i))} />
                  </View>
                </View>
              ))}
              <Button testID="ms-map-add" kind="secondary" label="Zuordnung hinzufügen" onPress={() => setMapping([...mapping, ['', '']])} />
              <SwitchRow
                testID="ms-provision"
                label="Anmeldung vorbereiten (Zitadel)"
                help={`Legt für jedes ${M.one} ein Konto mit der Adresse höchster Priorität an, sperrt es beim Austritt und entsperrt es beim Wiedereintritt.`}
                value={provision}
                onChange={setProvision}
              />
              {provision ? (
                <SwitchRow testID="ms-invite" label="Einladung per Mail an neue Konten" help="Link zum Einrichten von Passkey oder Passwort. Braucht SMTP in Zitadel." value={invite} onChange={setInvite} />
              ) : null}
            </>
          ) : null}
          <Button testID="ms-save" label="Speichern" disabled={busy} onPress={() => void save()} />
        </Section>

        {state.kind !== 'none' ? (
          <Section title="Abgleich" testID="ms-run">
            {state.kind === 'csv' ? (
              <>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {Platform.OS === 'web' ? (
                    <>
                      <Button testID="ms-csv-pick" kind="secondary" label="Datei wählen" onPress={() => void pickFile().then((c) => c !== null && setCsv(c))} />
                      <Button
                        testID="ms-csv-template"
                        kind="ghost"
                        label="Vorlage herunterladen"
                        onPress={() => void act(async () => {
                          const tpl = await auth.apiGet<{ filename: string; content: string }>(`${BASE}/csv-template`);
                          download(tpl.filename, tpl.content);
                        })}
                      />
                    </>
                  ) : null}
                </View>
                <TextField
                  testID="ms-csv"
                  label="Inhalt der CSV-Datei"
                  help="Spalten: externe_id; vorname; nachname; status; eintrittsjahr; email; email_2; abteilungen (mit | getrennt)"
                  value={csv}
                  onChangeText={setCsv}
                  multiline
                  autoCapitalize="none"
                />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button testID="ms-dry-run" label="Probelauf" disabled={busy || !csv.trim()} onPress={() => void start({ dry_run: true, csv }, 'Probelauf')} />
                  {latestDry ? (
                    <Button
                      testID="ms-apply"
                      kind="secondary"
                      label={`Probelauf vom ${when(latestDry.created_at)} übernehmen`}
                      disabled={busy || (latestDry.stats.would_abort && !(confirm && openRun?.id === latestDry.id))}
                      onPress={() =>
                        void start({ dry_run: false, from_run: latestDry.id, confirm_deactivations: confirm && openRun?.id === latestDry.id ? latestDry.stats.deactivated : null }, 'Übernahme')
                      }
                    />
                  ) : null}
                </View>
              </>
            ) : (
              <>
                <SwitchRow
                  testID="ms-enabled"
                  label="Stündlich abgleichen"
                  help={state.can_enable || state.enabled ? 'Läuft im Hintergrund; Konflikte und Fehler melden sich in der Glocke.' : 'Erst nach einem erfolgreichen Probelauf mit dieser Konfiguration.'}
                  value={state.enabled}
                  onChange={(v) => void act(async () => setState(await auth.apiSend<SourceState>('POST', `${BASE}/enable`, { enabled: v })))}
                />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button testID="ms-dry-run" label="Probelauf" disabled={busy || !state.has_token} onPress={() => void start({ dry_run: true }, 'Probelauf')} />
                  <Button
                    testID="ms-sync-now"
                    kind="secondary"
                    label="Jetzt abgleichen"
                    disabled={busy || !state.enabled}
                    onPress={() => void start({ dry_run: false, confirm_deactivations: confirm && openRun?.dry_run ? openRun.stats.deactivated : null }, 'Abgleich')}
                  />
                </View>
              </>
            )}
            {mustConfirm ? (
              <SwitchRow
                testID="ms-confirm"
                label={`Ich bestätige ${stats?.deactivated} Deaktivierungen`}
                help={`Löschschutz: Erlaubt sind ohne Bestätigung ${stats?.deactivate_limit} (5 % der ${stats?.active_before} aktiven ${M.other}).`}
                value={confirm}
                onChange={setConfirm}
              />
            ) : null}
          </Section>
        ) : null}

        {openRun ? <RunReport run={openRun} /> : null}

        {state.runs.length ? (
          <Section title="Letzte Läufe" testID="ms-runs">
            <Group>
              {state.runs.map((r) => (
                <ListRow
                  key={r.id}
                  testID={`ms-run-${r.id}`}
                  title={`${r.dry_run ? 'Probelauf' : r.trigger === 'schedule' ? 'Abgleich (stündlich)' : 'Abgleich'} · ${when(r.created_at)}`}
                  subtitle={r.error ?? runSummary(r.stats)}
                  trailing={<StatusPill label={RUN_STATUS[r.status]} color={r.status === 'ok' ? t.going : r.status === 'queued' || r.status === 'running' ? t.muted : t.danger} />}
                  onPress={() => void act(() => showRun(r.id))}
                />
              ))}
            </Group>
          </Section>
        ) : null}

        <Section title={`Konflikte${conflicts.length ? ` (${conflicts.length})` : ''}`} testID="ms-conflicts">
          {conflicts.length === 0 ? (
            <Text style={{ fontSize: FS.md, color: t.muted }}>Keine offenen Konflikte.</Text>
          ) : (
            conflicts.map((c) => <ConflictRow key={c.id} c={c} busy={busy} onResolve={(member, reason) => act(async () => {
              await auth.apiSend('POST', `${BASE}/conflicts/${c.id}/resolve`, { member_id: member, reason });
              await load();
            }, 'Zuordnung gespeichert.')} />)
          )}
        </Section>
      </View>
    </DetailScreen>
  );
}

function RunReport({ run }: { run: SyncRun }) {
  const t = useTheme();
  const D = useAllTerms().department;
  const s = run.stats;
  const rep = run.report ?? {};
  return (
    <Section title={`${run.dry_run ? 'Vorschau' : 'Bericht'} vom ${when(run.created_at)}`} testID="ms-report">
      <Text testID="ms-report-summary" style={{ fontSize: FS.md, color: t.text }}>
        {RUN_STATUS[run.status]}
        {s.records !== undefined ? ` · ${s.records} Datensätze · ${runSummary(s)}` : ''}
      </Text>
      {run.error ? <Text testID="ms-report-error" style={{ fontSize: FS.sm, color: t.danger }}>{run.error}</Text> : null}
      {s.would_abort && run.dry_run ? (
        <Text testID="ms-report-guard" style={{ fontSize: FS.sm, color: t.danger }}>
          Löschschutz: {s.deactivated} Deaktivierungen, erlaubt sind {s.deactivate_limit}. Übernehmen nur mit Bestätigung.
        </Text>
      ) : null}
      {rep.unmapped_groups?.length ? (
        <Text style={{ fontSize: FS.sm, color: t.muted }}>Ohne Zuordnung zu {D.a.dat}: {rep.unmapped_groups.join(', ')}</Text>
      ) : null}
      {rep.errors?.length ? (
        <Group>
          {rep.errors.slice(0, 50).map((e, i) => (
            <ListRow key={i} testID={`ms-report-err-${i}`} chevron={false} title={e.line ? `Zeile ${e.line}` : 'Fehler'} subtitle={e.error} />
          ))}
        </Group>
      ) : null}
      {(['deactivate', 'reactivate', 'new', 'update'] as const).map((op) => {
        const list = (rep.changes ?? []).filter((c) => c.op === op);
        if (!list.length) return null;
        return (
          <View key={op} style={{ gap: 6 }} testID={`ms-report-${op}`}>
            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>
              {CHANGE_OP[op]} ({list.length})
            </Text>
            <Group>
              {list.slice(0, 50).map((c) => (
                <ListRow
                  key={c.member_id}
                  chevron={false}
                  title={c.name}
                  subtitle={Object.entries(c.fields)
                    .filter(([k]) => k !== 'status')
                    .map(([k, [a, b]]) => `${CHANGE_FIELD[k] ?? k}: ${op === 'new' ? fmtReportValue(b) : `${fmtReportValue(a)} → ${fmtReportValue(b)}`}`)
                    .join(' · ')}
                  trailing={<StatusPill label={CHANGE_OP[op]} color={op === 'deactivate' ? t.danger : op === 'new' ? t.going : t.muted} />}
                />
              ))}
            </Group>
            {list.length > 50 ? <Text style={{ fontSize: FS.sm, color: t.muted }}>… und {list.length - 50} weitere</Text> : null}
          </View>
        );
      })}
      {rep.changes_truncated ? <Text style={{ fontSize: FS.sm, color: t.muted }}>Bericht gekürzt: {rep.changes_truncated} weitere Änderungen</Text> : null}
      {rep.provisioning ? (
        <Text style={{ fontSize: FS.sm, color: t.muted }}>
          Zitadel: {rep.provisioning.created} angelegt, {rep.provisioning.linked} verknüpft, {rep.provisioning.email_updated} Adressen geändert, {rep.provisioning.locked} gesperrt,{' '}
          {rep.provisioning.unlocked} entsperrt{rep.provisioning.errors.length ? `, ${rep.provisioning.errors.length} Fehler` : ''}
        </Text>
      ) : null}
    </Section>
  );
}

function ConflictRow({ c, busy, onResolve }: { c: SyncConflict; busy: boolean; onResolve: (member: string, reason: string) => Promise<void> }) {
  const t = useTheme();
  const M = useAllTerms().member;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [member, setMember] = useState<{ id: string; name: string } | null>(null);
  const [reason, setReason] = useState('');
  const { data: found } = useMemberSearch(search.trim());
  const detail = c.kind === 'login_rejected' ? `${c.email ?? 'ohne Adresse'}: ${LOGIN_REJECTION[c.detail ?? ''] ?? c.detail ?? ''}` : (c.detail ?? '');
  return (
    <View style={{ gap: 8, borderBottomWidth: 1, borderColor: t.border, paddingBottom: 12 }} testID={`ms-conflict-${c.id}`}>
      <ListRow
        chevron={false}
        title={CONFLICT_KIND[c.kind]}
        subtitle={`${detail}${c.members.length ? ` · ${c.members.map((m) => m.name).join(', ')}` : ''} · seit ${when(c.first_seen_at)}`}
        trailing={c.resolvable ? <Button testID={`ms-conflict-open-${c.id}`} kind="secondary" label="Zuordnen" onPress={() => setOpen(!open)} /> : undefined}
      />
      {open ? (
        <View style={{ gap: 8 }}>
          <TextField testID={`ms-conflict-search-${c.id}`} label={`${M.one} suchen`} value={search} onChangeText={setSearch} maxLength={80} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {(search.trim().length >= 2 ? found.slice(0, 8) : []).map((m) => (
              <Chip key={m.id} label={m.display_name} selected={member?.id === m.id} onPress={() => setMember({ id: m.id, name: m.display_name })} />
            ))}
          </View>
          <TextField testID={`ms-conflict-reason-${c.id}`} label="Begründung" help="Wird mit der Zuordnung protokolliert." value={reason} onChangeText={setReason} maxLength={300} />
          <Button
            testID={`ms-conflict-resolve-${c.id}`}
            label={member ? `Anmeldung ${member.name} zuordnen` : `${M.one} wählen`}
            disabled={busy || !member || reason.trim().length < 3}
            onPress={() => member && void onResolve(member.id, reason.trim())}
          />
        </View>
      ) : null}
    </View>
  );
}
