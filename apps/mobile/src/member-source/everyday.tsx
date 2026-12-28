/** Mitgliederquelle im Alltag: Stand, was zu tun ist, wer hineinkommt, letzte Läufe. */
import { type AddressCheck, PROFILE_FIELDS, profileFieldsOf, runSummary, type SourceState, type SyncRun } from '@clubforge/core';
import { useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig } from '../club-config';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { BigNumber, Hint } from '../ui/admin';
import { FS } from '../ui/fonts';
import { Button, Group, ListRow, Section, SwitchRow, Tag, Text, TextField } from '../ui/kit';
import { CARD_RADIUS, useTheme } from '../ui/theme';
import type { SourceActions } from './actions';
import { BASE, RunReport, runStatusLabel, runTitle, whenUhr } from './report';
import { SourceTodo } from './todo';

export function SourceEveryday({ src, state, onEdit }: { src: SourceActions; state: SourceState; onEdit: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const M = useAllTerms().member;
  const { act, busy } = src;
  const [run, setRun] = useState<SyncRun | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [email, setEmail] = useState('');
  const [probe, setProbe] = useState<AddressCheck | null>(null);

  const csv = state.kind === 'csv';
  const name = state.kind === 'easyverein' ? 'easyVerein' : (state.services.find((s) => s.id === state.config.service_account)?.name ?? tr('admin.ms.service'));
  const { active, seen, no_email } = state.access;
  // Die Schalter wirken nur mit dem Profilfeld (Server: cf_address_import, cf_phone_import); ein Dienst liefert beides nicht
  const fields = profileFieldsOf(useClubConfig(), PROFILE_FIELDS);
  const takeover = [
    { id: 'address', key: 'import_address', offered: fields.includes('address') },
    { id: 'phone', key: 'import_phone', offered: fields.includes('phone') },
    { id: 'birthday', key: 'import_birthday', offered: fields.includes('birthday') },
    { id: 'traits', key: 'import_traits', offered: true },
  ] as const;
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
          <Hint>{tr('admin.ms.lastSync', { when: whenUhr(state.applied_at, locale) })}</Hint>
          {state.kind === 'service' && state.delivered_at ? <Hint>{tr('admin.ms.serviceDelivered', { when: whenUhr(state.delivered_at, locale) })}</Hint> : null}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {state.kind === 'easyverein' ? <Button testID="ms-sync-now" label={tr('admin.ms.syncNow')} disabled={busy || !state.enabled} onPress={() => void sync()} /> : null}
          <Button testID="ms-edit" kind={csv ? 'primary' : 'secondary'} label={tr(csv ? 'admin.ms.newFile' : 'admin.ms.edit')} disabled={busy} onPress={onEdit} />
        </View>
        <Group>
          {!csv ? <SwitchRow testID="ms-enabled" label={tr('admin.ms.hourly')} help={tr('admin.ms.hourlyOn')} value={state.enabled} disabled={busy} onChange={(v) => void act(() => src.enable(v))} /> : null}
          {state.kind === 'service' ? null : takeover.map(({ id, key, offered }) => {
            const on = !!state.config[key];
            return (
              <SwitchRow
                key={id}
                testID={`ms-${id}`}
                label={tr(`admin.ms.${id}`)}
                help={tr(!offered ? (on ? `admin.ms.${id}Hidden` : `admin.ms.${id}NoField`) : csv ? `admin.ms.${id}Csv` : `admin.ms.${id}Help`)}
                value={on}
                // ausschalten geht immer: nur so lässt sich Übernommenes löschen
                disabled={busy || (!offered && !on)}
                onChange={(v) => void act(() => src.save(state.kind, { ...state.config, [key]: v }))}
              />
            );
          })}
        </Group>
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

      <SourceTodo src={src} active={active} noEmail={no_email} source={csv ? tr('admin.ms.csvName') : name} />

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
