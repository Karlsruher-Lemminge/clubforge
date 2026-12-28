/**
 * Mitgliederquelle einrichten: Quelle, Adressen (easyVerein) oder Spalten (CSV), Gruppen, Vorschau. Felder und Gruppen
 * ermittelt der Server (`inspect`), niemand tippt sie ab. Übernommen wird erst am Ende, mit Löschschutz.
 */
import {
  chosenFields,
  type CsvColumns,
  CSV_ADDRESS_FIELDS,
  CSV_FIELDS,
  CSV_PHONE_FIELDS,
  fieldConfig,
  groupMapping,
  identityFieldsFromText,
  msg,
  MsgError,
  type SourceConfig,
  sourceFieldId,
  sourceFields,
  type SourceField,
  type SourceInspection,
  type SourceKind,
  type SourceState,
  type SyncRun,
} from '@clubforge/core';
import { Topic } from '../ui/admin-forms';
import { Check, ChevronDown, ChevronUp } from '../ui/icons';
import { type ReactNode, useEffect, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { BigNumber, Hint, Warning } from '../ui/admin';
import { FS } from '../ui/fonts';
import { Button, Chip, Group, ListRow, Loading, Section, SwitchRow, Text, TextField } from '../ui/kit';
import { ChoiceGrid } from '../ui/profile-kit';
import { accentText, CARD_RADIUS, choiceLook, useTheme } from '../ui/theme';
import type { SourceActions } from './actions';
import { BASE, download, pickFile, RunReport, whenUhr } from './report';

type Step = 'source' | 'fields' | 'columns' | 'groups' | 'preview';
type Pick = { kind: SourceKind; service: string | null };
/** `errorText` hielte einen einfachen Error für „keine Verbindung“. */
const failed = (r: SyncRun) => new MsgError(msg('admin.ms.runFailed', { error: r.error ?? r.status }));
type GroupRow = ReturnType<typeof groupMapping>[number];

export function SourceSetup({ src, state, onDone, onCancel, start }: { src: SourceActions; state: SourceState; onDone: () => void; onCancel?: () => void; start?: Pick }) {
  const { t: tr, locale } = useI18n();
  const t = useTheme();
  const { auth } = useSession();
  const { member: M, department: D } = useAllTerms();
  const { act, busy } = src;
  const [step, setStep] = useState<Step>('source');
  const [pick, setPick] = useState<Pick>(start ?? { kind: state.kind === 'none' ? 'easyverein' : state.kind, service: state.config.service_account ?? null });
  const [token, setToken] = useState('');
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [cols, setCols] = useState<CsvColumns | null>(null);
  const [seen, setSeen] = useState<SourceInspection | null>(state.inspected);
  const [fields, setFields] = useState<SourceField[]>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [groups, setGroups] = useState<GroupRow[]>([]);
  const [identity, setIdentity] = useState((state.config.identity_fields ?? []).map((f) => `${f.field} = ${f.provider}`).join('\n'));
  const [provision, setProvision] = useState(!!state.config.provision_zitadel);
  const [invite, setInvite] = useState(!!state.config.invite_new);
  const [preview, setPreview] = useState<SyncRun | null>(null);
  const [confirm, setConfirm] = useState(false);

  const { kind } = pick;
  const steps: Step[] = kind === 'easyverein' ? ['source', 'fields', 'groups', 'preview'] : kind === 'csv' ? ['source', 'columns', 'groups', 'preview'] : ['source', 'groups', 'preview'];
  const at = steps.indexOf(step);
  const same = state.kind === kind && (kind !== 'service' || state.config.service_account === pick.service);
  const needsToken = kind === 'easyverein' && !state.has_token && !token.trim();
  const service = state.services.find((s) => s.id === pick.service);

  const config = (over: Partial<SourceConfig> = {}): Partial<SourceConfig> => ({
    ...state.config,
    service_account: kind === 'service' ? pick.service : null,
    ...over,
  });

  const show = (found: SourceInspection, cfg: Partial<SourceConfig>) => {
    const list = sourceFields(cfg, found);
    setSeen(found);
    setFields(list);
    setChosen(chosenFields(cfg, list, !state.applied_at));
    setGroups(groupMapping(cfg, found, state.departments));
  };

  /** Quelle speichern und lesen, was sie enthält. */
  const inspect = async () => {
    const s = await src.save(kind, config(), token);
    setToken('');
    const r = await src.run({ inspect: true });
    if (r.status !== 'ok' || !r.report) throw failed(r);
    show(r.report as unknown as SourceInspection, s.config);
  };

  const readColumns = async () => {
    await src.save('csv', config());
    setCols(await auth.apiSend<CsvColumns>('POST', `${BASE}/csv-columns`, { csv }));
  };

  /** Auch „keine Spalte“ festhalten, sonst erkennt der Server die Überschrift wieder von selbst. */
  const csvFields = [...CSV_FIELDS, ...(state.config.import_address ? CSV_ADDRESS_FIELDS : []), ...(state.config.import_phone ? CSV_PHONE_FIELDS : [])];
  const columnChoice = () => Object.fromEntries(csvFields.map((f) => [f, cols?.columns[f] ?? '']));

  const inspectCsv = async () => {
    const s = await src.save('csv', config({ csv_columns: columnChoice() }));
    const r = await src.run({ inspect: true, csv });
    const found = r.report as unknown as SourceInspection | undefined;
    const bad = found?.errors?.[0];
    if (r.status !== 'ok' || !found) throw failed(r);
    if (bad) throw new MsgError(msg('admin.ms.csvLine', { line: bad.line ?? 1, error: bad.error }));
    show(found, s.config);
  };

  const calculate = async () => {
    setPreview(null);
    setConfirm(false);
    await src.save(kind, config({
      ...(kind === 'easyverein' ? fieldConfig(state.config, fields, chosen) : {}),
      ...(kind === 'csv' ? { csv_columns: columnChoice() } : {}),
      departments: Object.fromEntries(groups.flatMap((g) => (g.department ? [[g.name, g.department]] : []))),
      identity_fields: identityFieldsFromText(identity),
      provision_zitadel: provision,
      invite_new: provision && invite,
    }));
    setPreview(await src.run({ dry_run: true, ...(kind === 'csv' ? { csv } : {}) }));
  };

  const next = async () => {
    const work: Record<Step, () => Promise<unknown>> = {
      source: kind === 'csv' ? readColumns : inspect,
      fields: async () => undefined,
      columns: inspectCsv,
      groups: calculate,
      preview: async () => undefined,
    };
    if (step === 'groups') setStep('preview');
    if (await act(work[step])) setStep(steps[at + 1]);
  };

  const apply = async () => {
    const stats = preview?.stats;
    const ok = await act(async () => {
      if (!preview) return;
      const counted = confirm ? (stats?.deactivated ?? null) : null;
      if (kind !== 'csv' && !state.enabled) await src.enable(true);
      const r = await src.run({ dry_run: false, confirm_deactivations: counted, ...(kind === 'easyverein' ? {} : { from_run: preview.id }) });
      if (r.status !== 'ok') throw failed(r);
    }, tr('admin.ms.applied'));
    if (ok) onDone();
  };

  const missing = (cols?.required ?? []).filter((c) => !cols?.columns[c]);
  const blocked =
    busy ||
    (step === 'source' && (kind === 'none' || needsToken || (kind === 'csv' && !csv.trim()) || (kind === 'service' && !pick.service))) ||
    (step === 'columns' && missing.length > 0);

  return (
    <View testID="ms-setup" style={{ gap: 24 }}>
      <Steps steps={steps.map((s) => tr(`admin.ms.step.${s}`))} current={at} />

      {step === 'source' ? (
        <Section title={tr('admin.ms.source', { members: M.other })} testID="ms-source">
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            <SourceCard testID="ms-kind-easyverein" title="easyVerein" text={tr('admin.ms.sourceEasy')} on={kind === 'easyverein'} onPress={() => setPick({ kind: 'easyverein', service: null })} />
            {state.services.map((s) => (
              <SourceCard key={s.id} testID={`ms-kind-service-${s.id}`} title={s.name} text={tr('admin.ms.sourceService')} on={kind === 'service' && pick.service === s.id} onPress={() => setPick({ kind: 'service', service: s.id })} />
            ))}
            <SourceCard testID="ms-kind-csv" title={tr('admin.home.sourceCsv')} text={tr('admin.ms.sourceCsv')} on={kind === 'csv'} onPress={() => setPick({ kind: 'csv', service: null })} />
          </View>
          {state.kind === 'none' ? <Hint>{tr('admin.ms.sourceNoneNow', { members: M.other })}</Hint> : null}
          {state.enabled && !same ? <Warning testID="ms-switch">{tr('admin.ms.sourceSwitch')}</Warning> : null}

          {kind === 'easyverein' ? (
            <>
              <TextField
                testID="ms-token"
                label={tr('admin.ms.token')}
                help={state.has_token ? tr('admin.ms.tokenKeep', { when: whenUhr(state.token_set_at, locale) }) : tr('admin.ms.tokenHelp')}
                value={token}
                onChangeText={setToken}
                secureTextEntry
                autoCapitalize="none"
                autoComplete="off"
              />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                <Button testID="ms-test" kind="secondary" label={tr('admin.ms.test')} disabled={busy || needsToken} onPress={() => void act(inspect)} />
                <Text testID="ms-tested" accessibilityLiveRegion="polite" style={{ flexShrink: 1, fontSize: FS.sm, color: busy ? t.muted : t.text, fontWeight: '700' }}>
                  {busy ? tr('admin.ms.testing') : same && seen ? tr('admin.ms.tested', { members: seen.members, groups: seen.groups.length }) : ''}
                </Text>
              </View>
            </>
          ) : null}
          {kind === 'service' ? (
            <>
              <Hint>{tr('admin.ms.serviceHelp', { name: service?.name ?? tr('admin.ms.service') })}</Hint>
              <Hint testID="ms-delivered">{same && state.delivered_at ? tr('admin.ms.serviceDelivered', { when: whenUhr(state.delivered_at, locale) }) : tr('admin.ms.serviceWaiting')}</Hint>
              {!same ? <View style={{ alignItems: 'flex-start' }}><Button testID="ms-service-choose" kind="secondary" label={tr('common.save')} disabled={busy} onPress={() => void act(() => src.save('service', config()))} /></View> : null}
            </>
          ) : null}
          {kind === 'csv' ? (
            <>
              {Platform.OS === 'web' ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  <Button
                    testID="ms-csv-pick"
                    kind="secondary"
                    label={tr('admin.ms.pick')}
                    onPress={() =>
                      void pickFile().then((f) => {
                        if (!f) return;
                        setCsv(f.content);
                        setFileName(f.name);
                      })
                    }
                  />
                  <Button
                    testID="ms-csv-template"
                    kind="ghost"
                    label={tr('admin.ms.template')}
                    onPress={() =>
                      void act(async () => {
                        const tpl = await auth.apiGet<{ filename: string; content: string }>(`${BASE}/csv-template`);
                        download(tpl.filename, tpl.content);
                      })
                    }
                  />
                  {fileName ? <Text style={{ fontSize: FS.sm, color: t.text }}>{tr('admin.ms.csvReady', { name: fileName })}</Text> : null}
                </View>
              ) : null}
              <TextField testID="ms-csv" label={tr('admin.ms.csvPaste')} value={csv} onChangeText={(v) => { setCsv(v); setFileName(null); }} multiline numberOfLines={5} autoCapitalize="none" />
            </>
          ) : null}
        </Section>
      ) : null}

      {step === 'fields' ? (
        <Section title={tr('admin.ms.fields', { members: M.other })} testID="ms-fields">
          <Hint>{tr('admin.ms.fieldsHelp')}</Hint>
          <Group>
            {fields.map((f) => {
              const id = sourceFieldId(f);
              const filled = tr(f.key === 'custom' ? 'admin.ms.fieldCustom' : 'admin.ms.fieldFilled', { count: f.filled });
              const help =
                f.key === 'primary'
                  ? tr('admin.ms.fieldAlways', { text: filled })
                  : f.key === 'custom' && !f.suggested && f.filled
                    ? tr('admin.ms.fieldForeign', { text: filled })
                    : f.only
                      ? tr('admin.ms.fieldOnly', { text: filled, only: f.only })
                      : filled;
              return (
                <SwitchRow
                  key={id}
                  testID={`ms-field-${id}`}
                  label={f.key === 'custom' ? (f.field ?? '') : tr(`admin.ms.fieldName.${f.key}`)}
                  help={help}
                  value={chosen.has(id)}
                  disabled={f.key === 'primary'}
                  onChange={(on) => {
                    const c = new Set(chosen);
                    if (on) c.add(id);
                    else c.delete(id);
                    setChosen(c);
                  }}
                />
              );
            })}
          </Group>
          <Hint>{tr('admin.ms.fieldsGoogle')}</Hint>
        </Section>
      ) : null}

      {step === 'columns' && cols ? (
        <Section title={tr('admin.ms.columns')} testID="ms-columns">
          <Hint>{tr('admin.ms.columnsHelp')}</Hint>
          <Group>
            {csvFields.map((f) => (
              <PickRow
                key={f}
                testID={`ms-column-${f}`}
                title={tr(`admin.ms.column.${f}`)}
                value={cols.columns[f] ?? null}
                empty={tr(cols.required.includes(f) ? 'admin.ms.columnMissing' : 'admin.ms.columnNone')}
                warn={cols.required.includes(f)}
                options={cols.header.map((h) => ({ key: h, label: h }))}
                onChange={(h) => {
                  const columns = Object.fromEntries(Object.entries(cols.columns).filter(([k, v]) => k !== f && v !== h));
                  setCols({ ...cols, columns: h ? { ...columns, [f]: h } : columns });
                }}
              />
            ))}
          </Group>
        </Section>
      ) : null}

      {step === 'groups' ? (
        <Section title={tr('admin.ms.groups', { department: D.one })} testID="ms-groups">
          {!groups.length ? <Hint>{tr('admin.ms.groupsNone')}</Hint> : !state.departments.length ? <Hint>{tr('admin.ms.groupsNoDept', { departments: D.other })}</Hint> : (
            <>
              <Hint>{tr('admin.ms.groupsHelp')}</Hint>
              <Group>
                {groups.map((g, i) => (
                  <PickRow
                    key={`${g.name}/${i}`}
                    testID={`ms-group-${i}`}
                    title={g.name}
                    subtitle={g.count === null ? tr('admin.ms.groupOld') : tr('admin.ms.groupCount', { count: g.count })}
                    value={g.department}
                    empty={tr('admin.ms.groupOff')}
                    options={state.departments.map((d) => ({ key: d.id, label: d.name }))}
                    onChange={(d) => setGroups(groups.map((x, j) => (j === i ? { ...x, department: d } : x)))}
                  />
                ))}
              </Group>
            </>
          )}
          <More title={tr('admin.ms.more2')} testID="ms-more">
            {kind === 'easyverein' ? (
              <TextField testID="ms-identity-fields" label={tr('admin.ms.identityFields')} help={tr('admin.ms.identityFieldsHelp')} value={identity} onChangeText={setIdentity} multiline autoCapitalize="none" />
            ) : null}
            <SwitchRow testID="ms-provision" label={tr('admin.ms.provision')} help={tr('admin.ms.provisionHelp', { member: M.one })} value={provision} onChange={setProvision} />
            {provision ? <SwitchRow testID="ms-invite" label={tr('admin.ms.invite')} help={tr('admin.ms.inviteHelp')} value={invite} onChange={setInvite} /> : null}
          </More>
        </Section>
      ) : null}

      {step === 'preview' ? (
        busy && !preview ? (
          <Loading spinner label={tr('admin.ms.computing')} />
        ) : preview ? (
          <Preview run={preview}>
            {kind === 'easyverein' ? (
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.ms.often')}</Text>
                <ChoiceGrid
                  label={tr('admin.ms.often')}
                  value={String(state.config.interval_hours ?? 24) as '1' | '6' | '24'}
                  onChange={(v) => void act(() => src.save(state.kind, { ...state.config, interval_hours: Number(v) as 1 | 6 | 24 }))}
                  options={(['24', '6', '1'] as const).map((k) => ({ key: k, label: tr(`admin.ms.interval${k}`), testID: `ms-interval-${k}` }))}
                />
              </View>
            ) : null}
            {preview.stats.would_abort ? (
              <SwitchRow
                testID="ms-confirm"
                label={tr('admin.ms.confirm', { count: preview.stats.deactivated ?? 0 })}
                help={tr('admin.ms.confirmHelp', { limit: preview.stats.deactivate_limit ?? 0, before: preview.stats.active_before ?? 0, members: M.other })}
                value={confirm}
                onChange={setConfirm}
              />
            ) : (
              <Hint>{tr('admin.ms.guardHelp')}</Hint>
            )}
          </Preview>
        ) : null
      ) : null}

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 }}>
        {at > 0 ? (
          <Button testID="ms-back" kind="secondary" label={tr('admin.ms.back')} disabled={busy} onPress={() => { src.clear(); setStep(steps[at - 1]); }} />
        ) : onCancel ? (
          <Button testID="ms-cancel" kind="ghost" label={tr('admin.ms.cancelEdit')} disabled={busy} onPress={onCancel} />
        ) : (
          <View />
        )}
        {step !== 'preview' ? (
          <Button testID="ms-next" label={tr('admin.ms.next')} disabled={blocked} onPress={() => void next()} />
        ) : preview?.status === 'ok' ? (
          <Button testID="ms-apply" label={tr(kind === 'csv' ? 'admin.ms.applyNow' : 'admin.ms.applyOn')} disabled={busy || (!!preview.stats.would_abort && !confirm)} onPress={() => void apply()} />
        ) : (
          <Button testID="ms-again" label={tr('admin.ms.again')} disabled={busy} onPress={() => void act(calculate)} />
        )}
      </View>
      {step === 'source' && state.kind !== 'none' ? (
        <View style={{ alignItems: 'flex-start' }}>
          <Button testID="ms-kind-none" kind="ghost" label={tr('admin.ms.sourceNone')} disabled={busy} onPress={() => void act(() => src.save('none', state.config)).then((ok) => ok && setPick({ kind: 'easyverein', service: null }))} />
        </View>
      ) : null}
    </View>
  );
}

/** Vorschau: Zahlen, wer sich danach anmelden kann, alle Änderungen zum Aufklappen. */
function Preview({ run, children }: { run: SyncRun; children: ReactNode }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const s = run.stats;
  const conflicts = run.report?.conflicts ?? [];
  const none = conflicts.filter((c) => c.kind === 'no_email');
  const shared = conflicts.filter((c) => c.kind === 'duplicate_email');
  const all = s.active_after ?? 0;
  const numbers = [['new', s.new], ['updated', s.updated], ['deactivated', s.deactivated]] as const;
  return (
    <>
      {run.status === 'ok' ? (
        <Section title={tr('admin.ms.changes')} testID="ms-preview">
          <Hint>{tr('admin.ms.changesHelp')}</Hint>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {numbers.map(([key, n]) => (
              <View key={key} testID={`ms-number-${key}`} style={{ flexGrow: 1, flexBasis: 110, gap: 2, padding: 12, borderRadius: CARD_RADIUS, backgroundColor: t.surface }}>
                <BigNumber value={n ?? 0} size={34} color={n && key === 'deactivated' ? t.signal : n ? t.text : t.muted} />
                <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(`admin.ms.statLabel.${key}`)}</Text>
              </View>
            ))}
          </View>
          <Group>
            <Expand
              testID="ms-can-login"
              title={s.can_login === all ? tr('admin.ms.canLoginAll', { all }) : tr('admin.ms.canLogin', { count: s.can_login ?? 0, all })}
              subtitle={none.length ? tr('admin.ms.noAddress', { count: none.length }) : undefined}
              lines={none.map((c) => c.detail)}
            />
            {shared.length ? <Expand testID="ms-shared" title={tr('admin.ms.sharedAddress', { count: shared.length })} subtitle={tr('admin.ms.sharedHelp')} lines={shared.map((c) => `${c.email}: ${c.detail}`)} /> : null}
          </Group>
        </Section>
      ) : null}
      {children}
      {run.status === 'ok' ? (
        <More title={tr('admin.ms.details')} testID="ms-details">
          <RunReport run={run} />
        </More>
      ) : (
        <RunReport run={run} />
      )}
    </>
  );
}

export function Expand({ title, subtitle, lines, testID }: { title: string; subtitle?: string; lines: string[]; testID: string }) {
  const { t: tr } = useI18n();
  const t = useTheme();
  const [open, setOpen] = useState(false);
  if (!lines.length) return <ListRow testID={testID} title={title} subtitle={subtitle} />;
  return (
    <Topic testID={testID} title={title} sub={subtitle} open={open} onToggle={() => setOpen(!open)}>
      <View testID={`${testID}-list`} style={{ gap: 4 }}>
        {lines.slice(0, 100).map((l, i) => (
          <Text key={i} style={{ fontSize: FS.sm, color: t.text }}>{l}</Text>
        ))}
        {lines.length > 100 ? <Hint>{tr('admin.ms.more', { count: lines.length - 100 })}</Hint> : null}
      </View>
    </Topic>
  );
}

function More({ title, children, testID }: { title: string; children: ReactNode; testID: string }) {
  const [open, setOpen] = useState(false);
  const t = useTheme();
  const Icon = open ? ChevronUp : ChevronDown;
  return (
    <View style={{ gap: 12 }}>
      <Pressable testID={testID} accessibilityRole="button" aria-expanded={open} accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: accentText(t) }}>{title}</Text>
        <Icon size={18} color={accentText(t)} strokeWidth={2.2} />
      </Pressable>
      {open ? children : null}
    </View>
  );
}

/** Zeile mit einer Auswahl, die sich darunter öffnet. */
function PickRow({ title, subtitle, value, empty, warn, options, onChange, testID }: { title: string; subtitle?: string; value: string | null; empty: string; warn?: boolean; options: { key: string; label: string }[]; onChange: (key: string | null) => void; testID: string }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const label = options.find((o) => o.key === value)?.label ?? value;
  const set = (key: string | null) => {
    onChange(key);
    setOpen(false);
  };
  return (
    <View>
      <ListRow
        testID={testID}
        title={title}
        subtitle={subtitle}
        chevron={false}
        onPress={() => setOpen(!open)}
        accessibilityLabel={`${title}: ${label ?? empty}`}
        trailing={
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 200 }}>
            <Text style={{ flexShrink: 1, fontSize: FS.md, color: label ? t.text : warn ? t.danger : t.muted }}>{label ?? empty}</Text>
            {open ? <ChevronUp size={18} color={t.muted} /> : <ChevronDown size={18} color={t.muted} />}
          </View>
        }
      />
      {open ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 14, paddingTop: 6, paddingBottom: 14 }}>
          {options.map((o) => (
            <Chip key={o.key} testID={`${testID}-${o.key}`} label={o.label} selected={o.key === value} onPress={() => set(o.key)} />
          ))}
          {!warn ? <Chip testID={`${testID}-none`} label={empty} selected={value === null} onPress={() => set(null)} /> : null}
        </View>
      ) : null}
    </View>
  );
}

function SourceCard({ title, text, on, onPress, testID }: { title: string; text: string; on: boolean; onPress: () => void; testID: string }) {
  const t = useTheme();
  const look = choiceLook(t, on);
  return (
    <Pressable
      testID={testID}
      accessibilityRole="radio"
      accessibilityState={{ checked: on }}
      aria-checked={on}
      onPress={onPress}
      style={{ flexGrow: 1, flexBasis: 200, padding: 14, gap: 4, borderRadius: CARD_RADIUS, ...look.box }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text style={{ flexShrink: 1, fontSize: FS.lg - 1, fontWeight: '700', color: look.ink }}>{title}</Text>
        {on ? <Check size={18} color={look.ink} strokeWidth={2.6} /> : null}
      </View>
      <Text style={{ fontSize: FS.sm, color: on ? look.ink : t.muted }}>{text}</Text>
    </Pressable>
  );
}

/** Schritte der Einrichtung als Leiste; Wechsel über „Zurück“ und „Weiter“, weil jeder Schritt auf dem vorigen baut. */
function Steps({ steps, current }: { steps: string[]; current: number }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [scrolled, setScrolled] = useState(current);
  useEffect(() => {
    if (scrolled === current) return;
    setScrolled(current);
    if (Platform.OS === 'web') document.querySelector('[data-testid="ms-steps"]')?.scrollIntoView({ block: 'center' });
  }, [current, scrolled]);
  return (
    <View testID="ms-steps" accessibilityLabel={tr('admin.ms.step.label')} style={{ flexDirection: 'row', gap: 8 }}>
      {steps.map((label, i) => (
        <View key={label} style={{ flex: 1, minWidth: 0, gap: 6 }} aria-current={i === current ? 'step' : undefined}>
          <View style={{ height: 4, borderRadius: 2, backgroundColor: i === current ? accentText(t) : i < current ? t.text : t.divider }} />
          <Text numberOfLines={1} style={{ fontSize: FS.sm, fontWeight: i === current ? '700' : '400', color: i <= current ? t.text : t.muted }}>{`${i + 1}. ${label}`}</Text>
        </View>
      ))}
    </View>
  );
}
