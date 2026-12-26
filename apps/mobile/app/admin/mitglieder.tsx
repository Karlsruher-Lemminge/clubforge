/**
 * Verwaltung › Mitglieder (F-ADM-05): Suche, Status (aus der Mitgliederverwaltung, nur lesbar), Rollen, Rudel, letzte
 * Anmeldung, Vereins-Admin, Sitzungen beenden und App sperren/entsperren (Sperre der Moderation, `cf_set_app_access`). Die Liste kommt nur online vom Server (E-Mail und Anmeldungen gehen
 * nicht in den Sync).
 */
import { cap, dateLocale, fmtDay, fmtTime } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useMe, useSession } from '../../src/session';
import { AdminPage, Hint, SingleAdminWarning, TableHead, useAdminAction, useAdminWide } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Avatar, Button, Chip, SwitchRow, Tag, Text, TextField } from '../../src/ui/kit';
import { CARD_RADIUS, focusRing, useTheme } from '../../src/ui/theme';

interface AdminMember {
  id: string;
  display_name: string;
  email: string | null;
  status: string;
  is_club_admin: boolean;
  role_ids: string[];
  rudel: string[];
  last_login_at: string | null;
  /** erste Anmeldung; ohne und mit `members.hidden_until_login` ist die Person für andere unsichtbar (`listed`) */
  first_login_at: string | null;
  listed: boolean;
  sessions: number;
  /** Gültige Keys für Programme; fehlt bei älteren Servern */
  keys?: number;
  /** Verbundene Assistenten; fehlt bei älteren Servern */
  assistants?: number;
  /** Selbst verknüpfte Anmeldewege; ohne `own_identities_removable` käme die Person ohne sie nicht mehr hinein. Fehlt bei älteren Servern */
  own_identities?: { label: string; created_at: string }[];
  own_identities_removable?: boolean;
  app_blocked_at: string | null;
  app_blocked_reason: string | null;
  /** App-Konto selbst gelöscht, Bedenkzeit läuft */
  app_deletion_at: string | null;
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
  const [never, setNever] = useState(false);
  const [list, setList] = useState<{ total: number; active_admins: number; members: AdminMember[] } | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [ending, setEnding] = useState<{ id: string; unlink: boolean } | null>(null);
  const dl = dateLocale(locale);

  const load = useCallback(
    (query: string) => void a.wrap(() => auth.apiGet<{ total: number; active_admins: number; members: AdminMember[] }>(`/api/v1/admin/members?q=${encodeURIComponent(query)}&limit=50${never ? '&never=true' : ''}`)).then((r) => r && setList(r)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [auth, never],
  );
  useEffect(() => {
    const h = setTimeout(() => load(q), 250);
    return () => clearTimeout(h);
  }, [q, load]);

  // nach einer Aktion still neu laden: die Rückmeldung der Aktion bleibt stehen
  const after = (ok: unknown) => {
    if (ok)
      void auth
        .apiGet<{ total: number; active_admins: number; members: AdminMember[] }>(`/api/v1/admin/members?q=${encodeURIComponent(q)}&limit=50${never ? '&never=true' : ''}`)
        .then(setList)
        .catch(() => undefined);
  };

  const wide = useAdminWide(820);
  const roleName = new Map(roles.map((r) => [r.id, r.name]));

  return (
    <AdminPage testID="admin-members" title={cap(terms.member.other)} subtitle={tr('admin.members.subtitle')} action={a}>
      <SingleAdminWarning activeAdmins={list?.active_admins} />
      <View style={{ gap: 8 }}>
        <TextField testID="member-search" label={tr('admin.members.search')} value={q} onChangeText={setQ} placeholder={tr('admin.members.searchPlaceholder')} autoCapitalize="none" />
        <View style={{ flexDirection: 'row' }}>
          <Chip testID="member-never" label={tr('admin.members.neverFilter')} selected={never} onPress={() => setNever(!never)} />
        </View>
        {list ? (
          <Hint>
            {list.total > list.members.length
              ? tr('admin.members.hitsMore', { total: list.total, shown: list.members.length })
              : tr('admin.members.hits', { total: list.total })}
          </Hint>
        ) : null}
      </View>
      {list?.members.length ? (
        <View style={{ borderRadius: CARD_RADIUS, overflow: 'hidden', backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider }}>
          {wide ? (
            <TableHead
              cols={[
                { label: tr('admin.name'), flex: 2.4 },
                { label: tr('admin.members.statusTitle'), width: 120 },
                { label: tr('admin.members.roles'), flex: 1.4 },
                { label: tr('admin.members.lastLoginTitle'), width: 150 },
              ]}
            />
          ) : null}
          {list?.members.map((m, i) => {
            // Sitzungen verfallen; „noch nie“ entscheidet die erste Anmeldung
            const seen = m.last_login_at ?? m.first_login_at;
            const login = seen ? tr('admin.members.lastLogin', { day: fmtDay(seen, dl), time: fmtTime(seen, dl) }) : tr('admin.members.never');
            const status = memberStatus(m.status, tr);
            return (
              <View key={m.id} testID={`member-${m.id}`} style={[{ borderTopWidth: wide || i > 0 ? 1 : 0, borderTopColor: t.divider }, open === m.id && { backgroundColor: t.surface2 }]}>
                <Pressable
                  onPress={() => setOpen(open === m.id ? null : m.id)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: open === m.id }} aria-expanded={open === m.id}
                  style={(st) => [
                    { flexDirection: 'row', flexWrap: wide ? 'nowrap' : 'wrap', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14, minHeight: 56, opacity: st.pressed ? 0.8 : 1 },
                    (st as { focused?: boolean }).focused ? focusRing(t) : null,
                  ]}
                >
                  <View style={{ flex: wide ? 2.4 : 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <Avatar id={m.id} name={m.display_name} size={36} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{m.display_name}</Text>
                      <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>{(wide ? [m.email] : [m.email, login]).filter(Boolean).join(' · ') || tr('admin.ms.noEmail')}</Text>
                    </View>
                  </View>
                  <View style={{ width: wide ? 120 : undefined, flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {m.app_blocked_at ? (
                      <Tag tone="signal" label={tr('admin.members.blocked')} />
                    ) : (
                      <Tag tone={m.status === 'active' ? 'chip' : 'muted'} label={status} />
                    )}
                    {m.is_club_admin ? <Tag tone="outline" label={tr('admin.members.clubAdmin')} /> : null}
                    {m.app_deletion_at ? <Tag tone="muted" label={tr('appAccount.admin.pending')} /> : null}
                    {m.status === 'active' && !m.listed && !m.app_deletion_at ? <Tag tone="muted" label={tr('admin.members.hidden')} /> : null}
                  </View>
                  {wide ? (
                    <>
                      <Text style={{ flex: 1.4, fontSize: FS.sm, color: m.role_ids.length ? t.text : t.muted }}>
                        {m.role_ids.map((id) => roleName.get(id)).filter(Boolean).join(', ') || tr('admin.members.noRoles')}
                      </Text>
                      <Text style={{ width: 150, fontSize: FS.sm, color: t.muted, fontVariant: ['tabular-nums'] }}>{login}</Text>
                    </>
                  ) : null}
                </Pressable>
                {open === m.id ? (
                  <View style={{ gap: 12, paddingHorizontal: 14, paddingBottom: 16, paddingTop: 4 }}>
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
                      <Text style={{ fontSize: FS.sm, color: t.muted }}>{[tr('admin.members.sessions', { count: m.sessions }), m.keys ? tr('admin.members.keys', { count: m.keys }) : '', m.assistants ? tr('admin.members.assistants', { count: m.assistants }) : ''].filter(Boolean).join(' · ')}</Text>
                      {ending?.id === m.id ? null : (
                        <Button
                          testID="member-end-sessions"
                          kind="ghost"
                          color={t.danger}
                          label={tr('admin.members.endSessions')}
                          disabled={!(m.sessions || m.keys || m.assistants || m.own_identities?.length) || a.busy}
                          onPress={() => setEnding({ id: m.id, unlink: false })}
                        />
                      )}
                    </View>
                    {ending?.id === m.id ? (
                      <View testID="member-end-confirm" style={{ gap: 8, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
                        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.members.endTitle')}</Text>
                        <Text style={{ fontSize: FS.sm, color: t.muted }}>
                          {[tr('admin.members.endBody'), m.keys ? tr('admin.members.endKeys', { count: m.keys }) : '', m.assistants ? tr('admin.members.endAssistants', { count: m.assistants }) : '', tr('admin.members.endCalendar')].filter(Boolean).join(' ')}
                        </Text>
                        {m.own_identities?.length ? (
                          <>
                            <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('admin.members.ownIdentities', { count: m.own_identities.length })}</Text>
                            {m.own_identities.map((x) => (
                              <Text key={`${x.label}${x.created_at}`} style={{ fontSize: FS.sm, color: t.muted }}>
                                {tr('admin.members.ownIdentityLine', { label: x.label, day: fmtDay(x.created_at, dl) })}
                              </Text>
                            ))}
                            <SwitchRow
                              testID="member-end-unlink"
                              label={tr('admin.members.unlinkOwn')}
                              help={m.own_identities_removable ? tr('admin.members.unlinkOwnHelp') : tr('admin.members.unlinkOwnLast')}
                              value={ending.unlink}
                              disabled={!m.own_identities_removable}
                              onChange={(v) => setEnding({ id: m.id, unlink: v })}
                            />
                          </>
                        ) : null}
                        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                          <Button
                            testID="member-end-yes"
                            kind="danger"
                            label={tr('admin.members.endSessions')}
                            disabled={a.busy}
                            onPress={() =>
                              void a.run('member.end_sessions', { member_id: m.id, unlink_identities: ending.unlink }, ending.unlink ? tr('admin.members.sessionsEndedUnlinked') : tr('admin.members.sessionsEnded')).then((r) => {
                                if (r) setEnding(null);
                                after(r);
                              })
                            }
                          />
                          <Button testID="member-end-cancel" kind="ghost" label={tr('common.cancel')} onPress={() => setEnding(null)} />
                        </View>
                      </View>
                    ) : null}
                    {m.id === me ? null : m.app_blocked_at || m.blocks.length ? (
                      <View testID="member-blocked" style={{ gap: 8, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.signal }}>
                        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.signal }}>
                          {m.app_blocked_at
                            ? m.app_blocked_reason
                              ? tr('admin.members.blockedSinceReason', { day: fmtDay(m.app_blocked_at, dl), reason: m.app_blocked_reason })
                              : tr('admin.members.blockedSince', { day: fmtDay(m.app_blocked_at, dl) })
                            : tr('admin.members.blockIdle')}
                        </Text>
                        {confirm === m.id ? (
                          <View testID="member-unblock-confirm" style={{ gap: 6, padding: 10, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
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
              </View>
            );
          })}
        </View>
      ) : null}
    </AdminPage>
  );
}
