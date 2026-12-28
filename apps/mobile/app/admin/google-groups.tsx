/**
 * Verwaltung › Google-Gruppen (Server `google_groups.py`): Zugang zum Workspace hinterlegen, Google-Gruppen zuordnen und
 * sehen, was der letzte Lauf getan hat. Nur Vereins-Admins, nur online; den Schlüssel zeigt der Server nie wieder an.
 */
import { cap, dateLocale, fmtWhen, googleGroupError, type GoogleGroupStatus } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { AddPanel, GroupPicker } from '../../src/ui/admin-forms';
import { FS, MONO } from '../../src/ui/fonts';
import { Button, Card, ConfirmButton, Group, Section, Skeleton, SwitchRow, Tag, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

interface Mapping {
  id: string;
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
  mappings: Mapping[];
  groups: { id: string; name: string; private: boolean }[];
}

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
  const [group, setGroup] = useState<string | null>(null);

  const load = useCallback(async () => {
    const next = await wrap(() => auth.apiGet<Status>(BASE));
    if (next) setS(next);
  }, [auth, wrap]);
  useEffect(() => void load(), [load]);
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
  const showSteps = steps || (s !== null && !s.configured);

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

            <Section title={tr('admin.ggroups.maps')} testID="ggroups-maps">
              <View style={{ gap: 12 }}>
                <View style={[row, { alignItems: 'center', gap: 12 }]}>
                  <Button testID="ggroups-sync" kind="secondary" label={tr(s.running ? 'admin.ggroups.running' : 'admin.ggroups.sync')} disabled={a.busy || s.running || !s.enabled || !s.mappings.length} onPress={() => void send('POST', '/sync', {}, tr('admin.ggroups.syncDone'))} />
                  <Hint>{tr('admin.ggroups.last', { when: when(s.last_sync_at) })}</Hint>
                </View>
                {s.mappings.length ? null : <Hint>{tr('admin.ggroups.none')}</Hint>}
                {s.mappings.map((m) => (
                  <MappingCard key={m.id} m={m} busy={a.busy} when={when} send={send} />
                ))}
                <AddPanel testID="ggroups-add" label={tr('admin.ggroups.add')} open={adding} onOpen={setAdding}>
                  <TextField testID="ggroups-email" label={tr('admin.ggroups.email')} help={tr('admin.ggroups.emailHelp')} value={email} onChangeText={setEmail} placeholder="helfer@example.org" autoCapitalize="none" autoCorrect={false} keyboardType="email-address" inputMode="email" />
                  {s.groups.length ? (
                    <GroupPicker single testID="ggroups-groups" itemTestID="ggroups-pick" label={cap(g.one)} groups={s.groups.map((x) => ({ id: x.id, name: x.name, sub: x.private ? tr('admin.ggroups.private') : undefined }))} value={group ? [group] : []} onChange={([id]) => setGroup(id ?? null)} />
                  ) : null}
                  <Hint>{tr('admin.ggroups.pickHelp', { groups: g.other })}</Hint>
                  <View style={row}>
                    <Button
                      testID="ggroups-save"
                      label={tr('admin.gcal.assign')}
                      disabled={a.busy || !group || !email.includes('@')}
                      onPress={() =>
                        void send('POST', '/mappings', { google_email: email.trim(), rudel_id: group }, tr(s.enabled ? 'admin.ggroups.added' : 'admin.ggroups.addedOff')).then((ok) => {
                          if (!ok) return;
                          setEmail('');
                          setGroup(null);
                          setAdding(false);
                        })
                      }
                    />
                  </View>
                </AddPanel>
              </View>
            </Section>
          </>
        )}
      </View>
    </AdminPage>
  );
}

type Send = (method: 'PUT' | 'POST' | 'DELETE', path: string, body: unknown, ok: string) => Promise<boolean>;

/** Eine Zuordnung: Stand und Zahlen des letzten Laufs, angehaltene Entfernung, Lösen. */
function MappingCard({ m, busy, when, send }: { m: Mapping; busy: boolean; when: (iso: string | null) => string; send: Send }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const [ask, setAsk] = useState(false);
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
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 }}>
            <Text style={[text, { fontWeight: '700' }]}>{m.name ?? tr('admin.ggroups.hiddenGroup', { group: g.one })}</Text>
            <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{m.google_email}</Text>
          </View>
          <Tag testID="ggroups-status" label={m.archived ? tr('admin.ggroups.archived') : tr(`admin.ggroups.status.${m.status}`)} tone={m.archived || m.status === 'pending' ? 'outline' : m.status === 'ok' ? 'chip' : 'signal'} />
        </View>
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
            <Text style={text}>{tr('admin.ggroups.held', { count: m.held_count, groupAcc: g.the.acc })}</Text>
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
        {ask ? (
          <View testID="ggroups-ask" accessibilityRole="alert" style={{ gap: 8 }}>
            <Text style={text}>{tr('admin.ggroups.unmapAsk', { groupGen: g.the.gen })}</Text>
            <View style={row}>
              <Button testID="ggroups-unmap-keep" kind="secondary" label={tr('admin.ggroups.unmapKeep')} disabled={busy} onPress={() => void send('DELETE', `/mappings/${m.id}?members=keep`, undefined, tr('admin.gcal.removed'))} />
              <Button testID="ggroups-unmap-remove" kind="danger" label={tr('admin.ggroups.unmapRemove')} disabled={busy} onPress={() => void send('DELETE', `/mappings/${m.id}?members=remove`, undefined, tr('admin.gcal.removed'))} />
              <Button testID="ggroups-unmap-cancel" kind="ghost" label={tr('common.cancel')} onPress={() => setAsk(false)} />
            </View>
          </View>
        ) : (
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="ggroups-unmap" kind="ghost" color={t.danger} label={tr('admin.gcal.removeConfirm')} disabled={busy} onPress={() => setAsk(true)} />
          </View>
        )}
      </View>
    </Card>
  );
}
