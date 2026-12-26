/** Mitgliederquelle im Alltag: Stand, was zu tun ist, wer hineinkommt, letzte Läufe. */
import { type AddressCheck, runSummary, type SourceState, type SyncRun } from '@clubforge/core';
import { useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { BigNumber, Hint } from '../ui/admin';
import { FS } from '../ui/fonts';
import { Button, Group, ListRow, Section, SwitchRow, Tag, Text, TextField } from '../ui/kit';
import { CARD_RADIUS, useTheme } from '../ui/theme';
import type { SourceActions } from './actions';
import { BASE, ConflictRow, RunReport, runStatusLabel, runTitle, whenUhr } from './report';
import { Expand } from './setup';

export function SourceEveryday({ src, state, onEdit }: { src: SourceActions; state: SourceState; onEdit: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const M = useAllTerms().member;
  const { act, busy, conflicts } = src;
  const [run, setRun] = useState<SyncRun | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [email, setEmail] = useState('');
  const [probe, setProbe] = useState<AddressCheck | null>(null);
  const [nobody, setNobody] = useState<string[] | null>(null);

  const csv = state.kind === 'csv';
  const name = state.kind === 'easyverein' ? 'easyVerein' : (state.services.find((s) => s.id === state.config.service_account)?.name ?? tr('admin.ms.service'));
  // Fehlende Adressen stehen als eine Zeile da, nicht als Konflikt je Person
  const todo = conflicts.filter((c) => c.kind !== 'no_email');
  const { active, seen, no_email } = state.access;
  const held = run?.status === 'aborted' ? run : null;

  const open = (r: SyncRun) => {
    setConfirm(false);
    setRun(r);
  };
  const sync = () => act(async () => open(await src.run({ dry_run: false })));
  /** Löschschutz: mit bestätigter Zahl noch einmal. Ein Dienst liefert nicht auf Zuruf, deshalb die letzte Lieferung. */
  const force = () =>
    act(async () => {
      const count = held?.stats.deactivated ?? 0;
      const from = state.kind === 'service' ? { from_run: (await src.run({ dry_run: true })).id } : {};
      open(await src.run({ dry_run: false, confirm_deactivations: count, ...from }));
    });
  const check = () => act(async () => setProbe(await auth.apiSend<AddressCheck>('POST', `${BASE}/check-address`, { email })));

  const hit = probe?.members[0];
  return (
    <View testID="ms-everyday" style={{ gap: 28 }}>
      <View style={{ gap: 12 }}>
        <View style={{ gap: 2 }}>
          <Text testID="ms-state" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
            {csv ? tr('admin.ms.csvState') : tr(state.enabled ? 'admin.ms.connected' : 'admin.ms.paused', { name })}
          </Text>
          <Hint>{tr('admin.ms.lastSync', { when: whenUhr(state.applied_at, tr, locale) })}</Hint>
          {state.kind === 'service' && state.delivered_at ? <Hint>{tr('admin.ms.serviceDelivered', { when: whenUhr(state.delivered_at, tr, locale) })}</Hint> : null}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {state.kind === 'easyverein' ? <Button testID="ms-sync-now" label={tr('admin.ms.syncNow')} disabled={busy || !state.enabled} onPress={() => void sync()} /> : null}
          <Button testID="ms-edit" kind={csv ? 'primary' : 'secondary'} label={tr(csv ? 'admin.ms.newFile' : 'admin.ms.edit')} disabled={busy} onPress={onEdit} />
        </View>
        {!csv ? (
          <Group>
            <SwitchRow testID="ms-enabled" label={tr('admin.ms.hourly')} help={tr('admin.ms.hourlyOn')} value={state.enabled} disabled={busy} onChange={(v) => void act(() => src.enable(v))} />
          </Group>
        ) : null}
      </View>

      {run ? <RunReport run={run} /> : null}
      {held ? (
        <View style={{ gap: 10 }}>
          <Group>
            <SwitchRow
              testID="ms-confirm"
              label={tr('admin.ms.confirm', { count: held.stats.deactivated ?? 0 })}
              help={tr('admin.ms.confirmHelp', { limit: held.stats.deactivate_limit ?? 0, before: held.stats.active_before ?? 0, members: M.other })}
              value={confirm}
              onChange={setConfirm}
            />
          </Group>
          <View style={{ alignItems: 'flex-start' }}>
            <Button testID="ms-force" kind="danger" label={tr('admin.ms.applyAnyway')} disabled={busy || !confirm} onPress={() => void force()} />
          </View>
        </View>
      ) : null}

      <Section title={tr('admin.ms.todo')} testID="ms-conflicts">
        {!todo.length && !no_email ? <Hint>{tr('admin.ms.todoNone')}</Hint> : null}
        {no_email ? (
          <Group>
            {nobody ? (
              <Expand testID="ms-no-email" title={tr('admin.ms.noAddressTodo', { count: no_email })} subtitle={tr('admin.ms.noAddressHelp')} lines={nobody} />
            ) : (
              <ListRow
                testID="ms-no-email"
                chevron={false}
                title={tr('admin.ms.noAddressTodo', { count: no_email })}
                subtitle={tr('admin.ms.noAddressHelp')}
                trailing={
                  <Button
                    testID="ms-no-email-show"
                    kind="secondary"
                    label={tr('admin.ms.show')}
                    disabled={busy}
                    onPress={() => void act(async () => setNobody((await auth.apiGet<{ members: { name: string }[] }>(`${BASE}/without-address`)).members.map((m) => m.name)))}
                  />
                }
              />
            )}
          </Group>
        ) : null}
        {todo.map((c) => (
          <ConflictRow
            key={c.id}
            c={c}
            busy={busy}
            onResolve={async (member, reason) => {
              await act(async () => {
                await auth.apiSend('POST', `${BASE}/conflicts/${c.id}/resolve`, { member_id: member, reason });
                await src.load();
              }, tr('admin.ms.resolved'));
            }}
          />
        ))}
      </Section>

      <Section title={tr('admin.ms.access')} testID="ms-access">
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          {([['accessCan', active - no_email], ['accessSeen', seen], ['accessNone', no_email]] as const).map(([key, n]) => (
            <View key={key} style={{ flexGrow: 1, flexBasis: 110, gap: 2, padding: 12, borderRadius: CARD_RADIUS, backgroundColor: t.surface }}>
              <BigNumber value={n} size={34} color={n ? t.text : t.muted} />
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(`admin.ms.${key}`)}</Text>
            </View>
          ))}
        </View>
        <TextField testID="ms-probe" label={tr('admin.ms.probe')} placeholder="name@example.org" value={email} onChangeText={(v) => { setEmail(v); setProbe(null); }} autoCapitalize="none" keyboardType="email-address" autoComplete="off" onSubmitEditing={() => void check()} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
          <Button testID="ms-probe-go" kind="secondary" label={tr('admin.ms.probeGo')} disabled={busy || !email.includes('@')} onPress={() => void check()} />
          <Text testID="ms-probe-result" accessibilityLiveRegion="polite" style={{ flex: 1, minWidth: 200, fontSize: FS.md, color: t.text }}>
            {probe ? [tr(`admin.ms.probeState.${probe.state}`, { names: probe.members.map((m) => m.name).join(', ') }), hit && probe.members.length === 1 && hit.email !== probe.email ? tr('admin.ms.probeStored', { email: hit.email }) : ''].filter(Boolean).join(' ') : ''}
          </Text>
        </View>
      </Section>

      {state.runs.length ? (
        <Section title={tr('admin.ms.runs')} testID="ms-runs">
          <Group>
            {state.runs.map((r) => (
              <ListRow
                key={r.id}
                testID={`ms-run-${r.id}`}
                title={runTitle(r, tr, locale)}
                subtitle={r.error ?? runSummary(r.stats, locale)}
                trailing={<Tag tone={r.status === 'ok' ? 'chip' : r.status === 'queued' || r.status === 'running' ? 'outline' : 'signal'} label={runStatusLabel(r.status, tr)} />}
                onPress={() => void act(async () => open(await auth.apiGet<SyncRun>(`${BASE}/runs/${r.id}`)))}
              />
            ))}
          </Group>
        </Section>
      ) : null}
    </View>
  );
}
