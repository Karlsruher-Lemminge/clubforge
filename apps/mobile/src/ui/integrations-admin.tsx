/**
 * Verwaltung › Integrationen (SPEC-plattform § 4.4): Dienstkonten mit Rechten und optionaler Rudel-Beschränkung, Tokens
 * (nur einmal sichtbar), Webhook-Abos (Geheimnis nur einmal sichtbar), Zustell-Log und Erweiterungsdaten je Namespace.
 * Nur Vereins-Admins, nur online über `/api/v1/admin/integrations`. Der Inhalt steckt in `IntegrationsPanel`, damit ihn
 * der Admin-Bereich ohne eigene Kopfzeile einhängen kann; `app/admin/integrationen.tsx` ist die eigenständige Seite.
 */
import { dateLocale, fmtDay, fmtTime, type Locale } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, ScrollView, Share, StyleSheet, View } from 'react-native';

import { useTerms } from '../clubs/branding';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { AddPanel, CheckRow, GroupPicker } from './admin-forms';
import { FS, MONO } from './fonts';
import { ChevronDown } from './icons';
import { Button, Chip, ConfirmButton, EmptyState, Section, Segmented, StatusPill, Tag, Text, TextField } from './kit';
import { CARD_RADIUS, useTheme } from './theme';

interface TokenInfo {
  id: string;
  prefix: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  use_count: number;
}
interface WebhookInfo {
  id: string;
  url: string;
  event_types: string[];
  failures: number;
  disabled_at: string | null;
  disabled_reason: string | null;
}
interface AccountInfo {
  id: string;
  name: string;
  scopes: string[];
  rudel_id: string | null;
  rudel_name: string | null;
  disabled_at: string | null;
  tokens: TokenInfo[];
  webhooks: WebhookInfo[];
  /** Eigene Termine (`events:write`); `events_blocked_at`: Notbremse gezogen */
  events?: number;
  events_blocked_at?: string | null;
  /** Konto eines Plugins: verwaltet wird es unter Verwaltung › Plugins */
  plugin?: boolean;
}
interface Overview {
  accounts: AccountInfo[];
  namespaces: { namespace: string; records: number; updated_at: string | null }[];
  scopes: { scope: string; label: string }[];
  events: { type: string; scope: string | null; label: string }[];
}
interface Delivery {
  id: string;
  account_id: string;
  event_type: string;
  status: 'pending' | 'sent' | 'failed' | 'suppressed' | 'cancelled';
  reason: string | null;
  attempts: number;
  last_status: number | null;
  last_error: string | null;
  created_at: string;
  url: string;
}
/** Einmal sichtbares Geheimnis (Token oder Webhook-Geheimnis) zu einem Konto */
interface Secret {
  accountId: string;
  kind: 'token' | 'secret';
  value: string;
}

const BASE = '/api/v1/admin/integrations';
const NS = /^[a-z][a-z0-9-]{1,39}$/;
const Q_INTEGRATION_RUDEL = `SELECT id, name FROM rudel WHERE kind <> 'all_members' AND archived_at IS NULL AND visibility <> 'private' ORDER BY name`;

type Tr = ReturnType<typeof useI18n>['t'];

export function whenText(iso: string | null, tr: Tr, locale: Locale): string {
  if (!iso) return '–';
  const dl = dateLocale(locale);
  return tr('admin.when', { day: fmtDay(iso, dl), time: fmtTime(iso, dl) });
}

/** `body`: eigener Satz, z. B. für Plugins */
export function SecretBox({ s, onDone, body }: { s: Pick<Secret, 'kind' | 'value'>; onDone: () => void; body?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (Platform.OS === 'web') await navigator.clipboard.writeText(s.value);
    else await Share.share({ message: s.value });
    setCopied(true);
  };
  const title = s.kind === 'token' ? tr('admin.integrations.tokenTitle') : tr('admin.integrations.secretTitle');
  return (
    <View
      testID={s.kind === 'token' ? 'token-shown' : 'secret-shown'}
      accessibilityRole="alert"
      style={[styles.secret, { borderColor: t.text, backgroundColor: t.surface2 }]}
    >
      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{body ?? tr('admin.integrations.secretBody', { title })}</Text>
      <Text
        testID={s.kind === 'token' ? 'token-value' : 'secret-value'}
        selectable
        style={[styles.code, { fontSize: FS.sm + 1, color: t.text, backgroundColor: t.bg, fontFamily: MONO }]}
      >
        {s.value}
      </Text>
      <View style={styles.row}>
        <Button label={copied ? tr('admin.integrations.copied') : tr('admin.integrations.copy')} onPress={() => void copy()} />
        <Button testID="secret-done" kind="secondary" label={tr('admin.integrations.hide')} onPress={onDone} />
      </View>
    </View>
  );
}

/** Stand einer Zustellung als Marke: zugestellt ruhig, fehlgeschlagen in Signalfarbe. */
function DeliveryMark({ status }: { status: Delivery['status'] }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const label = tr(`admin.integrations.status.${status}`);
  if (status === 'failed') return <StatusPill label={label} color={t.signal} />;
  if (status === 'sent') return <Tag label={label} tone="chip" />;
  if (status === 'pending') return <Tag label={label} tone="muted" />;
  return <Tag label={label} tone="outline" />;
}

/** Zustell-Log als Tabelle; am Handy waagerecht scrollbar (Entwurf „Startblock“). */
function DeliveryLog({ log, busy, onAgain }: { log: Delivery[]; busy: boolean; onAgain: (id: string) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const head = { fontSize: FS.sm, color: t.muted };
  return (
    <View style={[styles.table, { borderColor: t.divider }]}>
      <ScrollView horizontal showsHorizontalScrollIndicator contentContainerStyle={{ minWidth: '100%' }}>
        <View style={{ minWidth: 840, flexGrow: 1 }}>
          <View style={styles.tr}>
            <Text style={[head, styles.colMain]}>{tr('admin.integrations.colEvent')}</Text>
            <Text style={[head, styles.colWhen]}>{tr('admin.integrations.colTime')}</Text>
            <Text style={[head, styles.colNum]}>{tr('admin.integrations.colAttempts')}</Text>
            <Text style={[head, styles.colAnswer]}>{tr('admin.integrations.colAnswer')}</Text>
            <Text style={[head, styles.colState]}>{tr('admin.integrations.colStatus')}</Text>
            <View style={styles.colAgain} />
          </View>
          {log.map((d) => {
            const answer = [d.last_status ? `HTTP ${d.last_status}` : null, d.last_error, d.reason].filter(Boolean).join(' · ') || '–';
            return (
              <View key={d.id} testID={`delivery-${d.id}`} style={[styles.tr, { borderTopWidth: 1, borderTopColor: t.divider }]}>
                <View style={styles.colMain}>
                  <Text style={{ fontSize: FS.sm + 1, fontWeight: '700', color: t.text }}>{d.event_type}</Text>
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>{d.url.replace(/^https?:\/\//, '').split('/')[0]}</Text>
                </View>
                <Text style={[styles.colWhen, { fontSize: FS.sm + 1, color: t.muted, fontVariant: ['tabular-nums'] }]}>{whenText(d.created_at, tr, locale)}</Text>
                <Text
                  accessibilityLabel={tr('admin.integrations.attempts', { count: d.attempts })}
                  style={[styles.colNum, { fontSize: FS.sm + 1, color: t.text, fontVariant: ['tabular-nums'] }]}
                >
                  {d.attempts}
                </Text>
                <Text style={[styles.colAnswer, { fontSize: FS.sm + 1, color: t.muted }]}>{answer}</Text>
                <View style={styles.colState}>
                  <DeliveryMark status={d.status} />
                </View>
                <View style={styles.colAgain}>
                  {d.status === 'pending' ? null : <Button testID={`delivery-again-${d.id}`} kind="secondary" label={tr('admin.integrations.again')} disabled={busy} onPress={() => onAgain(d.id)} />}
                </View>
              </View>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}

/** Notbremse für Termine: was geschah und der Knopf, der sie löst (auch in Verwaltung › Plugins) */
export function EventsBlocked({ id, busy, onRelease }: { id: string; busy: boolean; onRelease: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View testID={`events-blocked-${id}`} style={{ gap: 8, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.signal }}>
      <Text style={{ fontSize: FS.sm + 1, lineHeight: 21, color: t.text }}>{tr('admin.integrations.eventsBlocked')}</Text>
      <View style={{ alignSelf: 'flex-start' }}>
        <ConfirmButton testID={`events-release-${id}`} label={tr('admin.integrations.eventsRelease')} confirm={tr('admin.integrations.eventsReleaseConfirm')} disabled={busy} onPress={onRelease} />
      </View>
    </View>
  );
}

/** Beim Entfernen eines Kontos oder Plugins mit eigenen Terminen: bleiben sie, oder entfallen die künftigen? */
export function EventsFate({ id, count, value, onChange }: { id: string; count: number; value: 'keep' | 'cancel'; onChange: (v: 'keep' | 'cancel') => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.integrations.eventsFate', { count })}</Text>
      <Segmented
        radio
        label={tr('admin.integrations.eventsFate', { count })}
        value={value}
        onChange={(k) => onChange(k === 'cancel' ? 'cancel' : 'keep')}
        options={[
          { key: 'keep', label: tr('admin.integrations.eventsKeep'), testID: `events-keep-${id}` },
          { key: 'cancel', label: tr('admin.integrations.eventsCancel'), testID: `events-cancel-${id}` },
        ]}
      />
    </View>
  );
}

export function IntegrationsPanel() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const g = useTerms();
  const { auth } = useSession();
  // private Rudel sieht kein Dienstkonto (SPEC.md § 4.1 Regel 2), also auch keine Beschränkung darauf
  const { data: rudel } = useQuery<{ id: string; name: string }>(Q_INTEGRATION_RUDEL);
  const [data, setData] = useState<Overview | null>(null);
  const [log, setLog] = useState<Delivery[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<Secret | null>(null);

  const load = useCallback(async () => {
    try {
      const [o, d] = await Promise.all([auth.apiGet<Overview>(BASE), auth.apiGet<{ deliveries: Delivery[] }>(`${BASE}/deliveries?limit=50`)]);
      setData(o);
      setLog(d.deliveries);
    } catch (e) {
      setError(errorText(e));
    }
  }, [auth, errorText]);
  useEffect(() => void load(), [load]);

  const send = async <T,>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T | null> => {
    setBusy(true);
    setError(null);
    try {
      const r = await auth.apiSend<T>(method, `${BASE}${path}`, body);
      await load();
      return r;
    } catch (e) {
      setError(errorText(e));
      return null;
    } finally {
      setBusy(false);
    }
  };

  if (!data) return error ? <Text testID="admin-error" style={{ color: t.danger }}>{error}</Text> : null;

  return (
    <View testID="integrations-panel" style={{ gap: 24 }}>
      <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23, maxWidth: 820 }}>{tr('admin.integrations.intro', { scope: g.a.acc })}</Text>
      {error ? <Text testID="admin-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}

      <Section title={tr('admin.integrations.accounts')} testID="integration-accounts">
        <View style={{ gap: 10 }}>
          {data.accounts.length === 0 ? <EmptyState>{tr('admin.integrations.none')}</EmptyState> : null}
          {data.accounts.map((a) => a.plugin ? (
            <PluginAccount key={a.id} a={a} />
          ) : (
            <AccountCard
              key={a.id}
              a={a}
              events={data.events}
              busy={busy}
              secret={secret?.accountId === a.id ? secret : null}
              onSecret={setSecret}
              send={send}
            />
          ))}
        </View>
      </Section>

      <NewAccount scopes={data.scopes} rudel={rudel} busy={busy} onCreate={(body) => send<{ id: string }>('POST', '/accounts', body)} />

      <Section title={tr('admin.integrations.log')} testID="integration-deliveries">
        {log.length === 0 ? <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.integrations.noDelivery')}</Text> : <DeliveryLog log={log} busy={busy} onAgain={(id) => void send('POST', `/deliveries/${id}/retry`)} />}
      </Section>

      <Section title={tr('admin.integrations.data')} testID="integration-namespaces">
        <View style={{ gap: 8, maxWidth: 760 }}>
          <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.integrations.dataHint', { groups: g.other })}</Text>
          {data.namespaces.length === 0 ? (
            <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.integrations.noData')}</Text>
          ) : (
            data.namespaces.map((n) => (
              <View key={n.namespace} testID={`namespace-${n.namespace}`} style={[styles.item, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0 }}>
                  <Text style={{ fontSize: FS.sm + 1, color: t.text, fontFamily: MONO }}>{n.namespace}</Text>
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>
                    {tr('admin.integrations.records', { items: tr('common.items', { count: n.records }), when: whenText(n.updated_at, tr, locale) })}
                  </Text>
                </View>
                <ConfirmButton
                  testID={`namespace-delete-${n.namespace}`}
                  label={tr('common.delete')}
                  confirm={tr('admin.integrations.deleteAll')}
                  disabled={busy}
                  onPress={() => void send('DELETE', `/namespaces/${n.namespace}`)}
                />
              </View>
            ))
          )}
        </View>
      </Section>
    </View>
  );
}

function ScopePicker({ scopes, value, onChange, testID }: { scopes: Overview['scopes']; value: string[]; onChange: (v: string[]) => void; testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [ns, setNs] = useState('');
  const toggle = (s: string) => onChange(value.includes(s) ? value.filter((x) => x !== s) : [...value, s]);
  const ext = value.filter((s) => s.startsWith('ext:write:'));
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.integrations.rights')}</Text>
      <View style={{ borderWidth: 1, borderColor: t.border, borderRadius: CARD_RADIUS, overflow: 'hidden', backgroundColor: t.surface }}>
        {[...scopes, ...ext.map((s) => ({ scope: s, label: tr('admin.integrations.extRemove', { ns: s.slice(10) }) }))].map((s, i) => (
          <View key={s.scope} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: t.divider }}>
            <CheckRow testID={`${testID}-${s.scope}`} label={s.label} checked={value.includes(s.scope)} onChange={() => toggle(s.scope)} />
          </View>
        ))}
      </View>
      <View style={[styles.row, { alignItems: 'flex-end' }]}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 }}>
          <TextField testID={`${testID}-ns`} label={tr('admin.integrations.ns')} help={tr('admin.integrations.nsHelp')} value={ns} onChangeText={setNs} maxLength={40} autoCapitalize="none" />
        </View>
        <View style={{ marginBottom: 26 }}>
          <Button
            testID={`${testID}-ns-add`}
            kind="secondary"
            label={tr('admin.add')}
            disabled={!NS.test(ns) || value.includes(`ext:write:${ns}`)}
            onPress={() => {
              onChange([...value, `ext:write:${ns}`]);
              setNs('');
            }}
          />
        </View>
      </View>
    </View>
  );
}

function NewAccount({
  scopes,
  rudel,
  busy,
  onCreate,
}: {
  scopes: Overview['scopes'];
  rudel: { id: string; name: string }[];
  busy: boolean;
  onCreate: (body: { name: string; scopes: string[]; rudel_id: string | null }) => Promise<unknown>;
}) {
  const { t: tr } = useI18n();
  const g = useTerms();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [limited, setLimited] = useState(false);
  const [rudelId, setRudelId] = useState<string | null>(null);
  return (
    <View testID="integration-new" style={{ maxWidth: 760 }}>
      <AddPanel testID="integration-add" label={tr('admin.integrations.new')} open={open} onOpen={setOpen}>
        <View style={{ gap: 14 }}>
          <TextField testID="integration-name" label={tr('admin.name')} help={tr('admin.integrations.nameHelp')} value={name} onChangeText={setName} maxLength={60} />
          <ScopePicker testID="integration-scope" scopes={scopes} value={chosen} onChange={setChosen} />
          <Segmented
            radio
            label={tr('admin.integrations.area')}
            value={limited ? 'group' : 'club'}
            onChange={(k) => (setLimited(k === 'group'), setRudelId(null))}
            options={[
              { key: 'club', label: tr('admin.integrations.wholeClub'), testID: 'integration-rudel-none' },
              { key: 'group', label: tr('admin.integrations.oneGroup', { group: g.a.nom }), testID: 'integration-rudel-one' },
            ]}
          />
          {limited ? <GroupPicker single testID="integration-groups" itemTestID="integration-rudel" groups={rudel} value={rudelId ? [rudelId] : []} onChange={([id]) => setRudelId(id ?? null)} /> : null}
          <View style={{ alignSelf: 'flex-start' }}>
            <Button
              testID="integration-create"
              label={tr('admin.create')}
              disabled={busy || !name.trim() || (limited && !rudelId)}
              onPress={() =>
                void onCreate({ name: name.trim(), scopes: chosen, rudel_id: rudelId }).then((r) => {
                  if (r) {
                    setName('');
                    setChosen([]);
                    setLimited(false);
                    setRudelId(null);
                    setOpen(false);
                  }
                })
              }
            />
          </View>
        </View>
      </AddPanel>
    </View>
  );
}

function PluginAccount({ a }: { a: AccountInfo }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View testID={`account-${a.id}`} style={[styles.item, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{a.name}</Text>
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.integrations.managedByPlugin')}</Text>
      </View>
      <Button kind="secondary" testID={`account-plugin-${a.id}`} label={tr('admin.integrations.toPlugins')} onPress={() => router.push('/admin/plugins' as never)} />
    </View>
  );
}

function SubHead({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
      {children}
    </Text>
  );
}

function AccountCard({
  a,
  events,
  busy,
  secret,
  onSecret,
  send,
}: {
  a: AccountInfo;
  events: Overview['events'];
  busy: boolean;
  secret: Secret | null;
  onSecret: (s: Secret | null) => void;
  send: <T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown) => Promise<T | null>;
}) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  // Aufgeklappt ist der Normalfall; zuklappen hilft bei vielen Konten (Entwurf: Konto als aufklappbare Fläche)
  const [open, setOpen] = useState(true);
  const [days, setDays] = useState<30 | 90 | 365>(90);
  const [url, setUrl] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [hook, setHook] = useState(false);
  const [fate, setFate] = useState<'keep' | 'cancel'>('keep');
  const allowed = events.filter((e) => e.scope === null || a.scopes.includes(e.scope));
  const live = a.tokens.filter((k) => !k.revoked_at && (!k.expires_at || k.expires_at > new Date().toISOString()));
  const rights = a.scopes.length ? a.scopes.join(', ') : tr('admin.integrations.noRights');
  const scope = a.rudel_name ? tr('admin.integrations.onlyGroup', { group: g.one, name: a.rudel_name }) : tr('admin.integrations.whole');
  return (
    <View testID={`account-${a.id}`} style={[styles.card, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
      <Pressable
        testID={`account-expand-${a.id}`}
        onPress={() => setOpen(!open)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }} aria-expanded={open}
        style={({ pressed }) => [styles.cardHead, pressed && { backgroundColor: t.surface2 }]}
      >
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180, minWidth: 0, gap: 2 }}>
          <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>{a.name}</Text>
          <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{rights + scope}</Text>
        </View>
        {a.disabled_at ? <Tag label={tr('admin.integrations.offPill')} tone="signal" /> : <Tag label={tr('admin.integrations.onPill')} tone="chip" />}
        <View style={open ? { transform: [{ rotate: '180deg' }] } : undefined}>
          <ChevronDown size={20} color={t.muted} strokeWidth={2.2} />
        </View>
      </Pressable>

      {open ? (
        <View style={[styles.cardBody, { borderTopColor: t.divider }]}>
          {secret ? <SecretBox s={secret} onDone={() => onSecret(null)} /> : null}
          {a.events_blocked_at ? <EventsBlocked id={a.id} busy={busy} onRelease={() => void send('POST', `/accounts/${a.id}/release-events`)} /> : null}

          <View style={{ gap: 8 }}>
            <SubHead>{tr('admin.integrations.tokens')}</SubHead>
            {a.tokens.map((k) => (
              <View key={k.id} testID={`token-${k.id}`} style={[styles.inner, { backgroundColor: t.bg }]}>
                <Text style={{ fontSize: FS.sm + 1, color: k.revoked_at ? t.muted : t.text, fontFamily: MONO }}>{`${k.prefix}…`}</Text>
                <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0, fontSize: FS.sm, color: t.muted }}>
                  {k.revoked_at
                    ? tr('admin.integrations.revoked', { when: whenText(k.revoked_at, tr, locale) })
                    : tr('admin.integrations.tokenMeta', { until: whenText(k.expires_at, tr, locale), used: whenText(k.last_used_at, tr, locale), count: k.use_count })}
                </Text>
                {k.revoked_at ? null : (
                  <ConfirmButton testID={`token-revoke-${k.id}`} label={tr('admin.integrations.revoke')} confirm={tr('admin.integrations.revoke')} disabled={busy} onPress={() => void send('DELETE', `/tokens/${k.id}`)} />
                )}
              </View>
            ))}
            <View style={[styles.row, { gap: 6, alignItems: 'center' }]}>
              <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.integrations.validFor')}</Text>
              <Segmented
                radio
                compact
                label={tr('admin.integrations.validFor')}
                value={String(days)}
                onChange={(k) => setDays(Number(k) as 30 | 90 | 365)}
                options={([30, 90, 365] as const).map((d) => ({ key: String(d), label: tr('admin.integrations.days', { count: d }) }))}
              />
              <Button
                testID={`token-create-${a.id}`}
                label={live.length ? tr('admin.integrations.anotherToken') : tr('admin.integrations.newToken')}
                disabled={busy}
                onPress={() =>
                  void send<{ token: string }>('POST', `/accounts/${a.id}/tokens`, { days }).then((r) => r && onSecret({ accountId: a.id, kind: 'token', value: r.token }))
                }
              />
            </View>
          </View>

          <View style={{ gap: 8 }}>
            <SubHead>{tr('admin.integrations.webhooks')}</SubHead>
            {a.webhooks.map((w) => (
              <View key={w.id} testID={`webhook-${w.id}`} style={[styles.inner, { backgroundColor: t.bg }]}>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 260, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontSize: FS.sm + 1, color: t.text }}>{w.url}</Text>
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>{w.event_types.join(', ')}</Text>
                  {w.failures ? <Text style={{ fontSize: FS.sm, color: t.signal }}>{tr('admin.integrations.failures', { count: w.failures })}</Text> : null}
                  {w.disabled_reason ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{w.disabled_reason}</Text> : null}
                </View>
                <View style={[styles.row, { gap: 6 }]}>
                  {w.disabled_at ? null : <Button testID={`webhook-test-${w.id}`} kind="secondary" label={tr('admin.integrations.test')} disabled={busy} onPress={() => void send('POST', `/webhooks/${w.id}/test`)} />}
                  <Button
                    kind="secondary"
                    label={w.disabled_at ? tr('admin.enable') : tr('admin.pause')}
                    disabled={busy}
                    onPress={() => void send('PATCH', `/webhooks/${w.id}`, { enabled: !!w.disabled_at })}
                  />
                  <ConfirmButton testID={`webhook-delete-${w.id}`} label={tr('common.delete')} confirm={tr('common.delete')} disabled={busy} onPress={() => void send('DELETE', `/webhooks/${w.id}`)} />
                </View>
              </View>
            ))}
            <AddPanel testID={`webhook-add-${a.id}`} label={tr('admin.integrations.newWebhook')} open={hook} onOpen={setHook}>
              <TextField testID={`webhook-url-${a.id}`} label={tr('admin.address')} help={tr('admin.integrations.urlHelp')} value={url} onChangeText={setUrl} maxLength={1000} placeholder="https://…" keyboardType="url" inputMode="url" autoCapitalize="none" autoCorrect={false} />
              <View style={[styles.row, { gap: 6 }]}>
                {allowed.map((e) => (
                  <Chip
                    key={e.type}
                    testID={`webhook-type-${a.id}-${e.type}`}
                    label={e.label}
                    selected={types.includes(e.type)}
                    onPress={() => setTypes(types.includes(e.type) ? types.filter((x) => x !== e.type) : [...types, e.type])}
                  />
                ))}
              </View>
              <View style={{ alignSelf: 'flex-start' }}>
                <Button
                  testID={`webhook-create-${a.id}`}
                  kind="secondary"
                  label={tr('admin.integrations.subscribe')}
                  disabled={busy || !url.startsWith('https://') || types.length === 0}
                  onPress={() =>
                    void send<{ secret: string }>('POST', `/accounts/${a.id}/webhooks`, { url: url.trim(), event_types: types }).then((r) => {
                      if (!r) return;
                      onSecret({ accountId: a.id, kind: 'secret', value: r.secret });
                      setUrl('');
                      setTypes([]);
                      setHook(false);
                    })
                  }
                />
              </View>
            </AddPanel>
          </View>

          {a.events ? <EventsFate id={a.id} count={a.events} value={fate} onChange={setFate} /> : null}
          <View style={[styles.row, styles.footer, { borderTopColor: t.divider }]}>
            <Button
              testID={`account-toggle-${a.id}`}
              kind="secondary"
              label={a.disabled_at ? tr('admin.enable') : tr('admin.disable')}
              disabled={busy}
              onPress={() => void send('PATCH', `/accounts/${a.id}`, { disabled: !a.disabled_at })}
            />
            <ConfirmButton testID={`account-delete-${a.id}`} label={tr('admin.integrations.deleteAccount')} confirm={tr('admin.integrations.deleteForever')} disabled={busy} onPress={() => void send('DELETE', `/accounts/${a.id}${a.events ? `?events=${fate}` : ''}`)} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  secret: { padding: 16, borderRadius: CARD_RADIUS, borderWidth: 2, gap: 10 },
  code: { paddingVertical: 10, paddingHorizontal: 12, borderRadius: CARD_RADIUS },
  card: { borderRadius: CARD_RADIUS, overflow: 'hidden' },
  cardHead: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingVertical: 14, paddingHorizontal: 16 },
  cardBody: { borderTopWidth: 1, paddingTop: 14, paddingHorizontal: 16, paddingBottom: 16, gap: 18 },
  inner: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: CARD_RADIUS },
  footer: { borderTopWidth: 1, paddingTop: 12 },
  item: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: CARD_RADIUS },
  table: { borderWidth: 1, borderRadius: CARD_RADIUS, overflow: 'hidden' },
  tr: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14 },
  colMain: { flex: 3, minWidth: 0 },
  colWhen: { flex: 2, minWidth: 0 },
  colNum: { width: 72 },
  colAnswer: { flex: 2, minWidth: 0 },
  colState: { width: 130 },
  colAgain: { width: 150 },
});
