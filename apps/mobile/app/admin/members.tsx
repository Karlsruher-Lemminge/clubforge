/**
 * Verwaltung › Mitglieder (F-ADM-05): Suche, Status (aus der Mitgliederverwaltung, nur lesbar), Rollen, Rudel, letzte
 * Anmeldung, mehrere Personen in einem Schritt in eine Gruppe holen (`rudel.add_members`), Vereins-Admin, Sitzungen beenden und App sperren/entsperren (Sperre der Moderation, `cf_set_app_access`). Die Liste kommt nur online vom Server (E-Mail und Anmeldungen gehen
 * nicht in den Sync).
 */
import { cap, dateLocale, fmtDay, fmtNear, hiddenUntilLogin } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { runOnline } from '../../src/online';
import { useMe, useSession } from '../../src/session';
import { AdminPage, Hint, SingleAdminWarning, TableHead, useAdminAction, useAdminWide } from '../../src/ui/admin';
import { CheckFace, GroupPicker, type PickItem, SelectionBar } from '../../src/ui/admin-forms';
import { leave, useLeaveGuard } from '../../src/ui/back';
import { FS } from '../../src/ui/fonts';
import { Check, ChevronDown, ChevronUp, Search } from '../../src/ui/icons';
import { Avatar, Button, Chip, ConfirmButton, EmptyState, Skeleton, SwitchRow, Tabs, Tag, Text, TextField } from '../../src/ui/kit';
import { Sheet } from '../../src/ui/sheet';
import { SecondStepOfMember } from '../../src/ui/second-step-admin';
import { CARD_RADIUS, focusRing, useTheme } from '../../src/ui/theme';

interface AdminMember {
  id: string;
  display_name: string;
  /** fehlt bei älteren Servern */
  full_name?: string;
  email: string | null;
  status: string;
  is_club_admin: boolean;
  role_ids: string[];
  rudel: string[];
  /** in einer Gruppe, auch wenn `rudel` sie nicht nennt (privat); fehlt bei älteren Servern */
  grouped?: boolean;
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
  /** Zweiter Schritt beim Anmelden; fehlt bei älteren Servern */
  second_factor?: string[];
  second_factor_required?: boolean;
  app_blocked_at: string | null;
  app_blocked_reason: string | null;
  /** App-Konto selbst gelöscht, Bedenkzeit läuft */
  app_deletion_at: string | null;
  /** offene Sperren (Maßnahme „block“), auch aus Meldungen */
  blocks: { id: string; reason: string; report_id: string | null; created_at: string }[];
}

type Tab = 'ungrouped' | 'never' | 'all';

interface Listing {
  total: number;
  active_admins: number;
  counts: Record<Tab, number>;
  members: AdminMember[];
}

const PAGE = 100;
/** Obergrenze von `rudel.add_members` */
const MAX_ADD = 200;
const Q_GROUPS = "SELECT id, name, color FROM rudel WHERE archived_at IS NULL AND kind <> 'all_members' ORDER BY name";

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
  const { data: roles } = useQuery<{ id: string; name: string }>('SELECT id, name FROM club_role ORDER BY sort, name');
  const [q, setQ] = useState('');
  const [tab, setTab] = useState<Tab | null>(null);
  const [list, setList] = useState<Listing | null>(null);
  const { data: groups } = useQuery<PickItem>(Q_GROUPS);
  const [sel, setSel] = useState<string[]>([]);
  const [group, setGroup] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  /** Vereins-Admin ernennen oder entziehen: erst nach Rückfrage */
  const [admin, setAdmin] = useState<{ id: string; on: boolean } | null>(null);
  // Grund und Rückfragen gelten der offenen Person, nie der nächsten
  const show = (id: string | null) => (setOpen(id), setReason(''), setConfirm(null), setAdmin(null), setEnding(null));
  const [ending, setEnding] = useState<{ id: string; unlink: boolean } | null>(null);
  const dl = dateLocale(locale);
  useLeaveGuard(!!reason.trim());

  // Die Suche geht über alle, auch wenn ein anderer Reiter offen ist
  const query = q.trim();
  const path = useCallback(
    (offset: number, limit: number) => `/api/v1/admin/members?q=${encodeURIComponent(query)}&limit=${limit}&offset=${offset}${query || !tab || tab === 'all' ? '' : `&${tab}=true`}`,
    [query, tab],
  );
  // Laden hat eigene Meldungen: Eine Suche darf die Rückmeldung einer Aktion weder löschen noch deren Knöpfe sperren.
  // Es gilt nur die zuletzt gestellte Anfrage, sonst überschreibt eine langsame den Stand nach der Aktion
  const loading = useAdminAction();
  const { wrap } = loading;
  const asked = useRef(0);
  const latest = useCallback(async (get: () => Promise<Listing | null>, put: (r: Listing) => void) => {
    const n = ++asked.current;
    const r = await get();
    if (r && n === asked.current) put(r);
  }, []);
  useEffect(() => {
    if (tab === null) {
      // Anfangs das, was fehlt; sind alle in einer Gruppe, gleich die ganze Liste
      void wrap(() => auth.apiGet<Listing>('/api/v1/admin/members?limit=1')).then((r) => r && setTab(r.counts.ungrouped ? 'ungrouped' : 'all'));
      return;
    }
    const h = setTimeout(
      () => void latest(() => wrap(() => auth.apiGet<Listing>(path(0, PAGE))), setList),
      query ? 250 : 0,
    );
    return () => clearTimeout(h);
  }, [auth, wrap, latest, path, query, tab]);

  // nach einer Aktion still neu laden: die Rückmeldung der Aktion bleibt stehen
  const after = (ok: unknown) => {
    if (ok)
      void latest(() => auth.apiGet<Listing>(path(0, Math.min(200, Math.max(PAGE, list?.members.length ?? 0)))).catch(() => null), setList);
  };
  const more = () =>
    void latest(
      () => wrap(() => auth.apiGet<Listing>(path(list?.members.length ?? 0, PAGE))),
      (r) => setList((l) => (l ? { ...r, members: [...l.members, ...r.members.filter((m) => !l.members.some((x) => x.id === m.id))] } : r)),
    );
  const flip = (id: string) => setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const pickable = (list?.members ?? []).filter((m) => m.status === 'active' && !m.app_deletion_at);
  const target = groups.find((r) => r.id === group);

  const add = async () => {
    if (!target) return;
    const sum = { added: 0, already: 0, skipped: 0 };
    let sent = 0;
    const ok = await a.wrap(async () => {
      try {
        for (; sent < sel.length; sent += MAX_ADD) {
          const r = await runOnline<typeof sum>(auth, 'rudel.add_members', { rudel_id: target.id, member_ids: sel.slice(sent, sent + MAX_ADD) });
          for (const k of ['added', 'already', 'skipped'] as const) sum[k] += r[k];
        }
        return true;
      } finally {
        setSel((s) => s.slice(sent));
      }
    });
    if (ok)
      a.say(
        [tr('admin.members.added', { count: sum.added, group: target.name }), sum.already ? tr('admin.members.already', { count: sum.already }) : '', sum.skipped ? tr('admin.members.skipped', { count: sum.skipped }) : ''].filter(Boolean).join(' '),
      );
    after(true);
  };
  const groupsOf = (m: AdminMember) => m.rudel.join(', ') || (m.grouped ? tr('admin.members.privateGroup', { one: terms.group.one }) : tr('admin.members.noGroup', { none: terms.group.none.nom }));

  const wide = useAdminWide(900);
  // Am Handy erst nach „Auswählen“: Kästchen und Leiste nähmen sonst jeder Zeile den Platz
  const [pickMode, setPickMode] = useState(false);
  const choosing = wide || pickMode;
  const hidden = hiddenUntilLogin(useClubConfig());
  // Eine Spalte, die im Reiter überall dasselbe sagt, fällt weg; die Suche geht über alle und zeigt sie
  const showGroups = !!query || tab !== 'ungrouped';
  const showLogin = !!query || tab !== 'never';
  const roleName = new Map(roles.map((r) => [r.id, r.name]));

  return (
    <AdminPage testID="admin-members" title={cap(terms.member.other)} subtitle={tr('admin.members.subtitle')} action={{ error: a.error ?? loading.error, done: a.done }}>
      <SingleAdminWarning activeAdmins={list?.active_admins} />
      <View style={{ gap: 8 }}>
        <Button testID="members-club-code" kind="secondary" style={{ alignSelf: 'flex-start' }} label={tr('admin.clubCode.open')} onPress={() => leave(() => router.push('/admin/club-code' as never))} />
        <Tabs
          label={cap(terms.member.other)}
          value={query ? null : (tab ?? 'ungrouped')}
          onChange={(k) => (setTab(k), setQ(''), setSel([]))}
          options={(['ungrouped', 'never', 'all'] as const).map((k) => ({
            key: k,
            label: k === 'ungrouped' ? tr('admin.structure.without', { one: terms.group.one }) : k === 'never' ? tr('admin.members.neverFilter') : tr('admin.members.tabAll'),
            count: list?.counts[k],
            testID: `member-${k}`,
          }))}
        />
        <TextField testID="member-search" label={tr('admin.members.search')} value={q} onChangeText={setQ} placeholder={tr('admin.members.searchPlaceholder')} autoCapitalize="none" autoCorrect={false} />
        {hidden && list?.members.some((m) => m.status === 'active' && !m.listed) ? <Hint testID="members-hidden-hint">{tr('admin.members.hiddenHint')}</Hint> : null}
        {list ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
            {list.total > list.members.length || query ? (
              <Hint>
                {list.total > list.members.length
                  ? tr('admin.members.hitsMore', { total: list.total, shown: list.members.length })
                  : tr('admin.members.hits', { count: list.total })}
              </Hint>
            ) : null}
            {wide || !pickable.length ? null : <Button testID="members-choose" kind="ghost" label={tr(choosing ? 'admin.members.chooseEnd' : 'admin.members.choose')} onPress={() => (setPickMode(!pickMode), setSel([]))} />}
            {choosing && pickable.length > 1 ? (
              <Button
                testID="members-pick-all"
                kind="ghost"
                style={list.total > list.members.length || query ? undefined : { marginLeft: -9 }}
                label={tr(pickable.every((m) => sel.includes(m.id)) ? 'admin.members.pickNone' : 'admin.members.pickAll')}
                onPress={() => setSel(pickable.every((m) => sel.includes(m.id)) ? [] : [...new Set([...sel, ...pickable.map((m) => m.id)])])}
              />
            ) : null}
          </View>
        ) : null}
      </View>
      {!list && !loading.error ? <Skeleton /> : null}
      {list && !list.members.length ? <EmptyState testID="members-empty" icon={query ? Search : Check} title={query ? tr('admin.form.noHits') : tab === 'ungrouped' ? tr('admin.members.allGrouped', { a: terms.group.a.acc }) : tr('admin.structure.tabEmpty')} /> : null}
      {list?.members.length ? (
        <View style={{ borderRadius: CARD_RADIUS, overflow: 'hidden', backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider }}>
          {wide ? (
            <TableHead
              cols={[
                { label: '', width: 24 },
                { label: tr('admin.name'), flex: 2.4 },
                ...(showGroups ? [{ label: cap(terms.group.other), flex: 1.5 }] : []),
                { label: tr('admin.members.rolesTitle'), flex: 1.2 },
                ...(showLogin ? [{ label: tr('admin.members.loginTitle'), width: 108 }] : []),
                { label: '', width: 18 },
              ]}
            />
          ) : null}
          {list?.members.map((m, i) => {
            // Sitzungen verfallen; „noch nie“ entscheidet die erste Anmeldung
            const seen = m.last_login_at ?? m.first_login_at;
            const login = seen ? tr('admin.members.lastLogin', { when: fmtNear(seen, dl) }) : tr('admin.members.never');
            const status = memberStatus(m.status, tr);
            // „aktiv“ ist der Normalfall und bekommt kein Schild
            const tags = [
              m.app_blocked_at ? <Tag key="blocked" tone="signal" label={tr('admin.members.blocked')} /> : m.status !== 'active' ? <Tag key="status" tone="muted" label={status} /> : null,
              m.app_deletion_at ? <Tag key="deletion" tone="muted" label={tr('appAccount.admin.pending')} /> : null,
            ].filter(Boolean);
            const roleText = [m.is_club_admin ? tr('admin.members.clubAdmin') : '', ...m.role_ids.map((id) => roleName.get(id))].filter(Boolean).join(', ');
            const name = m.full_name || m.display_name;
            const Fold = open === m.id ? ChevronUp : ChevronDown;
            return (
              <View key={m.id} testID={`member-${m.id}`} style={[{ borderTopWidth: wide || i > 0 ? 1 : 0, borderTopColor: t.divider }, open === m.id && { backgroundColor: t.surface2 }]}>
                <View style={{ flexDirection: 'row', alignItems: 'stretch' }}>
                  {choosing ? <PickBox testID={`pick-${m.id}`} label={tr('admin.members.pick', { name: m.display_name })} checked={sel.includes(m.id)} disabled={!pickable.includes(m)} onPress={() => flip(m.id)} /> : null}
                  <Pressable
                    onPress={() => leave(() => show(open === m.id ? null : m.id))}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: open === m.id }} aria-expanded={open === m.id}
                    style={(st) => [
                      { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingRight: 14, paddingLeft: choosing ? 0 : 14, minHeight: 56, opacity: st.pressed ? 0.8 : 1 },
                      (st as { focused?: boolean }).focused ? focusRing(t) : null,
                    ]}
                  >
                    <View style={{ flexGrow: wide ? 2.4 : 1, flexShrink: 1, flexBasis: 0, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                      <Avatar id={m.id} name={name} size={36} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{name}</Text>
                        <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>{m.email || tr('admin.ms.noEmail')}</Text>
                        {tags.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>{tags}</View> : null}
                      </View>
                    </View>
                    {wide && showGroups ? <Text testID={`groups-${m.id}`} numberOfLines={2} style={{ flex: 1.5, fontSize: FS.sm, color: m.rudel.length ? t.text : t.muted }}>{groupsOf(m)}</Text> : null}
                    {wide ? (
                      <Text accessibilityLabel={roleText || tr('admin.members.noRoles')} numberOfLines={2} style={{ flex: 1.2, fontSize: FS.sm, color: roleText ? t.text : t.muted }}>
                        {roleText || '–'}
                      </Text>
                    ) : null}
                    {showLogin ? (
                      <Text accessibilityLabel={login} numberOfLines={1} style={{ width: wide ? 108 : undefined, fontSize: FS.sm, color: t.muted, fontVariant: ['tabular-nums'] }}>{seen ? fmtNear(seen, dl) : tr('admin.members.neverShort')}</Text>
                    ) : null}
                    <Fold size={18} color={t.muted} />
                  </Pressable>
                </View>
                {open === m.id ? (
                  <View style={{ gap: 12, paddingHorizontal: 14, paddingBottom: 16, paddingTop: 4 }}>
                    {wide || !roleText ? null : <Text style={{ fontSize: FS.sm, color: t.text }}>{roleText}</Text>}
                    <Text testID={wide ? undefined : `groups-${m.id}`} style={{ fontSize: FS.sm, color: t.muted }}>
                      {tr('admin.members.statusLine', { status, groups: terms.group.other, rudel: groupsOf(m) })}
                      {m.status === 'active' && !m.listed && !m.app_deletion_at ? `. ${cap(tr('admin.members.hidden'))}` : ''}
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
                      onChange={(on) => setAdmin({ id: m.id, on })}
                    />
                    {admin?.id === m.id ? (
                      <View testID="member-admin-ask" accessibilityRole="alert" style={{ gap: 8, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
                        <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>
                          {admin.on ? tr('admin.roles.appointAsk', { name: m.display_name }) : m.id === me ? tr('admin.members.revokeSelf') : tr('admin.members.revokeAsk', { name: m.display_name })}
                        </Text>
                        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                          <Button
                            testID="member-admin-yes"
                            kind={admin.on ? 'secondary' : 'danger'}
                            label={admin.on ? tr('admin.roles.appoint') : tr('admin.members.revokeYes')}
                            disabled={a.busy}
                            onPress={() =>
                              void a.run('member.set_club_admin', { member_id: m.id, admin: admin.on }, admin.on ? tr('admin.members.nowAdmin') : tr('admin.members.notAdmin')).then((r) => {
                                setAdmin(null);
                                after(r);
                              })
                            }
                          />
                          <Button testID="member-admin-cancel" kind="ghost" label={tr('common.cancel')} onPress={() => setAdmin(null)} />
                        </View>
                      </View>
                    ) : null}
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
                    <SecondStepOfMember m={m} own={m.id === me} onDone={() => { a.say(tr('admin.second.resetDone')); after(true); }} />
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
                                kind="secondary"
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
                        <ConfirmButton
                          testID="member-block"
                          label={tr('admin.members.blockApp')}
                          confirm={tr('admin.members.blockConfirm', { name: m.display_name })}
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
      {list && list.total > list.members.length ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="members-more" kind="secondary" label={tr('admin.audit.more')} disabled={a.busy} onPress={more} />
        </View>
      ) : null}
      {choosing ? <SelectionBar testID="members-bar" text={sel.length ? tr('admin.form.selected', { count: sel.length }) : tr('admin.members.pickFirst')}>
        <View style={{ flexDirection: 'row', flexShrink: 1, gap: 10, marginLeft: 'auto' }}>
          <Button
            testID="members-group"
            kind="secondary"
            style={{ flexShrink: 1 }}
            label={target?.name ?? tr('admin.members.chooseGroup', { one: cap(terms.group.one) })}
            a11yLabel={target ? tr('admin.members.chosenGroup', { one: cap(terms.group.one), name: target.name }) : undefined}
            onPress={() => setPicking(true)}
          />
          <Button testID="members-add" label={tr('admin.members.add')} disabled={!sel.length || !target || a.busy} onPress={() => void add()} />
        </View>
      </SelectionBar> : null}
      <Sheet testID="members-group-sheet" visible={picking} title={tr('admin.members.chooseGroup', { one: cap(terms.group.one) })} onClose={() => setPicking(false)}>
        <GroupPicker
          testID="members-group-picker"
          itemTestID="members-group"
          groups={groups}
          single
          value={group ? [group] : []}
          onChange={([id]) => {
            setGroup(id ?? null);
            if (id) setPicking(false);
          }}
        />
      </Sheet>
    </AdminPage>
  );
}

/** Kästchen neben der Zeile: Die Zeile selbst klappt auf. */
function PickBox({ label, checked, disabled, onPress, testID }: { label: string; checked: boolean; disabled: boolean; onPress: () => void; testID: string }) {
  const t = useTheme();
  const keys = Platform.OS === 'web' ? { onKeyDown: (e: { key: string; preventDefault: () => void }) => e.key === ' ' && !disabled && (e.preventDefault(), onPress()) } : {};
  return (
    <Pressable testID={testID} role="checkbox" aria-checked={checked} aria-disabled={disabled} accessibilityLabel={label} disabled={disabled} onPress={onPress} {...(keys as object)} style={(s) => [{ width: 50, alignItems: 'center', justifyContent: 'center' }, (s as { focused?: boolean }).focused ? focusRing(t) : null]}>
      <CheckFace checked={checked} disabled={disabled} />
    </Pressable>
  );
}
