/**
 * Verwaltung › Fehlerberichte (Entwurf Diagnose § 3.3): was Mitglieder über „Fehler melden“ geschickt haben, offen oder
 * erledigt. „Für GitHub kopieren“ lässt Person, Freitext und Adresse des Vereins weg. Nur Vereins-Admins, nur online.
 */
import { dateLocale, fmtDay, githubText, type ProblemReport, reportRows } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useIsClubAdmin } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Card, EmptyState, Loading, Segmented, Tag, Text } from '../../src/ui/kit';
import { copyText, ReportRows } from '../../src/ui/problem-report';
import { useTheme } from '../../src/ui/theme';

interface AdminReport {
  id: string;
  ref: string;
  name: string;
  note: string | null;
  data: Omit<ProblemReport, 'id' | 'note'>;
  status: 'open' | 'done';
  created_at: string;
}

export default function ProblemReports() {
  const { t: tr } = useI18n();
  const admin = useIsClubAdmin();
  const { auth } = useSession();
  const action = useAdminAction();
  const { wrap } = action;
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [rows, setRows] = useState<AdminReport[] | null>(null);

  const load = useCallback(async () => {
    const r = await wrap(() => auth.apiGet<{ reports: AdminReport[] }>(`/api/v1/admin/problem-reports?status=${filter}`));
    setRows(r?.reports ?? []);
  }, [auth, filter, wrap]);
  useEffect(() => {
    if (admin) void load();
  }, [admin, load]);

  const setStatus = async (r: AdminReport) => {
    const ok = await wrap(() => auth.apiSend('POST', `/api/v1/admin/problem-reports/${r.id}/status`, { status: r.status === 'open' ? 'done' : 'open' }));
    if (ok) await load();
  };
  return (
    <AdminPage testID="problem-reports-admin" title={tr('diag.admin.title')} action={action}>
      <Hint>{tr('diag.admin.subtitle')}</Hint>
      <Segmented
        value={filter}
        onChange={setFilter}
        options={[
          { key: 'open', label: tr('diag.admin.open'), testID: 'problem-reports-open' },
          { key: 'all', label: tr('diag.admin.all'), testID: 'problem-reports-all' },
        ]}
      />
      {rows === null ? (
        <Loading label={tr('common.loading')} />
      ) : !rows.length ? (
        <EmptyState>{tr(filter === 'open' ? 'diag.admin.empty_open' : 'diag.admin.empty_all')}</EmptyState>
      ) : (
        <View style={{ gap: 12 }}>
          {rows.map((r) => (
            <ReportCard key={r.id} r={r} busy={action.busy} onStatus={() => void setStatus(r)} />
          ))}
        </View>
      )}
    </AdminPage>
  );
}

function ReportCard({ r, busy, onStatus }: { r: AdminReport; busy: boolean; onStatus: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<'ok' | 'failed' | null>(null);
  const { app } = r.data;
  return (
    <Card testID={`problem-report-${r.ref}`} style={{ gap: 12 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <Text selectable style={{ flexGrow: 1, fontSize: FS.lg, fontWeight: '700', color: t.text }}>
          {r.ref}
        </Text>
        <Tag label={tr(r.status === 'open' ? 'diag.admin.status_open' : 'diag.admin.status_done')} tone={r.status === 'open' ? 'signal' : 'chip'} />
      </View>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>
        {tr('diag.admin.sent_by', { name: r.name, day: fmtDay(r.created_at, dateLocale(locale)) })} · {app.version} · {tr(`diag.platform.${app.platform}`, undefined, app.platform)}
        {app.os ? ` · ${app.os}` : ''}
      </Text>
      <Text testID={`problem-report-note-${r.ref}`} style={{ fontSize: FS.md, lineHeight: 23, color: r.note ? t.text : t.muted }}>
        {r.note ?? tr('diag.admin.no_note')}
      </Text>
      {open ? <View>{<ReportRows rows={reportRows(r.data as ProblemReport)} />}</View> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button testID={`problem-report-status-${r.ref}`} disabled={busy} kind={r.status === 'open' ? 'primary' : 'secondary'} label={tr(r.status === 'open' ? 'diag.admin.done' : 'diag.admin.reopen')} onPress={onStatus} />
        <Button testID={`problem-report-details-${r.ref}`} kind="secondary" label={tr(open ? 'diag.admin.hide' : 'diag.admin.details')} onPress={() => setOpen(!open)} />
        <Button
          testID={`problem-report-github-${r.ref}`}
          kind="secondary"
          label={copied === 'ok' ? tr('diag.admin.copied') : tr('diag.admin.github')}
          onPress={() => void copyText(githubText(r.id, r.data)).then(() => setCopied('ok'), () => setCopied('failed'))}
        />
      </View>
      <Hint>{copied === 'failed' ? tr('diag.copy_failed') : tr('diag.admin.github_hint')}</Hint>
    </Card>
  );
}
