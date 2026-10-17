/**
 * Verwaltung › Mitglieder (F-ADM-05): Suche, Status (aus der Mitgliederverwaltung, nur lesbar), Rollen, Rudel, letzte
 * Anmeldung, Vereins-Admin, Sitzungen beenden und App sperren/entsperren (Sperre der Moderation, `cf_set_app_access`). Die Liste kommt nur online vom Server (E-Mail und Anmeldungen gehen
 * nicht in den Sync).
 */
import { dateLocale, fmtDay, fmtTime } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useMe, useSession } from '../../src/session';
import { AdminPage, Hint, SingleAdminWarning, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Avatar, Button, Card, Chip, StatusPill, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

interface AdminMember {
  id: string;
  display_name: string;
  email: string | null;
  status: string;
  is_club_admin: boolean;
  role_ids: string[];
  rudel: string[];
  last_login_at: string | null;
  sessions: number;
  app_blocked_at: string | null;
  app_blocked_reason: string | null;
  /** offene Sperren (Maßnahme „block“), auch aus Meldungen */
  blocks: { id: string; reason: string; report_id: string | null; created_at: string }[];
}

type Tr = ReturnType<typeof useI18n>['t'];

/** Status aus der Mitgliederverwaltung (`member.status`). */
function memberStatus(status: string, tr: Tr): string {
  if (status === 'active' || status === 'inactive' || status === 'blocked') return tr(`admin.members.status.${status}`);
  return tr('admin.members.status.unknown');
}

export default function AdminMembers() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const me = useMe();
  const { auth } = useSession();
  const a = useAdminAction();
  const { data: roles } = useQuery<{ id: string; name: string }>('SELECT id, name FROM club_role ORDER BY name');
  const [q, setQ] = useState('');
  const [list, setList] = useState<{ total: number; active_admins: number; members: AdminMember[] } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const dl = dateLocale(locale);

  const load = useCallback(
    (query: string) => void a.wrap(() => auth.apiGet<{ total: number; active_admins: number; members: AdminMember[] }>(`/api/v1/admin/members?q=${encodeURIComponent(query)}&limit=50`)).then((r) => r && setList(r)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [auth],
  );
  useEffect(() => {
    const h = setTimeout(() => load(q), 250);
    return () => clearTimeout(h);
  }, [q, load]);

  // nach einer Aktion still neu laden: die Rückmeldung der Aktion bleibt stehen
  const after = (ok: unknown) => {
    if (ok)
      void auth
        .apiGet<{ total: number; active_admins: number; members: AdminMember[] }>(`/api/v1/admin/members?q=${encodeURIComponent(q)}&limit=50`)
        .then(setList)
        .catch(() => undefined);
  };

  return (
    <AdminPage testID="admin-members" title={terms.member.other} subtitle={tr('admin.members.subtitle')} action={a}>
      <SingleAdminWarning activeAdmins={list?.active_admins} />
      <TextField testID="member-search" label={tr('admin.members.search')} value={q} onChangeText={setQ} placeholder={tr('admin.members.searchPlaceholder')} autoCapitalize="none" />
      {list ? (
        <Hint>
          {list.total > list.members.length
            ? tr('admin.members.hitsMore', { total: list.total, shown: list.members.length })
            : tr('admin.members.hits', { total: list.total })}
        </Hint>
      ) : null}
      {list?.members.map((m) => {
        const login = m.last_login_at
          ? tr('admin.members.lastLogin', { day: fmtDay(m.last_login_at, dl), time: fmtTime(m.last_login_at, dl) })
          : tr('admin.members.never');
        const status = memberStatus(m.status, tr);
        return (
          <Card key={m.id} testID={`member-${m.id}`} onPress={() => setOpen(open === m.id ? null : m.id)}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <Avatar id={m.id} name={m.display_name} size={36} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{m.display_name}</Text>
                <Text style={{ fontSize: FS.sm, color: t.muted }}>{[m.email, login].filter(Boolean).join(' · ')}</Text>
              </View>
              {m.is_club_admin ? <StatusPill label="Admin" color={t.primary} /> : null}
              {m.app_blocked_at ? <StatusPill label={tr('admin.members.blocked')} color={t.danger} /> : null}
              {m.status !== 'active' ? <StatusPill label={status} color={t.muted} /> : null}
            </View>
            {open === m.id ? (
              <View style={{ gap: 10, marginTop: 8 }}>
                <Text style={{ fontSize: FS.sm, color: t.muted }}>
                  {tr('admin.members.statusLine', { status, groups: terms.group.other, rudel: m.rudel.join(', ') || '–' })}
                </Text>
                <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('admin.members.roles')}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {roles.map((r) => {
                    const has = m.role_ids.includes(r.id);
                    return (
                      <Chip
                        key={r.id}
                        testID={`member-role-${r.id}`}
                        label={r.name}
                        selected={has}
                        onPress={() => void a.run('member.set_roles', { member_id: m.id, role_ids: has ? m.role_ids.filter((x) => x !== r.id) : [...m.role_ids, r.id] }, tr('admin.members.rolesSaved')).then(after)}
                      />
                    );
                  })}
                </View>
                <SwitchRow
                  testID="member-admin"
                  label={tr('admin.members.clubAdmin')}
                  help={m.id === me ? tr('admin.members.youAdmin') : tr('admin.members.adminHelp')}
                  value={m.is_club_admin}
                  onChange={(v) => void a.run('member.set_club_admin', { member_id: m.id, admin: v }, v ? tr('admin.members.nowAdmin') : tr('admin.members.notAdmin')).then(after)}
                />
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.members.sessions', { count: m.sessions })}</Text>
                  <Button
                    testID="member-end-sessions"
                    kind="secondary"
                    label={tr('admin.members.endSessions')}
                    disabled={!m.sessions || a.busy}
                    onPress={() => void a.run<{ ended: number }>('member.end_sessions', { member_id: m.id }, tr('admin.members.sessionsEnded')).then(after)}
                  />
                </View>
                {m.id === me ? null : m.app_blocked_at || m.blocks.length ? (
                  <View testID="member-blocked" style={{ gap: 6 }}>
                    <Text style={{ fontSize: FS.sm, color: t.danger }}>
                      {m.app_blocked_at
                        ? m.app_blocked_reason
                          ? tr('admin.members.blockedSinceReason', { day: fmtDay(m.app_blocked_at, dl), reason: m.app_blocked_reason })
                          : tr('admin.members.blockedSince', { day: fmtDay(m.app_blocked_at, dl) })
                        : tr('admin.members.blockIdle')}
                    </Text>
                    {confirm === m.id ? (
                      <View testID="member-unblock-confirm" style={{ gap: 6, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: t.border }}>
                        <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>
                          {m.blocks.length === 1 ? tr('admin.members.liftOne') : tr('admin.members.liftMany', { count: m.blocks.length })}
                        </Text>
                        {m.blocks.map((b) => (
                          <Text key={b.id} style={{ fontSize: FS.sm, color: t.muted }}>
                            {b.report_id
                              ? tr('admin.members.blockLineReport', { day: fmtDay(b.created_at, dl), reason: b.reason })
                              : tr('admin.members.blockLine', { day: fmtDay(b.created_at, dl), reason: b.reason })}
                          </Text>
                        ))}
                        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                          <Button
                            testID="member-unblock-yes"
                            label={tr('admin.members.unblock')}
                            disabled={a.busy}
                            onPress={() =>
                              void a.run('member.set_app_access', { member_id: m.id, blocked: false }, tr('admin.members.unblocked')).then((r) => {
                                setConfirm(null);
                                after(r);
                              })
                            }
                          />
                          <Button kind="ghost" label={tr('common.cancel')} onPress={() => setConfirm(null)} />
                        </View>
                      </View>
                    ) : (
                      <View style={{ alignSelf: 'flex-start' }}>
                        <Button testID="member-unblock" kind="secondary" label={tr('admin.members.unblockDots')} disabled={a.busy} onPress={() => setConfirm(m.id)} />
                      </View>
                    )}
                  </View>
                ) : m.is_club_admin ? (
                  <Hint>{tr('admin.members.adminNoBlock')}</Hint>
                ) : (
                  <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                    <View style={{ flex: 1, minWidth: 220 }}>
                      <TextField testID="member-block-reason" label={tr('admin.members.blockReason')} value={reason} onChangeText={setReason} maxLength={300} />
                    </View>
                    <Button
                      testID="member-block"
                      kind="danger"
                      label={tr('admin.members.blockApp')}
                      disabled={!reason.trim() || a.busy}
                      onPress={() =>
                        void a.run('member.set_app_access', { member_id: m.id, blocked: true, reason: reason.trim() }, tr('admin.members.blockedDone')).then((r) => {
                          if (r) setReason('');
                          after(r);
                        })
                      }
                    />
                  </View>
                )}
              </View>
            ) : null}
          </Card>
        );
      })}
    </AdminPage>
  );
}
