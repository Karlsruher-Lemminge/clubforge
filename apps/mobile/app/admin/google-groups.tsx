/**
 * Verwaltung › Google-Gruppen (Server `google_groups.py`): Zugang zum Workspace hinterlegen. Darunter je Google-Gruppe eine
 * Zeile mit Pfeil zu den Gruppen und Vereinsrollen, die ihre Mitglieder bekommen; antippen öffnet die Auswahl. Nur Vereins-Admins, nur online; den Schlüssel zeigt der Server nie wieder an.
 */
import { dateLocale, fmtWhen, googleGroupError, type GoogleGroupStatus, matchesWords } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { type AdminAction, AdminPage, Hint, useAdminAction, useAdminWide, Warning } from '../../src/ui/admin';
import { AddPanel, CheckRow, GroupPicker } from '../../src/ui/admin-forms';
import { FS, MONO } from '../../src/ui/fonts';
import { ArrowRight, ChevronRight } from '../../src/ui/icons';
import { Button, Card, ConfirmButton, Group, Section, Segmented, Skeleton, SwitchRow, Tag, Text, TextField } from '../../src/ui/kit';
import { Sheet } from '../../src/ui/sheet';
import { focusRing, useTheme } from '../../src/ui/theme';

interface Mapping {
  id: string;
  kind: 'group' | 'role';
  target_id: string | null;
  private: boolean;
  /** Rolle, die wichtige Neuigkeiten verschicken darf */
  important: boolean;
  google_email: string;
  /** fehlt bei einer privaten Gruppe, die diese Person nicht sieht */
  name: string | null;
  archived: boolean;
  status: GoogleGroupStatus;
  error_code: string | null;
  error: string | null;
  last_run_at: string | null;
  last_ok_at: string | null;
  google_members: number;
  matched: number;
  unmatched: number;
  ambiguous: number;
  added: number;
  removed: number;
  kept_admins: number;
  held_count: number;
  held_key: string | null;
  approved: boolean;
}

interface Status {
  configured: boolean;
  enabled: boolean;
  client_email: string | null;
  last_sync_at: string | null;
  last_error_code: string | null;
  last_error: string | null;
  running: boolean;
  domain: string | null;
  /** Adressen, die in der Auswahl nicht stören sollen */
  hidden: string[];
  mappings: Mapping[];
  /** noch frei */
  groups: { id: string; name: string; private: boolean }[];
  roles: { id: string; name: string; important: boolean }[];
}

interface Directory {
  groups: { email: string; name: string; members: number | null }[];
  error_code: string | null;
  error: string | null;
}
type Tab = 'mapped' | 'free' | 'hidden';

const BASE = '/api/v1/admin/google-groups';
const STEPS = ['api', 'account', 'role', 'key', 'map'] as const;

export default function GoogleGroupsAdmin() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const { auth } = useSession();
  const a = useAdminAction();
  const { wrap } = a;
  const [s, setS] = useState<Status | null>(null);
  const [key, setKey] = useState('');
  const [keyOpen, setKeyOpen] = useState(false);
  const [steps, setSteps] = useState(false);
  const [adding, setAdding] = useState(false);
  const [email, setEmail] = useState('');
  const [dir, setDir] = useState<Directory | null>(null);
  const [domain, setDomain] = useState('');
  const [editDomain, setEditDomain] = useState(false);
  const [tab, setTab] = useState<Tab>('mapped');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(async () => {
    const next = await wrap(() => auth.apiGet<Status>(BASE));
    if (next) setS(next);
  }, [auth, wrap]);
  useEffect(() => void load(), [load]);
  const loadDirectory = useCallback(() => {
    setDir(null);
    auth.apiGet<Directory>(`${BASE}/directory`).then(setDir, () => setDir({ groups: [], error_code: 'unreachable', error: null }));
  }, [auth]);
  const listable = !!s?.configured && !!s.domain;
  useEffect(() => {
    if (listable) loadDirectory();
  }, [listable, loadDirectory]);
  // Der Lauf steckt im Worker: nachsehen, bis er fertig ist. Still, damit die Meldung der letzten Aktion stehen bleibt
  const running = !!s?.running;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void auth.apiGet<Status>(BASE).then(setS, () => undefined), 3000);
    return () => clearInterval(timer);
  }, [auth, running]);

  const send = async (method: 'PUT' | 'POST' | 'DELETE', path: string, body: unknown, ok: string) => {
    if ((await wrap(async () => (await auth.apiSend(method, BASE + path, body), true), ok)) === null) return false;
    await auth.apiGet<Status>(BASE).then(setS, () => undefined);
    return true;
  };
  const when = (iso: string | null) => (iso ? fmtWhen(iso, dateLocale(locale)) : '–');
  const text = { fontSize: FS.md, color: t.text, lineHeight: 22 };
  const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as const;
  const known = new Map((dir?.groups ?? []).map((x) => [x.email, x]));
  const sources: Source[] = [...new Set([...known.keys(), ...(s?.mappings ?? []).map((m) => m.google_email)])]
    .map((e) => ({ email: e, name: known.get(e)?.name ?? e, members: known.get(e)?.members ?? null, maps: (s?.mappings ?? []).filter((m) => m.google_email === e) }))
    .sort((x, y) => x.name.localeCompare(y.name));
  const lists: Record<Tab, Source[]> = {
    mapped: sources.filter((x) => x.maps.length),
    free: sources.filter((x) => !x.maps.length && !s?.hidden.includes(x.email)),
    hidden: sources.filter((x) => !x.maps.length && s?.hidden.includes(x.email)),
  };
  const tabs: Tab[] = lists.hidden.length || tab === 'hidden' ? ['mapped', 'free', 'hidden'] : ['mapped', 'free'];
  const shown = lists[tab].filter((x) => matchesWords([x.name, x.email, ...x.maps.map((m) => m.name ?? '')].join(' '), q));
  const showSteps = steps || (s !== null && !s.configured);

  // Eingerichtet zählt die Liste, der Zugang rückt darunter
  const mapped = !!s?.mappings.length;
  const access = s ? (
      <Section title={tr('admin.ggroups.access')} testID="ggroups-access" action={<Tag label={tr(s.enabled ? 'admin.gcal.on' : s.configured ? 'admin.gcal.configuredOff' : 'admin.gcal.notConfigured')} tone={s.enabled ? 'chip' : 'outline'} />}>
        <Card>
          <View style={{ gap: 14 }}>
            {showSteps ? (
              <View testID="ggroups-steps" style={{ gap: 10 }}>
                {STEPS.map((k, i) => (
                  <View key={k} style={{ flexDirection: 'row', gap: 10 }}>
                    <Text style={[text, { fontWeight: '700' }]}>{`${i + 1}.`}</Text>
                    <Text style={[text, { flex: 1 }]}>{tr(`admin.ggroups.step.${k}`, { group: g.a.acc })}</Text>
                  </View>
                ))}
                <Hint>{tr('admin.ggroups.stepsMore')}</Hint>
              </View>
            ) : null}
            {s.client_email ? <Text testID="ggroups-client-email" selectable style={text}>{`${tr('admin.gcal.serviceAccount')} ${s.client_email}`}</Text> : null}
            {!s.configured || keyOpen ? (
              <>
                <TextField testID="ggroups-key" label={tr(s.configured ? 'admin.gcal.keyNew' : 'admin.gcal.key')} help={tr('admin.gcal.keyHelp')} value={key} onChangeText={setKey} multiline autoCapitalize="none" autoCorrect={false} placeholder='{"type": "service_account", …}' style={{ fontFamily: MONO, fontSize: FS.sm }} />
                <View style={row}>
                  <Button testID="ggroups-key-save" label={tr('admin.gcal.keySave')} disabled={a.busy || !key.trim()} onPress={() => void send('PUT', '', { service_account: key.trim() }, tr('admin.gcal.keySaved')).then((ok) => ok && (setKey(''), setKeyOpen(false)))} />
                  {s.configured ? <Button kind="ghost" label={tr('common.cancel')} onPress={() => (setKey(''), setKeyOpen(false))} /> : null}
                </View>
              </>
            ) : null}
            {s.configured ? (
              <>
                <Group>
                  <SwitchRow testID="ggroups-enabled" label={tr('admin.gcal.syncOn')} help={tr('admin.ggroups.syncHelp')} value={s.enabled} onChange={(v) => void send('PUT', '', { enabled: v }, tr(v ? 'admin.gcal.syncEnabled' : 'admin.ggroups.disabled'))} />
                </Group>
                {keyOpen ? null : (
                  <View style={row}>
                    <Button testID="ggroups-key-open" kind="secondary" label={tr('admin.gcal.keyNew')} onPress={() => setKeyOpen(true)} />
                    <Button testID="ggroups-steps-toggle" kind="ghost" label={tr(steps ? 'admin.ggroups.stepsHide' : 'admin.ggroups.stepsShow')} onPress={() => setSteps(!steps)} />
                    <ConfirmButton testID="ggroups-key-remove" label={tr('admin.ggroups.keyRemove')} confirm={tr('admin.ggroups.keyRemoveConfirm')} disabled={a.busy} onPress={() => void send('DELETE', '/key', undefined, tr('admin.ggroups.keyRemoved'))} />
                  </View>
                )}
              </>
            ) : null}
          </View>
        </Card>
      </Section>
  ) : null;

  return (
    <AdminPage testID="admin-google-groups" title={tr('admin.home.ggroups')} subtitle={tr('admin.home.ggroupsSub', { groups: g.other })} action={a}>
      <View style={{ gap: 22, maxWidth: 820 }}>
        <Hint>{tr('admin.ggroups.intro', { group: g.a.acc, groupGen: g.the.gen })}</Hint>
        {!s ? (
          a.error ? <Button kind="secondary" label={tr('plugins.page.reload')} onPress={() => void load()} /> : <Skeleton />
        ) : (
          <>
            {s.last_error_code ? (
              <View accessibilityRole="alert" style={{ gap: 4 }}>
                <Text testID="ggroups-error" style={[text, { color: t.danger }]}>{tr(`admin.ggroups.error.${googleGroupError(s.last_error_code)}`)}</Text>
                {s.last_error ? <Hint>{tr('admin.ggroups.detail', { detail: s.last_error })}</Hint> : null}
              </View>
            ) : null}

            {mapped ? null : access}

            <Section title={tr('admin.ggroups.maps')} testID="ggroups-maps">
              <View style={{ gap: 12 }}>
                <View style={[row, { alignItems: 'center', gap: 12 }]}>
                  <Button testID="ggroups-sync" kind="secondary" label={tr(s.running ? 'admin.ggroups.running' : 'admin.ggroups.sync')} disabled={a.busy || s.running || !s.enabled || !s.mappings.length} onPress={() => void send('POST', '/sync', {}, tr('admin.ggroups.syncDone'))} />
                  <Hint>{tr('admin.ggroups.last', { when: when(s.last_sync_at) })}</Hint>
                </View>
                {mapped && !s.enabled ? <Hint testID="ggroups-off">{tr('admin.ggroups.offHint')}</Hint> : null}
                {s.configured && (!s.domain || editDomain) ? (
                  <Card>
                    <View style={{ gap: 12 }}>
                      <TextField testID="ggroups-domain" label={tr('admin.ggroups.domain')} help={tr('admin.ggroups.domainHelp')} value={domain} onChangeText={setDomain} placeholder="example.org" autoCapitalize="none" autoCorrect={false} />
                      <View style={row}>
                        <Button testID="ggroups-domain-save" label={tr('admin.ggroups.domainSave')} disabled={a.busy || !domain.includes('.')} onPress={() => void send('PUT', '', { domain: domain.trim() }, tr('admin.saved')).then((ok) => ok && (setEditDomain(false), loadDirectory()))} />
                        {s.domain ? <Button kind="ghost" label={tr('common.cancel')} onPress={() => setEditDomain(false)} /> : null}
                      </View>
                    </View>
                  </Card>
                ) : null}
                {dir?.error_code ? (
                  <View testID="ggroups-directory-error" accessibilityRole="alert" style={{ gap: 8 }}>
                    <Text style={[text, { color: t.danger }]}>{tr('admin.ggroups.listFailed')}</Text>
                    <Hint>{[tr(`admin.ggroups.error.${googleGroupError(dir.error_code)}`), dir.error ? tr('admin.ggroups.detail', { detail: dir.error }) : ''].filter(Boolean).join(' ')}</Hint>
                    <View style={row}>
                      <Button testID="ggroups-directory-again" kind="secondary" label={tr('plugins.page.reload')} onPress={loadDirectory} />
                      {s.domain && !editDomain ? <Button testID="ggroups-domain-edit" kind="ghost" label={tr('admin.ggroups.domainChange')} onPress={() => (setDomain(s.domain ?? ''), setEditDomain(true))} /> : null}
                    </View>
                  </View>
                ) : null}
                <Segmented compact label={tr('admin.ggroups.maps')} value={tab} onChange={setTab} options={tabs.map((k) => ({ key: k, label: tr(`admin.ggroups.tab.${k}`, { count: lists[k].length }), testID: `ggroups-tab-${k}` }))} />
                {lists[tab].length > 8 || q ? <TextField testID="ggroups-search" label={tr('admin.ggroups.search')} value={q} onChangeText={setQ} autoCapitalize="none" autoCorrect={false} /> : null}
                {shown.length ? (
                  <Group testID="ggroups-list">
                    {shown.map((x) => (
                      <SourceRow key={x.email} x={x} onPress={() => setOpen(x.email)} />
                    ))}
                  </Group>
                ) : s.domain && !dir && tab !== 'mapped' ? (
                  <Skeleton rows={3} />
                ) : (
                  <Hint>{tr(q ? 'admin.form.noHits' : tab === 'mapped' ? 'admin.ggroups.none' : 'admin.ggroups.noneFree')}</Hint>
                )}
                {s.configured ? (
                  <AddPanel testID="ggroups-add" label={tr('admin.ggroups.addByAddress')} open={adding} onOpen={setAdding}>
                    <TextField testID="ggroups-email" label={tr('admin.ggroups.email')} help={tr('admin.ggroups.emailHelp')} value={email} onChangeText={setEmail} placeholder="helfer@example.org" autoCapitalize="none" autoCorrect={false} keyboardType="email-address" inputMode="email" />
                    <View style={row}>
                      <Button testID="ggroups-email-next" label={tr('admin.ggroups.choose')} disabled={!/^\S+@\S+\.\S+$/.test(email.trim())} onPress={() => (setOpen(email.trim().toLowerCase()), setAdding(false), setEmail(''))} />
                    </View>
                  </AddPanel>
                ) : null}
              </View>
            </Section>
            {mapped ? access : null}
            {open ? (
              <TargetSheet
                key={open}
                x={sources.find((x) => x.email === open) ?? { email: open, name: open, members: null, maps: [] }}
                s={s}
                action={a}
                when={when}
                send={send}
                onClose={() => setOpen(null)}
              />
            ) : null}
          </>
        )}
      </View>
    </AdminPage>
  );
}

type Send = (method: 'PUT' | 'POST' | 'DELETE', path: string, body: unknown, ok: string) => Promise<boolean>;

/** Eine Google-Gruppe mit allem, was ihre Mitglieder bekommen */
interface Source {
  email: string;
  name: string;
  members: number | null;
  maps: Mapping[];
}

/** Ziel als Marke: Gruppen eckig, Vereinsrollen rund */
function Target({ m }: { m: Mapping }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const role = m.kind === 'role';
  const sub = role ? tr('admin.ggroups.role') : m.private ? tr('admin.ggroups.private') : m.archived ? tr('admin.ggroups.archived') : null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 6, maxWidth: '100%', paddingHorizontal: 11, paddingVertical: 5, borderRadius: role ? 99 : 6, borderWidth: 1, borderColor: role ? t.border : 'transparent', backgroundColor: role ? 'transparent' : t.chip }}>
      <Text style={{ flexShrink: 1, fontSize: FS.sm + 1, fontWeight: '700', color: role ? t.text : t.onChip }}>{targetName(m, tr, g.one)}</Text>
      {sub ? <Text style={{ fontSize: FS.sm, color: role ? t.muted : t.onChip }}>{sub}</Text> : null}
    </View>
  );
}

const targetName = (m: Mapping, tr: ReturnType<typeof useI18n>['t'], one: string) => m.name ?? tr('admin.ggroups.hiddenGroup', { group: one });
/** Was zuerst auffallen soll, wenn eine Google-Gruppe mehrere Ziele hat */
const worst = (maps: Mapping[]) => (['held', 'error', 'incomplete', 'pending'] as const).find((k) => maps.some((m) => m.status === k));

function SourceRow({ x, onPress }: { x: Source; onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const wide = useAdminWide();
  const state = worst(x.maps);
  const count = x.members === null ? '' : tr('admin.ggroups.members', { count: x.members });
  const goals = x.maps.map((m) => targetName(m, tr, g.one));
  return (
    <Pressable
      testID={`ggroups-row-${x.email}`}
      accessibilityRole="button"
      accessibilityLabel={[x.name, x.email, count, goals.length ? tr('admin.ggroups.goals', { names: goals.join(', ') }) : tr('admin.ggroups.noGoal'), state ? tr(`admin.ggroups.status.${state}`) : ''].filter(Boolean).join(', ')}
      onPress={onPress}
      style={(p) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, minHeight: 60 }, p.pressed ? { backgroundColor: t.divider } : null, (p as { focused?: boolean }).focused ? focusRing(t) : null]}
    >
      <View style={{ flex: 1, minWidth: 0, flexDirection: wide ? 'row' : 'column', alignItems: wide ? 'center' : 'stretch', gap: wide ? 12 : 8 }}>
        <View style={wide ? { flex: 5, minWidth: 0 } : null}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{x.name}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{[x.name === x.email ? '' : x.email, count].filter(Boolean).join(', ')}</Text>
        </View>
        {wide ? <ArrowRight size={20} color={x.maps.length ? t.signal : t.border} /> : null}
        <View style={[{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }, wide ? { flex: 7, minWidth: 0 } : null]}>
          {!wide && x.maps.length ? <ArrowRight size={18} color={t.signal} /> : null}
          {x.maps.length ? x.maps.map((m) => <Target key={m.id} m={m} />) : <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.ggroups.noGoal')}</Text>}
          {state ? <Tag testID="ggroups-status" label={tr(`admin.ggroups.status.${state}`)} tone={state === 'pending' ? 'outline' : 'signal'} /> : null}
        </View>
      </View>
      <ChevronRight size={20} color={t.muted} />
    </Pressable>
  );
}

interface Preview {
  total: number;
  matched: number;
  error_code: string | null;
}

/** Ziele einer Google-Gruppe wählen. Gespeichert wird alles auf einmal; wer etwas abwählt, sagt, was mit den Leuten wird. */
function TargetSheet({ x, s, action, when, send, onClose }: { x: Source; s: Status; action: AdminAction; when: (iso: string | null) => string; send: Send; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const { auth } = useSession();
  // Erst beim Öffnen festhalten: Der Stand wird im Hintergrund nachgeladen
  const [before] = useState(x.maps);
  const key = (m: Mapping) => m.target_id ?? m.id; // eine private Gruppe, die diese Person nicht sieht, hat nur die Zuordnung
  const [groups, setGroups] = useState(before.filter((m) => m.kind === 'group').map(key));
  const [roles, setRoles] = useState(before.filter((m) => m.kind === 'role').map(key));
  const [gone, setGone] = useState<'keep' | 'remove'>('keep');
  const [seen, setSeen] = useState<Preview | null>(null);
  useEffect(() => {
    let on = true;
    auth.apiSend<Preview>('POST', `${BASE}/preview`, { google_email: x.email }).then((r) => on && setSeen(r), () => undefined);
    return () => {
      on = false;
    };
  }, [auth, x.email]);

  const removed = before.filter((m) => !(m.kind === 'role' ? roles : groups).includes(key(m)));
  const had = new Set(before.map(key));
  const newGroups = groups.filter((id) => !had.has(id));
  const newRoles = roles.filter((id) => !had.has(id));
  const dirty = removed.length + newGroups.length + newRoles.length > 0;
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  const mine = (kind: Mapping['kind']) => before.filter((m) => m.kind === kind).map((m) => ({ id: key(m), name: targetName(m, tr, g.one), private: m.private, important: m.important }));
  const groupItems = [...mine('group'), ...s.groups].sort(byName);
  const roleItems = [...mine('role'), ...s.roles].sort(byName);
  const text = { fontSize: FS.md, color: t.text, lineHeight: 22 };
  const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as const;
  const hidden = s.hidden.includes(x.email);
  const live = x.maps.filter((m) => before.some((b) => b.id === m.id));

  return (
    <Sheet
      testID="ggroups-sheet"
      visible
      title={x.name}
      onClose={onClose}
      footer={
        <View style={{ gap: 8 }}>
          {action.error ? <Text testID="ggroups-sheet-error" accessibilityRole="alert" style={[text, { color: t.danger }]}>{action.error}</Text> : null}
          <Button
            testID="ggroups-save"
            label={tr('admin.ggroups.save')}
            disabled={action.busy || !dirty}
            onPress={() =>
              void send('POST', '/targets', { google_email: x.email, rudel_ids: newGroups, role_ids: newRoles, remove: removed.map((m) => m.id), members: gone }, tr(s.enabled ? 'admin.ggroups.added' : 'admin.ggroups.addedOff')).then((ok) => ok && onClose())
            }
          />
        </View>
      }
    >
      <Text testID="ggroups-preview" accessibilityLiveRegion="polite" style={{ fontSize: FS.sm + 1, color: t.muted, lineHeight: 21 }}>
        {[x.name === x.email ? '' : `${x.email}.`, !seen ? tr('admin.ggroups.previewWait') : seen.error_code && !seen.total ? tr(`admin.ggroups.error.${googleGroupError(seen.error_code)}`) : tr('admin.ggroups.preview', { matched: seen.matched, count: seen.total })].filter(Boolean).join(' ')}
      </Text>
      {live.map((m) => (
        <MappingState key={m.id} m={m} busy={action.busy} when={when} send={send} many={live.length > 1} />
      ))}
      <View style={{ gap: 8 }}>
        <Text accessibilityRole="header" style={[text, { fontWeight: '700' }]}>{tr('admin.ggroups.toGroups', { groups: g.other })}</Text>
        <GroupPicker testID="ggroups-groups" itemTestID="ggroups-pick" groups={groupItems.map((r) => ({ id: r.id, name: r.name, sub: r.private ? tr('admin.ggroups.private') : undefined }))} value={groups} onChange={setGroups} />
        <Hint>{tr('admin.ggroups.pickHelp', { groups: g.other })}</Hint>
      </View>
      <View style={{ gap: 8 }}>
        <Text accessibilityRole="header" style={[text, { fontWeight: '700' }]}>{tr('admin.ggroups.toRoles')}</Text>
        {roleItems.length ? <GroupPicker testID="ggroups-roles" itemTestID="ggroups-role" label={roleItems.length > 8 ? tr('admin.ggroups.searchRoles') : undefined} groups={roleItems.map((r) => ({ id: r.id, name: r.name, sub: r.important ? tr('admin.ggroups.important') : undefined }))} value={roles} onChange={setRoles} /> : null}
        <Hint>{tr(roleItems.length ? 'admin.ggroups.rolesHelp' : 'admin.ggroups.rolesNone')}</Hint>
        {newRoles.some((id) => roleItems.find((r) => r.id === id)?.important) ? <Warning testID="ggroups-important">{tr('admin.ggroups.importantWarn')}</Warning> : null}
      </View>
      {removed.length ? (
        <View testID="ggroups-ask" style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={[text, { fontWeight: '700' }]}>{tr('admin.ggroups.removedAsk', { names: removed.map((m) => targetName(m, tr, g.one)).join(', ') })}</Text>
          <Group>
            <CheckRow single testID="ggroups-unmap-keep" label={tr('admin.ggroups.unmapKeep')} checked={gone === 'keep'} onChange={() => setGone('keep')} />
            <CheckRow single testID="ggroups-unmap-remove" label={tr('admin.ggroups.unmapRemove')} sub={tr('admin.ggroups.unmapRemoveHelp')} checked={gone === 'remove'} onChange={() => setGone('remove')} />
          </Group>
        </View>
      ) : null}
      {before.length ? null : (
        <View style={row}>
          <Button testID="ggroups-hide" kind="ghost" label={tr(hidden ? 'admin.ggroups.unhide' : 'admin.ggroups.hide')} disabled={action.busy} onPress={() => void send('PUT', '', { hidden: hidden ? s.hidden.filter((e) => e !== x.email) : [...s.hidden, x.email] }, tr(hidden ? 'admin.ggroups.unhidden' : 'admin.ggroups.hiddenDone')).then((ok) => ok && onClose())} />
        </View>
      )}
    </Sheet>
  );
}

/** Ein Ziel: Zahlen des letzten Laufs, Fehler, angehaltenes Entfernen. */
function MappingState({ m, busy, when, send, many }: { m: Mapping; busy: boolean; when: (iso: string | null) => string; send: Send; many: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const text = { fontSize: FS.md, color: t.text, lineHeight: 22 };
  const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as const;
  const waits = m.status === 'pending' || m.status === 'error';
  const counts = [
    tr('admin.ggroups.matched', { matched: m.matched, total: m.google_members }),
    m.added ? tr('admin.ggroups.addedCount', { count: m.added }) : null,
    m.removed ? tr('admin.ggroups.removedCount', { count: m.removed }) : null,
  ].filter(Boolean).join(' · ');
  const notes = waits ? [] : [
    m.unmatched ? tr('admin.ggroups.unmatched', { count: m.unmatched }) : null,
    m.ambiguous ? tr('admin.ggroups.ambiguous', { count: m.ambiguous }) : null,
    m.kept_admins ? tr('admin.ggroups.keptAdmins', { count: m.kept_admins, groupGen: g.the.gen }) : null,
  ].filter((x): x is string => !!x);
  return (
    <Card testID={`ggroups-map-${m.google_email}`}>
      <View style={{ gap: 10 }}>
        {many || m.archived || m.status !== 'ok' ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
            <Text style={[text, { flexGrow: 1, flexShrink: 1, fontWeight: '700' }]}>{targetName(m, tr, g.one)}</Text>
            <Tag label={m.archived ? tr('admin.ggroups.archived') : tr(`admin.ggroups.status.${m.status}`)} tone={m.archived || m.status === 'pending' ? 'outline' : m.status === 'ok' ? 'chip' : 'signal'} />
          </View>
        ) : null}
        {waits ? null : <Text testID="ggroups-counts" style={text}>{counts}</Text>}
        {notes.map((n) => <Hint key={n}>{n}</Hint>)}
        {m.error_code ? (
          <View style={{ gap: 4 }}>
            <Text testID="ggroups-map-error" accessibilityRole="alert" style={[text, { color: t.danger }]}>{tr(`admin.ggroups.error.${googleGroupError(m.error_code)}`)}</Text>
            {m.error ? <Hint>{tr('admin.ggroups.detail', { detail: m.error })}</Hint> : null}
            <Hint>{tr('admin.ggroups.nobodyRemoved')}</Hint>
          </View>
        ) : null}
        {m.status === 'held' && m.held_key ? (
          <View testID="ggroups-held" accessibilityRole="alert" style={{ gap: 8 }}>
            <Text style={text}>{m.kind === 'role' ? tr('admin.ggroups.heldRole', { count: m.held_count }) : tr('admin.ggroups.held', { count: m.held_count, groupAcc: g.the.acc })}</Text>
            {m.approved ? (
              <Hint>{tr('admin.ggroups.approved')}</Hint>
            ) : (
              <View style={row}>
                <ConfirmButton testID="ggroups-held-remove" label={tr('admin.ggroups.heldRemove')} confirm={tr('admin.ggroups.heldConfirm', { count: m.held_count })} disabled={busy} onPress={() => void send('POST', `/mappings/${m.id}/confirm`, { held_key: m.held_key }, tr('admin.ggroups.approved'))} />
              </View>
            )}
          </View>
        ) : null}
        {m.last_run_at ? <Hint>{m.status === 'ok' ? tr('admin.ggroups.last', { when: when(m.last_run_at) }) : tr('admin.ggroups.lastOk', { when: when(m.last_run_at), ok: when(m.last_ok_at) })}</Hint> : null}
      </View>
    </Card>
  );
}
