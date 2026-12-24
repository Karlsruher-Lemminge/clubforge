/**
 * Verwaltung › Zugriff für Programme (Entwurf 0.9 § 4 und 6): je Recht, wer es nutzen darf, welche Assistenten sich verbinden
 * dürfen, und Keys und Verbindungen der Mitglieder zum Beenden. Zu sehen sind Name, Person und letzte Nutzung, nie der Key. Nur online.
 */
import { type Access, assistants, mcpOn, parseHost, PERSONAL_RIGHTS, type PersonalRight } from '@clubforge/core';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useIsClubAdmin } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AccessPicker } from '../../src/ui/access-picker';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { whenText } from '../../src/ui/integrations-admin';
import { Button, ConfirmButton, EmptyState, Loading, Section, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { Panel } from '../../src/ui/profile-kit';
import { useTheme } from '../../src/ui/theme';

interface Overview {
  enabled: boolean;
  grants: Record<PersonalRight, Access>;
  keys: { id: string; name: string; member_id: string; member: string; last_used_at: string | null }[];
  connections: { id: string; name: string; host: string; back: string; local: boolean; member_id: string; member: string; last_used_at: string | null }[];
}

const BASE = '/api/v1/admin/personal-access';

export default function ProgramsAdmin() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { auth } = useSession();
  const admin = useIsClubAdmin();
  const a = useAdminAction();
  const cfg = useClubConfig();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [localOff, setLocalOff] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await auth.apiGet<Overview>(BASE));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [auth]);
  useEffect(() => {
    if (admin) void load();
  }, [admin, load]);

  const save = async (right: PersonalRight, access: Access) => {
    const stored = await a.wrap(() => auth.apiSend<Access>('PUT', `${BASE}/grants/${right}`, access), tr('personal.admin.saved'));
    if (stored) setData((d) => d && { ...d, grants: { ...d.grants, [right]: stored } });
    return !!stored;
  };
  const end = async (path: string, done: string) => {
    await a.wrap(() => auth.apiSend('DELETE', `${BASE}/${path}`), done);
    await load();
  };
  // gespeichert wird der ganze Wert: die übrigen Angaben mitgeben
  const set = async (change: object, done: string) => {
    const ok = await a.save('personal_api', { ...cfg.personal_api, ...change }, done);
    await load(); // die Liste ist vielleicht kürzer: Wer nicht mehr zugelassen ist, ist getrennt
    return ok;
  };
  const local = cfg.personal_api?.local_assistants === true;
  /** Verbindungen, die eine Änderung beendet; der Server entscheidet genauso (`cf_oauth_listed`) */
  const ends = (hosts: string[], own: boolean) => (data?.connections ?? []).filter((c) => !hosts.includes(c.host) || (c.local ? !own : c.back !== c.host && !hosts.includes(c.back))).length;
  const setLocal = (on: boolean) => (setLocalOff(false), void set({ local_assistants: on }, tr(on ? 'personal.admin.localOn' : 'personal.admin.localOff')));

  return (
    <AdminPage testID="programs-admin" title={tr('personal.title')} subtitle={tr('personal.admin.subtitle')} action={a}>
      {error ? (
        <Text accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
          {showError(error)}
        </Text>
      ) : null}
      {!data ? (
        error ? null : <Loading />
      ) : (
        <>
          {data.enabled ? null : (
            <Panel testID="programs-admin-off" dashed>
              <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23 }}>{tr('personal.admin.off')}</Text>
              <View style={{ alignSelf: 'flex-start' }}>
                <Button label={tr('admin.toModules')} onPress={() => router.push('/admin/module' as never)} />
              </View>
            </Panel>
          )}
          <Hint>{tr('personal.admin.provider')}</Hint>
          <Section title={tr('personal.admin.mcp')} testID="programs-mcp-section">
            <SwitchRow
              testID="programs-mcp"
              label={tr('personal.admin.mcpSetting')}
              help={tr('personal.admin.mcpHelp')}
              value={mcpOn(cfg)}
              onChange={(on) => void set({ mcp: on }, tr(on ? 'personal.admin.mcpOn' : 'personal.admin.mcpOff'))}
            />
            {mcpOn(cfg) ? (
              <>
                <Hosts hosts={assistants(cfg)} ends={(list) => ends(list, local)} busy={a.busy} onSave={(list) => set({ assistants: list }, tr('personal.admin.hostsSaved'))} />
                <SwitchRow
                  testID="programs-local"
                  label={tr('personal.admin.local')}
                  help={tr('personal.admin.localHelp')}
                  value={local}
                  onChange={(on) => (on || !ends(assistants(cfg), false) ? setLocal(on) : setLocalOff(true))}
                />
                {localOff ? (
                  <Panel testID="programs-local-ask" style={{ gap: 10 }}>
                    <Text accessibilityRole="alert" style={{ fontSize: FS.md, color: t.text }}>
                      {tr('personal.admin.localEnds', { count: ends(assistants(cfg), false) })}
                    </Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      <Button testID="programs-local-confirm" kind="danger" label={tr('personal.admin.localConfirm')} disabled={a.busy} onPress={() => setLocal(false)} />
                      <Button testID="programs-local-cancel" kind="ghost" label={tr('common.cancel')} onPress={() => setLocalOff(false)} />
                    </View>
                  </Panel>
                ) : null}
              </>
            ) : null}
          </Section>
          {PERSONAL_RIGHTS.map((r) => (
            <Grant key={r} right={r} stored={data.grants[r]} busy={a.busy} onSave={(v) => save(r, v)} />
          ))}
          <Section title={tr('personal.admin.keys')} testID="programs-admin-keys">
            {data.keys.length ? null : <EmptyState>{tr('personal.admin.none')}</EmptyState>}
            {data.keys.map((k) => (
              <View key={k.id} testID={`admin-key-${k.id}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.divider }}>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, gap: 2 }}>
                  <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{k.name}</Text>
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>
                    {k.member}
                    {' · '}
                    {k.last_used_at ? tr('personal.lastUsed', { when: whenText(k.last_used_at, tr, locale) }) : tr('personal.neverUsed')}
                  </Text>
                </View>
                <ConfirmButton testID={`admin-key-${k.id}-revoke`} label={tr('personal.revoke')} confirm={tr('personal.revokeConfirm')} disabled={a.busy} onPress={() => void end(`keys/${k.id}`, tr('personal.admin.revoked'))} />
              </View>
            ))}
          </Section>
          <Section title={tr('personal.admin.connections')} testID="programs-admin-connections">
            {data.connections.length ? null : <EmptyState>{tr('personal.admin.connectionsNone')}</EmptyState>}
            {data.connections.map((c) => (
              <View key={c.id} testID={`admin-connection-${c.id}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.divider }}>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, gap: 2 }}>
                  <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{c.name}</Text>
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>
                    {[c.member, c.host, c.last_used_at ? tr('personal.lastUsed', { when: whenText(c.last_used_at, tr, locale) }) : tr('personal.neverUsed')].join(' · ')}
                  </Text>
                </View>
                <ConfirmButton
                  testID={`admin-connection-${c.id}-disconnect`}
                  label={tr('personal.connections.disconnect')}
                  confirm={tr('personal.connections.disconnectConfirm')}
                  disabled={a.busy}
                  onPress={() => void end(`connections/${c.id}`, tr('personal.admin.disconnected'))}
                />
              </View>
            ))}
          </Section>
        </>
      )}
    </AdminPage>
  );
}

/** Server der Anbieter, deren Assistenten sich über die Anmeldeseite verbinden dürfen. */
function Hosts({ hosts, ends, busy, onSave }: { hosts: string[]; ends: (list: string[]) => number; busy: boolean; onSave: (list: string[]) => Promise<boolean> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [draft, setDraft] = useState('');
  const host = parseHost(draft);
  return (
    <View testID="programs-hosts" style={{ gap: 8 }}>
      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('personal.admin.hosts')}</Text>
      <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr('personal.admin.hostsHelp')}</Text>
      {hosts.length ? null : <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('personal.admin.hostsNone')}</Text>}
      {hosts.map((h) => ({ h, n: ends(hosts.filter((x) => x !== h)) })).map(({ h, n }) => (
        <View key={h} testID={`host-${h}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
          <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, fontSize: FS.md, color: t.text }}>{h}</Text>
          <ConfirmButton testID={`host-${h}-remove`} label={tr('personal.admin.hostRemove')} confirm={n ? tr('personal.admin.hostRemoveEnds', { count: n }) : tr('personal.admin.hostRemoveConfirm')} disabled={busy} onPress={() => void onSave(hosts.filter((x) => x !== h))} />
        </View>
      ))}
      <TextField testID="host-new" label={tr('personal.admin.hostField')} placeholder="claude.ai" value={draft} onChangeText={setDraft} maxLength={253} autoCapitalize="none" autoCorrect={false} />
      {draft.trim() && !host ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('personal.admin.hostInvalid')}</Text> : null}
      <View style={{ alignSelf: 'flex-start' }}>
        <Button testID="host-add" kind="secondary" label={tr('personal.admin.hostAdd')} disabled={busy || !host || hosts.includes(host)} onPress={() => host && void onSave([...hosts, host]).then((ok) => ok && setDraft(''))} />
      </View>
    </View>
  );
}

/** Ein Recht: zugeklappt nur, wer es nutzen darf. Vier offene Auswahlen wären in einem Verein mit vielen Gruppen unlesbar. */
function Grant({ right, stored, busy, onSave }: { right: PersonalRight; stored: Access; busy: boolean; onSave: (a: Access) => Promise<boolean> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const [draft, setDraft] = useState(stored);
  const [open, setOpen] = useState(false);
  useEffect(() => setDraft(stored), [stored]);
  return (
    <Section title={tr(`personal.right.${right}`)} testID={`grant-${right}`}>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(`personal.rightHelp.${right}`, { events: terms.event.other, groups: terms.group.other })}</Text>
      <AccessPicker testID={`grant-${right}-picker`} value={draft} onChange={setDraft} closed={!open} />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {open ? (
          <>
            <Button testID={`grant-${right}-save`} label={tr('personal.admin.save')} disabled={busy || draft === stored} onPress={() => void onSave(draft).then((ok) => ok && setOpen(false))} />
            <Button kind="ghost" label={tr('common.cancel')} disabled={busy} onPress={() => (setDraft(stored), setOpen(false))} />
          </>
        ) : (
          <Button testID={`grant-${right}-edit`} kind="secondary" label={tr('personal.admin.edit')} a11yLabel={`${tr('personal.admin.edit')}: ${tr(`personal.right.${right}`)}`} onPress={() => setOpen(true)} />
        )}
      </View>
    </Section>
  );
}
