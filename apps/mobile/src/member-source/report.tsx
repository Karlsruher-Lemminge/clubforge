/** Mitgliederquelle: Bericht eines Laufs, Konflikte und Dateien (Verwaltung › Mitgliederquelle). */
import { dateLocale, fmtDay, fmtReportValue, fmtTime, type Locale, runSummary, type SyncConflict, type SyncRun } from '@clubforge/core';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { BigNumber } from '../ui/admin';
import { FS } from '../ui/fonts';
import { Button, Chip, Group, ListRow, Section, Tag, Text, TextField } from '../ui/kit';
import { CARD_RADIUS, useTheme } from '../ui/theme';

export const BASE = '/api/v1/admin/member-source';

export type Tr = ReturnType<typeof useI18n>['t'];

export function whenUhr(iso: string | null, tr: Tr, locale: Locale): string {
  if (!iso) return '–';
  const dl = dateLocale(locale);
  return tr('admin.whenUhr', { day: fmtDay(iso, dl), time: fmtTime(iso, dl) });
}

export function runStatusLabel(status: SyncRun['status'], tr: Tr): string {
  return tr(`admin.ms.runStatus.${status}`);
}

/** Datei wählen (nur Web); auf dem Handy bleibt das Einfügen ins Textfeld. */
export function pickFile(): Promise<{ name: string; content: string } | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv,text/plain';
    input.onchange = () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      void f.text().then((content) => resolve({ name: f.name, content }));
    };
    input.click();
  });
}

export function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function runTitle(r: SyncRun, tr: Tr, locale: Locale): string {
  const when = whenUhr(r.created_at, tr, locale);
  if (r.dry_run) return tr('admin.ms.runTitle.dry', { when });
  if (r.trigger === 'service') return tr('admin.ms.runTitle.delivered', { when });
  if (r.trigger === 'schedule') return tr('admin.ms.runTitle.scheduled', { when });
  return tr('admin.ms.runTitle.manual', { when });
}

export function RunReport({ run }: { run: SyncRun }) {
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

export function ConflictRow({ c, busy, onResolve }: { c: SyncConflict; busy: boolean; onResolve: (member: string, reason: string) => Promise<void> }) {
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
