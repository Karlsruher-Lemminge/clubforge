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
  dateLocale,
  fmtDay,
  fmtTime,
  LOGIN_REJECTION,
  type Locale,
  RUN_STATUS,
  type SourceConfig,
  type SourceKind,
  type SourceState,
  type SyncConflict,
  type SyncRun,
  type SyncStats,
} from '@clubforge/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useIsClubAdmin, useMemberSearch } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, Chip, DetailScreen, EmptyState, Group, ListRow, Loading, Section, Segmented, StatusPill, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const BASE = '/api/v1/admin/member-source';

type Tr = ReturnType<typeof useI18n>['t'];

function whenUhr(iso: string | null, tr: Tr, locale: Locale): string {
  if (!iso) return '–';
  const dl = dateLocale(locale);
  return tr('admin.whenUhr', { day: fmtDay(iso, dl), time: fmtTime(iso, dl) });
}

function reportValue(v: unknown, tr: Tr): string {
  if (v === null || v === undefined || v === '') return '–';
  if (Array.isArray(v)) return v.length ? v.map((x) => reportValue(x, tr)).join(', ') : '–';
  if (v === 'active' || v === 'inactive') return tr(`admin.ms.value.${v}`);
  return String(v);
}

function summaryText(s: SyncStats, tr: Tr): string {
  const parts: string[] = [];
  const add = (n: number | undefined, key: 'new' | 'updated' | 'deactivated' | 'reactivated') => {
    if (n) parts.push(tr(`admin.ms.stat.${key}`, { count: n }));
  };
  add(s.new, 'new');
  add(s.updated, 'updated');
  add(s.deactivated, 'deactivated');
  add(s.reactivated, 'reactivated');
  if (s.conflicts) parts.push(tr('admin.ms.stat.conflicts', { count: s.conflicts }));
  if (!parts.length) return s.records === undefined ? '' : tr('admin.ms.stat.none');
  return parts.join(', ');
}

function runStatusLabel(status: SyncRun['status'], tr: Tr): string {
  return tr(`admin.ms.runStatus.${status}`, undefined, RUN_STATUS[status]);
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
        provision_zitadel: provision,
        invite_new: provision && invite,
      };
      if (state?.config.easyverein_url) config.easyverein_url = state.config.easyverein_url;
      const s = await auth.apiSend<SourceState>('PUT', BASE, { kind, config, ...(token.trim() ? { token: token.trim() } : {}) });
      setState(s);
      reset(s);
    }, tr('admin.ms.saved'));

  if (!admin)
    return (
      <DetailScreen testID="member-source-admin" title={tr('admin.ms.title')} back="/admin">
        <EmptyState>{tr('admin.adminsOnly')}</EmptyState>
      </DetailScreen>
    );

  if (!state)
    return (
      <DetailScreen testID="member-source-admin" title={tr('admin.ms.title')} back="/admin">
        {error ? <Text testID="ms-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : <Loading label={tr('common.loading')} />}
      </DetailScreen>
    );

  const latestDry = state.runs.find((r) => r.can_apply);
  const stats = openRun?.stats;
  const mustConfirm = !!(openRun && openRun.dry_run && stats?.would_abort);
  const dryLabel = tr('admin.ms.label.dry');
  const applyLabel = tr('admin.ms.label.apply');
  const syncLabel = tr('admin.ms.label.sync');

  return (
    <DetailScreen
      testID="member-source-admin"
      title={tr('admin.ms.title')}
      subtitle={tr('admin.ms.subtitle', { members: M.other, departments: D.other })}
      back="/admin"
    >
      <View style={{ maxWidth: 820, gap: 20 }}>
        {error ? <Text testID="ms-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
        {done ? <Text testID="ms-done" style={{ fontSize: FS.sm, color: t.text }}>{done}</Text> : null}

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

        {state.runs.length ? (
          <Section title={tr('admin.ms.runs')} testID="ms-runs">
            <Group>
              {state.runs.map((r) => (
                <ListRow
                  key={r.id}
                  testID={`ms-run-${r.id}`}
                  title={runTitle(r, tr, locale)}
                  subtitle={r.error ?? summaryText(r.stats, tr)}
                  trailing={<StatusPill label={runStatusLabel(r.status, tr)} color={r.status === 'ok' ? t.going : r.status === 'queued' || r.status === 'running' ? t.muted : t.danger} />}
                  onPress={() => void act(() => showRun(r.id))}
                />
              ))}
            </Group>
          </Section>
        ) : null}

        <Section title={conflicts.length ? tr('admin.ms.conflictsCount', { count: conflicts.length }) : tr('admin.ms.conflicts')} testID="ms-conflicts">
          {conflicts.length === 0 ? (
            <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.ms.noConflicts')}</Text>
          ) : (
            conflicts.map((c) => <ConflictRow key={c.id} c={c} busy={busy} onResolve={(member, reason) => act(async () => {
              await auth.apiSend('POST', `${BASE}/conflicts/${c.id}/resolve`, { member_id: member, reason });
              await load();
            }, tr('admin.ms.resolved'))} />)
          )}
        </Section>
      </View>
    </DetailScreen>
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
  const summary = s.records === undefined ? status : tr('admin.ms.summary', { status, records: s.records, summary: summaryText(s, tr) });
  const provisioning = rep.provisioning;
  return (
    <Section title={tr(run.dry_run ? 'admin.ms.preview' : 'admin.ms.report', { when: whenUhr(run.created_at, tr, locale) })} testID="ms-report">
      <Text testID="ms-report-summary" style={{ fontSize: FS.md, color: t.text }}>{summary}</Text>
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
        const opLabel = tr(`admin.ms.op.${op}`, undefined, CHANGE_OP[op]);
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
                    .map(([k, [a, b]]) => `${tr(`admin.ms.field.${k}`, undefined, CHANGE_FIELD[k] ?? k)}: ${op === 'new' ? reportValue(b, tr) : `${reportValue(a, tr)} → ${reportValue(b, tr)}`}`)
                    .join(' · ')}
                  trailing={<StatusPill label={opLabel} color={op === 'deactivate' ? t.danger : op === 'new' ? t.going : t.muted} />}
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
  if (detail === 'not_member' || detail === 'member_conflict') return tr(`admin.ms.rejection.${detail}`);
  return LOGIN_REJECTION[detail ?? ''] ?? detail ?? '';
}

function ConflictRow({ c, busy, onResolve }: { c: SyncConflict; busy: boolean; onResolve: (member: string, reason: string) => Promise<void> }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const M = useAllTerms().member;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [member, setMember] = useState<{ id: string; name: string } | null>(null);
  const [reason, setReason] = useState('');
  const { data: found } = useMemberSearch(search.trim());
  const detail = c.kind === 'login_rejected' ? `${c.email ?? tr('admin.ms.noEmail')}: ${rejectionText(c.detail, tr)}` : (c.detail ?? '');
  const names = c.members.map((m) => m.name).join(', ');
  const when = whenUhr(c.first_seen_at, tr, locale);
  const subtitle = names ? tr('admin.ms.sinceMembers', { detail, members: names, when }) : tr('admin.ms.since', { detail, when });
  return (
    <View style={{ gap: 8, borderBottomWidth: 1, borderColor: t.border, paddingBottom: 12 }} testID={`ms-conflict-${c.id}`}>
      <ListRow
        chevron={false}
        title={tr(`admin.ms.kindLabel.${c.kind}`, undefined, CONFLICT_KIND[c.kind])}
        subtitle={subtitle}
        trailing={c.resolvable ? <Button testID={`ms-conflict-open-${c.id}`} kind="secondary" label={tr('admin.ms.assign')} onPress={() => setOpen(!open)} /> : undefined}
      />
      {open ? (
        <View style={{ gap: 8 }}>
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
