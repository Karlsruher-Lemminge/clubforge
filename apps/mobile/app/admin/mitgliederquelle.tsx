/**
 * Verwaltung › Mitgliederquelle (F-ADM-03/04, SPEC.md § 8.2): Quelle wählen und einrichten (keine, CSV, easyVerein),
 * Probelauf mit Vorschau, Abgleich, Bericht und Konflikte. Nur Vereins-Admins, nur online über REST (der Server prüft
 * das Recht; die Daten gehen nie an Geräte). Ausgeführt werden Läufe im Worker; die Seite fragt den Stand ab.
 * Web zuerst (SPEC-v2 B6), auf dem Handy benutzbar. Erreichbar über Verwaltung › Mitgliederquelle und das Profil.
 */
import {
  dateLocale,
  emailFieldsFromText,
  fmtDay,
  fmtReportValue,
  fmtTime,
  identityFieldsFromText,
  type Locale,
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
import { useIsClubAdmin } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, BigNumber } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Chip, Group, ListRow, Loading, Section, Segmented, SwitchRow, Tag, Text, TextField } from '../../src/ui/kit';
import { accentText, CARD_RADIUS, useTheme } from '../../src/ui/theme';

const BASE = '/api/v1/admin/member-source';

type Tr = ReturnType<typeof useI18n>['t'];

function whenUhr(iso: string | null, tr: Tr, locale: Locale): string {
  if (!iso) return '–';
  const dl = dateLocale(locale);
  return tr('admin.whenUhr', { day: fmtDay(iso, dl), time: fmtTime(iso, dl) });
}

function runStatusLabel(status: SyncRun['status'], tr: Tr): string {
  return tr(`admin.ms.runStatus.${status}`);
}

function kindHelp(kind: SourceKind, members: string, tr: Tr): string {
  if (kind === 'none') return tr('admin.ms.kindHelp.none', { members });
  if (kind === 'csv') return tr('admin.ms.kindHelp.csv', { members });
  return tr('admin.ms.kindHelp.easy');
}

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
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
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
  const [emailFields, setEmailFields] = useState('');
  const [identityFields, setIdentityFields] = useState('');
  const [mapping, setMapping] = useState<[string, string][]>([]);
  const [provision, setProvision] = useState(false);
  const [invite, setInvite] = useState(false);
  const [every, setEvery] = useState<'1' | '6' | '24'>('24');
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
    setEmailFields((s.config.email_fields ?? []).map((f) => (f.source === 'other' ? f.field : `${f.field} = ${f.source}`)).join('\n'));
    setIdentityFields((s.config.identity_fields ?? []).map((f) => `${f.field} = ${f.provider}`).join('\n'));
    setMapping(Object.entries(s.config.departments ?? {}));
    setProvision(!!s.config.provision_zitadel);
    setInvite(!!s.config.invite_new);
    setEvery(String(s.config.interval_hours ?? 24) as '1' | '6' | '24');
    setToken('');
  }, []);

  useEffect(() => {
    if (admin) void load().then(reset).catch((e) => setError(errorText(e)));
  }, [admin, load, reset, errorText]);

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
      setDone(tr('admin.ms.started', { label }));
      for (let i = 0; i < 600 && polling.current === id; i++) {
        const r = await auth.apiGet<SyncRun>(`${BASE}/runs/${id}`);
        if (r.status !== 'queued' && r.status !== 'running') {
          setOpenRun(r);
          setDone(tr('admin.ms.finished', { label, status: runStatusLabel(r.status, tr) }));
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
        email_fields: emailFieldsFromText(emailFields),
        identity_fields: identityFieldsFromText(identityFields),
        provision_zitadel: provision,
        invite_new: provision && invite,
        interval_hours: Number(every) as 1 | 6 | 24,
      };
      if (state?.config.easyverein_url) config.easyverein_url = state.config.easyverein_url;
      const s = await auth.apiSend<SourceState>('PUT', BASE, { kind, config, ...(token.trim() ? { token: token.trim() } : {}) });
      setState(s);
      reset(s);
    }, tr('admin.ms.saved'));

  // AdminPage zeigt Personen ohne Recht nur den Hinweis; Fehler und Rückmeldung hat die Seite selbst (`ms-*`)
  if (!admin || !state)
    return (
      <AdminPage testID="member-source-admin" title={tr('admin.ms.title')}>
        {error ? <Text testID="ms-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : <Loading label={tr('common.loading')} />}
      </AdminPage>
    );

  const latestDry = state.runs.find((r) => r.can_apply);
  const stats = openRun?.stats;
  const mustConfirm = !!(openRun && openRun.dry_run && stats?.would_abort);
  const dryLabel = tr('admin.ms.label.dry');
  const applyLabel = tr('admin.ms.label.apply');
  const syncLabel = tr('admin.ms.label.sync');
  // Ablauf wie im Entwurf: Einrichten, Probelauf, Übernehmen und (nur easyVerein) regelmäßig; der Stand ergibt sich aus
  // den Läufen, nicht aus einem eigenen Merker
  const flow = [tr('admin.ms.flow.setup'), tr('admin.ms.flow.dry'), tr('admin.ms.flow.apply'), ...(state.kind === 'easyverein' ? [tr('admin.ms.flow.hourly')] : [])];
  const applied = state.runs.some((r) => !r.dry_run && r.status === 'ok');
  const step =
    state.kind === 'none' ? 0 : state.enabled ? flow.length : applied ? (state.kind === 'easyverein' ? 3 : flow.length) : state.runs.some((r) => r.dry_run && r.status === 'ok') ? 2 : 1;

  return (
    <AdminPage testID="member-source-admin" title={tr('admin.ms.title')} subtitle={tr('admin.ms.subtitle', { members: M.other, departments: D.other })}>
      <View style={{ gap: 24 }}>
        {error || done ? (
          <View accessibilityRole="alert" style={{ gap: 4 }}>
            {error ? <Text testID="ms-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
            {done ? <Text testID="ms-done" style={{ fontSize: FS.sm, color: t.text }}>{done}</Text> : null}
          </View>
        ) : null}

        <Flow steps={flow} current={step} />

        <Section title={tr('admin.ms.source')} testID="ms-source">
          <Segmented
            value={kind}
            onChange={setKind}
            options={[
              { key: 'none', label: tr('admin.ms.kind.none'), testID: 'ms-kind-none' },
              { key: 'csv', label: tr('admin.ms.kind.csv'), testID: 'ms-kind-csv' },
              { key: 'easyverein', label: tr('admin.ms.kind.easyverein'), testID: 'ms-kind-easyverein' },
            ]}
          />
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{kindHelp(kind, M.other, tr)}</Text>
          {kind === 'easyverein' ? (
            <>
              <TextField
                testID="ms-token"
                label={tr('admin.ms.token')}
                help={
                  state.has_token
                    ? tr('admin.ms.tokenKeep', { when: whenUhr(state.token_set_at, tr, locale) })
                    : // ohne Token (noch nie gesetzt oder mit einer neuen easyVerein-Adresse verworfen) geht kein Abgleich
                      tr('admin.ms.tokenMissing')
                }
                value={token}
                onChangeText={setToken}
                secureTextEntry
                autoCapitalize="none"
              />
              <TextField testID="ms-workspace" label={tr('admin.ms.workspace')} value={workspace} onChangeText={setWorkspace} maxLength={200} />
              <TextField testID="ms-email-fields" label={tr('admin.ms.emailFields')} help={tr('admin.ms.emailFieldsHelp')} value={emailFields} onChangeText={setEmailFields} multiline autoCapitalize="none" />
              <TextField testID="ms-identity-fields" label={tr('admin.ms.identityFields')} help={tr('admin.ms.identityFieldsHelp')} value={identityFields} onChangeText={setIdentityFields} multiline autoCapitalize="none" />
              <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('admin.ms.interval')}</Text>
              <Segmented
                value={every}
                onChange={setEvery}
                options={[
                  { key: '1', label: tr('admin.ms.interval1'), testID: 'ms-interval-1' },
                  { key: '6', label: tr('admin.ms.interval6'), testID: 'ms-interval-6' },
                  { key: '24', label: tr('admin.ms.interval24'), testID: 'ms-interval-24' },
                ]}
              />
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.ms.intervalHelp')}</Text>
            </>
          ) : null}
          {kind !== 'none' ? (
            <>
              <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{D.other}</Text>
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.ms.mapHint', { department: D.one, groups: g.other, deptGen: D.the.gen })}</Text>
              {mapping.map(([key, dept], i) => (
                <View key={i} style={{ gap: 6 }}>
                  <TextField
                    testID={`ms-map-key-${i}`}
                    label={tr('admin.ms.groupN', { n: i + 1 })}
                    value={key}
                    onChangeText={(v) => setMapping(mapping.map((m, j) => (j === i ? [v, m[1]] : m)))}
                    maxLength={200}
                  />
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {state.departments.map((d) => (
                      <Chip key={d.id} label={d.name} selected={dept === d.id} onPress={() => setMapping(mapping.map((m, j) => (j === i ? [m[0], d.id] : m)))} />
                    ))}
                    <Chip label={tr('admin.remove')} onPress={() => setMapping(mapping.filter((_, j) => j !== i))} />
                  </View>
                </View>
              ))}
              <Button testID="ms-map-add" kind="secondary" label={tr('admin.ms.mapAdd')} onPress={() => setMapping([...mapping, ['', '']])} />
              <SwitchRow
                testID="ms-provision"
                label={tr('admin.ms.provision')}
                help={tr('admin.ms.provisionHelp', { member: M.one })}
                value={provision}
                onChange={setProvision}
              />
              {provision ? (
                <SwitchRow testID="ms-invite" label={tr('admin.ms.invite')} help={tr('admin.ms.inviteHelp')} value={invite} onChange={setInvite} />
              ) : null}
            </>
          ) : null}
          <Button testID="ms-save" label={tr('common.save')} disabled={busy} onPress={() => void save()} />
        </Section>

        {state.kind !== 'none' ? (
          <Section title={tr('admin.ms.run')} testID="ms-run">
            {state.kind === 'csv' ? (
              <>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {Platform.OS === 'web' ? (
                    <>
                      <Button testID="ms-csv-pick" kind="secondary" label={tr('admin.ms.pick')} onPress={() => void pickFile().then((c) => c !== null && setCsv(c))} />
                      <Button
                        testID="ms-csv-template"
                        kind="ghost"
                        label={tr('admin.ms.template')}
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
                  label={tr('admin.ms.csv')}
                  help={tr('admin.ms.csvHelp')}
                  value={csv}
                  onChangeText={setCsv}
                  multiline
                  autoCapitalize="none"
                />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button testID="ms-dry-run" label={dryLabel} disabled={busy || !csv.trim()} onPress={() => void start({ dry_run: true, csv }, dryLabel)} />
                  {latestDry ? (
                    <Button
                      testID="ms-apply"
                      kind="secondary"
                      label={tr('admin.ms.apply', { when: whenUhr(latestDry.created_at, tr, locale) })}
                      disabled={busy || (latestDry.stats.would_abort && !(confirm && openRun?.id === latestDry.id))}
                      onPress={() =>
                        void start({ dry_run: false, from_run: latestDry.id, confirm_deactivations: confirm && openRun?.id === latestDry.id ? latestDry.stats.deactivated : null }, applyLabel)
                      }
                    />
                  ) : null}
                </View>
              </>
            ) : (
              <>
                <SwitchRow
                  testID="ms-enabled"
                  label={tr('admin.ms.hourly')}
                  help={state.can_enable || state.enabled ? tr('admin.ms.hourlyOn') : tr('admin.ms.hourlyOff')}
                  value={state.enabled}
                  onChange={(v) => void act(async () => setState(await auth.apiSend<SourceState>('POST', `${BASE}/enable`, { enabled: v })))}
                />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button testID="ms-dry-run" label={dryLabel} disabled={busy || !state.has_token} onPress={() => void start({ dry_run: true }, dryLabel)} />
                  <Button
                    testID="ms-sync-now"
                    kind="secondary"
                    label={tr('admin.ms.syncNow')}
                    disabled={busy || !state.enabled}
                    onPress={() => void start({ dry_run: false, confirm_deactivations: confirm && openRun?.dry_run ? openRun.stats.deactivated : null }, syncLabel)}
                  />
                </View>
              </>
            )}
            {mustConfirm ? (
              <SwitchRow
                testID="ms-confirm"
                label={tr('admin.ms.confirm', { count: stats?.deactivated ?? 0 })}
                help={tr('admin.ms.confirmHelp', { limit: stats?.deactivate_limit ?? 0, before: stats?.active_before ?? 0, members: M.other })}
                value={confirm}
                onChange={setConfirm}
              />
            ) : null}
          </Section>
        ) : null}

        {openRun ? <RunReport run={openRun} /> : null}

        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}>
          <View style={{ flexGrow: 1, flexBasis: 340, minWidth: 0 }}>
            <Section title={conflicts.length ? tr('admin.ms.conflictsCount', { count: conflicts.length }) : tr('admin.ms.conflicts')} testID="ms-conflicts">
              {conflicts.length === 0 ? (
                <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.ms.noConflicts')}</Text>
              ) : (
                <View style={{ gap: 10 }}>
                  {conflicts.map((c) => (
                    <ConflictRow
                      key={c.id}
                      c={c}
                      busy={busy}
                      onResolve={(member, reason) =>
                        act(async () => {
                          await auth.apiSend('POST', `${BASE}/conflicts/${c.id}/resolve`, { member_id: member, reason });
                          await load();
                        }, tr('admin.ms.resolved'))
                      }
                    />
                  ))}
                </View>
              )}
            </Section>
          </View>
          {state.runs.length ? (
            <View style={{ flexGrow: 1, flexBasis: 300, minWidth: 0 }}>
              <Section title={tr('admin.ms.runs')} testID="ms-runs">
                <Group>
                  {state.runs.map((r) => (
                    <ListRow
                      key={r.id}
                      testID={`ms-run-${r.id}`}
                      title={runTitle(r, tr, locale)}
                      subtitle={r.error ?? runSummary(r.stats, locale)}
                      trailing={<Tag tone={r.status === 'ok' ? 'chip' : r.status === 'queued' || r.status === 'running' ? 'outline' : 'signal'} label={runStatusLabel(r.status, tr)} />}
                      onPress={() => void act(() => showRun(r.id))}
                    />
                  ))}
                </Group>
              </Section>
            </View>
          ) : null}
        </View>
      </View>
    </AdminPage>
  );
}

function runTitle(r: SyncRun, tr: Tr, locale: Locale): string {
  const when = whenUhr(r.created_at, tr, locale);
  if (r.dry_run) return tr('admin.ms.runTitle.dry', { when });
  if (r.trigger === 'schedule') return tr('admin.ms.runTitle.scheduled', { when });
  return tr('admin.ms.runTitle.manual', { when });
}

function RunReport({ run }: { run: SyncRun }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const D = useAllTerms().department;
  const s = run.stats;
  const rep = run.report ?? {};
  const status = runStatusLabel(run.status, tr);
  const summary = s.records === undefined ? status : tr('admin.ms.summary', { status, records: s.records, summary: runSummary(s, locale) });
  const provisioning = rep.provisioning;
  return (
    <Section title={tr(run.dry_run ? 'admin.ms.preview' : 'admin.ms.report', { when: whenUhr(run.created_at, tr, locale) })} testID="ms-report">
      <Text testID="ms-report-summary" style={{ fontSize: FS.md, color: t.text }}>{summary}</Text>
      {s.records !== undefined ? (
        <View testID="ms-report-stats" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {(
            [
              ['new', s.new, t.text],
              ['updated', s.updated, t.text],
              ['deactivated', s.deactivated, t.signal],
              ['reactivated', s.reactivated, t.muted],
              ['conflicts', s.conflicts, t.signal],
            ] as const
          ).map(([key, n, color]) => (
            <View key={key} style={{ flexGrow: 1, flexBasis: 110, gap: 2, padding: 12, borderRadius: CARD_RADIUS, backgroundColor: t.surface }}>
              <BigNumber value={n ?? 0} size={34} color={n ? color : t.muted} />
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(`admin.ms.statLabel.${key}`)}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {s.suppressed ? <Text testID="ms-report-suppressed" style={{ fontSize: FS.sm, color: t.muted }}>{tr('appAccount.admin.suppressed', { count: s.suppressed })}</Text> : null}
      {s.blocks_expired ? <Text testID="ms-report-blocks-expired" style={{ fontSize: FS.sm, color: t.muted }}>{tr('appAccount.admin.expired', { count: s.blocks_expired })}</Text> : null}
      {run.error ? <Text testID="ms-report-error" style={{ fontSize: FS.sm, color: t.danger }}>{run.error}</Text> : null}
      {s.would_abort && run.dry_run ? (
        <Text testID="ms-report-guard" style={{ fontSize: FS.sm, color: t.danger }}>
          {tr('admin.ms.guard', { deactivated: s.deactivated ?? 0, limit: s.deactivate_limit ?? 0 })}
        </Text>
      ) : null}
      {rep.unmapped_groups?.length ? (
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.ms.unmapped', { dept: D.a.dat, groups: rep.unmapped_groups.join(', ') })}</Text>
      ) : null}
      {rep.errors?.length ? (
        <Group>
          {rep.errors.slice(0, 50).map((e, i) => (
            <ListRow key={i} testID={`ms-report-err-${i}`} chevron={false} title={e.line ? tr('admin.ms.line', { line: e.line }) : tr('admin.ms.error')} subtitle={e.error} />
          ))}
        </Group>
      ) : null}
      {(['deactivate', 'reactivate', 'new', 'update'] as const).map((op) => {
        const list = (rep.changes ?? []).filter((c) => c.op === op);
        if (!list.length) return null;
        const opLabel = tr(`admin.ms.op.${op}`);
        return (
          <View key={op} style={{ gap: 6 }} testID={`ms-report-${op}`}>
            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>
              {opLabel} ({list.length})
            </Text>
            <Group>
              {list.slice(0, 50).map((c) => (
                <ListRow
                  key={c.member_id}
                  chevron={false}
                  title={c.name}
                  subtitle={Object.entries(c.fields)
                    .filter(([k]) => k !== 'status')
                    .map(([k, [a, b]]) => `${tr(`admin.ms.field.${k}`, undefined, k)}: ${op === 'new' ? fmtReportValue(b, locale) : `${fmtReportValue(a, locale)} → ${fmtReportValue(b, locale)}`}`)
                    .join(' · ')}
                  trailing={<Tag label={opLabel} tone={op === 'deactivate' ? 'signal' : op === 'new' ? 'chip' : 'muted'} />}
                />
              ))}
            </Group>
            {list.length > 50 ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.ms.more', { count: list.length - 50 })}</Text> : null}
          </View>
        );
      })}
      {rep.changes_truncated ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.ms.truncated', { count: rep.changes_truncated })}</Text> : null}
      {provisioning ? (
        <Text style={{ fontSize: FS.sm, color: t.muted }}>
          {provisioning.errors.length
            ? tr('admin.ms.provisioningErrors', {
                created: provisioning.created,
                linked: provisioning.linked,
                emailUpdated: provisioning.email_updated,
                locked: provisioning.locked,
                unlocked: provisioning.unlocked,
                errors: provisioning.errors.length,
              })
            : tr('admin.ms.provisioning', {
                created: provisioning.created,
                linked: provisioning.linked,
                emailUpdated: provisioning.email_updated,
                locked: provisioning.locked,
                unlocked: provisioning.unlocked,
              })}
        </Text>
      ) : null}
    </Section>
  );
}

function rejectionText(detail: string | null | undefined, tr: Tr): string {
  if (detail === 'not_member' || detail === 'member_conflict' || detail === 'identity_conflict') return tr(`admin.ms.rejection.${detail}`);
  return detail ?? '';
}

/** Suche für die Zuordnung über REST (Vereins-Admins): Wer sich noch nie angemeldet hat, ist mit
 * `members.hidden_until_login` nicht auf dem Gerät, gehört aber gerade hier zur Auswahl. */
function useAdminMemberSearch(q: string): { id: string; display_name: string }[] {
  const { auth } = useSession();
  const [found, setFound] = useState<{ id: string; display_name: string }[]>([]);
  useEffect(() => {
    if (q.length < 2) return setFound([]);
    let live = true;
    const h = setTimeout(() => {
      auth
        .apiGet<{ members: { id: string; display_name: string; status: string }[] }>(`/api/v1/admin/members?q=${encodeURIComponent(q)}&limit=8`)
        .then((r) => live && setFound(r.members.filter((m) => m.status === 'active')))
        .catch(() => live && setFound([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [q, auth]);
  return found;
}

function ConflictRow({ c, busy, onResolve }: { c: SyncConflict; busy: boolean; onResolve: (member: string, reason: string) => Promise<void> }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const M = useAllTerms().member;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  // Schon mit anderer Anmeldung verknüpft (#3): Das Mitglied steht fest, die Zuordnung ist vorgewählt
  const [member, setMember] = useState<{ id: string; name: string } | null>(
    c.detail === 'identity_conflict' && c.members.length === 1 ? { id: c.members[0].id, name: c.members[0].name } : null,
  );
  const [reason, setReason] = useState('');
  const found = useAdminMemberSearch(search.trim());
  const detail = c.kind === 'login_rejected' ? `${c.email ?? tr('admin.ms.noEmail')}: ${rejectionText(c.detail, tr)}` : (c.detail ?? '');
  const names = c.members.map((m) => m.name).join(', ');
  const when = whenUhr(c.first_seen_at, tr, locale);
  const subtitle = names ? tr('admin.ms.sinceMembers', { detail, members: names, when }) : tr('admin.ms.since', { detail, when });
  return (
    <View style={{ gap: 8, borderRadius: CARD_RADIUS, backgroundColor: t.surface, paddingBottom: open ? 14 : 0 }} testID={`ms-conflict-${c.id}`}>
      <ListRow
        chevron={false}
        title={tr(`admin.ms.kindLabel.${c.kind}`)}
        subtitle={subtitle}
        trailing={c.resolvable ? <Button testID={`ms-conflict-open-${c.id}`} kind="secondary" label={tr('admin.ms.assign')} onPress={() => setOpen(!open)} /> : undefined}
      />
      {open ? (
        <View style={{ gap: 8, paddingHorizontal: 14 }}>
          <TextField testID={`ms-conflict-search-${c.id}`} label={tr('admin.ms.searchMember', { member: M.one })} value={search} onChangeText={setSearch} maxLength={80} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {(search.trim().length >= 2 ? found.slice(0, 8) : []).map((m) => (
              <Chip key={m.id} label={m.display_name} selected={member?.id === m.id} onPress={() => setMember({ id: m.id, name: m.display_name })} />
            ))}
          </View>
          <TextField testID={`ms-conflict-reason-${c.id}`} label={tr('admin.ms.reason')} help={tr('admin.ms.reasonHelp')} value={reason} onChangeText={setReason} maxLength={300} />
          <Button
            testID={`ms-conflict-resolve-${c.id}`}
            label={member ? tr('admin.ms.assignNamed', { name: member.name }) : tr('admin.ms.choose', { member: M.one })}
            disabled={busy || !member || reason.trim().length < 3}
            onPress={() => member && void onResolve(member.id, reason.trim())}
          />
        </View>
      ) : null}
    </View>
  );
}

/** Ablauf der Einrichtung als Leiste (Entwurf: Balken je Schritt, der aktuelle in der Akzentfarbe). */
function Flow({ steps, current }: { steps: string[]; current: number }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View testID="ms-flow" accessibilityLabel={tr('admin.ms.flow.label')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {steps.map((label, i) => {
        const color = i === current ? accentText(t) : i < current ? t.text : t.faint;
        return (
          <View key={label} style={{ flexGrow: 1, flexBasis: 120, gap: 6 }} accessibilityState={{ selected: i === current }}>
            <View style={{ height: 4, borderRadius: 1, backgroundColor: i === current ? accentText(t) : i < current ? t.text : t.divider }} />
            <Text style={{ fontSize: FS.sm + 1, fontWeight: '700', color }}>{`${i + 1}  ${label}`}</Text>
          </View>
        );
      })}
    </View>
  );
}
