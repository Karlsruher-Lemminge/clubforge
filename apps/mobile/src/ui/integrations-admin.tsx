/**
 * Verwaltung › Integrationen (SPEC-plattform § 4.4): Dienstkonten mit Rechten und optionaler Rudel-Beschränkung, Tokens
 * (nur einmal sichtbar), Webhook-Abos (Geheimnis nur einmal sichtbar), Zustell-Log und Erweiterungsdaten je Namespace.
 * Nur Vereins-Admins, nur online über `/api/v1/admin/integrations`. Der Inhalt steckt in `IntegrationsPanel`, damit ihn
 * der Admin-Bereich ohne eigene Kopfzeile einhängen kann; `app/admin/integrationen.tsx` ist die eigenständige Seite.
 */
import { dateLocale, fmtDay, fmtTime, type Locale } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useState } from 'react';
import { Platform, Share, View } from 'react-native';

import { useTerms } from '../clubs/branding';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { FS } from './fonts';
import { Button, Card, Chip, ConfirmButton, EmptyState, Group, ListRow, Section, StatusPill, Text, TextField } from './kit';
import { useTheme } from './theme';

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

function whenText(iso: string | null, tr: Tr, locale: Locale): string {
  if (!iso) return '–';
  const dl = dateLocale(locale);
  return tr('admin.when', { day: fmtDay(iso, dl), time: fmtTime(iso, dl) });
}

function SecretBox({ s, onDone }: { s: Secret; onDone: () => void }) {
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
    <Card testID={s.kind === 'token' ? 'token-shown' : 'secret-shown'} style={{ gap: 8, borderColor: t.signal, borderWidth: 2 }}>
      <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('admin.integrations.secretBody', { title })}</Text>
      <Text testID={s.kind === 'token' ? 'token-value' : 'secret-value'} selectable style={{ fontSize: FS.sm, color: t.text, fontFamily: Platform.OS === 'web' ? 'monospace' : undefined }}>
        {s.value}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button kind="secondary" label={copied ? tr('admin.integrations.copied') : tr('admin.integrations.copy')} onPress={() => void copy()} />
        <Button testID="secret-done" kind="ghost" label={tr('admin.integrations.hide')} onPress={onDone} />
      </View>
    </Card>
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
    <View testID="integrations-panel" style={{ maxWidth: 720, gap: 20 }}>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.integrations.intro', { scope: g.a.acc })}</Text>
      {error ? <Text testID="admin-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}

      <NewAccount scopes={data.scopes} rudel={rudel} busy={busy} onCreate={(body) => send<{ id: string }>('POST', '/accounts', body)} />

      {data.accounts.length === 0 ? <EmptyState>{tr('admin.integrations.none')}</EmptyState> : null}
      {data.accounts.map((a) => (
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

      <Section title={tr('admin.integrations.log')} testID="integration-deliveries">
        {log.length === 0 ? (
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.integrations.noDelivery')}</Text>
        ) : (
          <Group>
            {log.map((d) => (
              <ListRow
                key={d.id}
                testID={`delivery-${d.id}`}
                chevron={false}
                title={`${d.event_type} → ${d.url.replace(/^https?:\/\//, '').split('/')[0]}`}
                subtitle={[whenText(d.created_at, tr, locale), tr('admin.integrations.attempts', { count: d.attempts }), d.last_status ? `HTTP ${d.last_status}` : null, d.last_error, d.reason]
                  .filter(Boolean)
                  .join(' · ')}
                trailing={<StatusPill label={tr(`admin.integrations.status.${d.status}`)} color={d.status === 'sent' ? t.going : d.status === 'pending' ? t.maybe : t.danger} />}
              />
            ))}
          </Group>
        )}
      </Section>

      <Section title={tr('admin.integrations.data')} testID="integration-namespaces">
        {data.namespaces.length === 0 ? (
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.integrations.noData')}</Text>
        ) : (
          <Group>
            {data.namespaces.map((n) => (
              <ListRow
                key={n.namespace}
                testID={`namespace-${n.namespace}`}
                chevron={false}
                title={n.namespace}
                subtitle={tr('admin.integrations.records', { items: tr('common.items', { count: n.records }), when: whenText(n.updated_at, tr, locale) })}
                trailing={
                  <ConfirmButton
                    testID={`namespace-delete-${n.namespace}`}
                    label={tr('common.delete')}
                    confirm={tr('admin.integrations.deleteAll')}
                    disabled={busy}
                    onPress={() => void send('DELETE', `/namespaces/${n.namespace}`)}
                  />
                }
              />
            ))}
          </Group>
        )}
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
      <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('admin.integrations.rights')}</Text>
      {scopes.map((s) => (
        <Chip key={s.scope} testID={`${testID}-${s.scope}`} label={s.label} selected={value.includes(s.scope)} onPress={() => toggle(s.scope)} />
      ))}
      {ext.map((s) => (
        <Chip key={s} testID={`${testID}-${s}`} label={tr('admin.integrations.extRemove', { ns: s.slice(10) })} selected onPress={() => toggle(s)} />
      ))}
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
        <View style={{ flex: 1 }}>
          <TextField testID={`${testID}-ns`} label={tr('admin.integrations.ns')} help={tr('admin.integrations.nsHelp')} value={ns} onChangeText={setNs} maxLength={40} autoCapitalize="none" />
        </View>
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
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [rudelId, setRudelId] = useState<string | null>(null);
  return (
    <Section title={tr('admin.integrations.new')} testID="integration-new">
      <TextField testID="integration-name" label={tr('admin.name')} help={tr('admin.integrations.nameHelp')} value={name} onChangeText={setName} maxLength={60} />
      <ScopePicker testID="integration-scope" scopes={scopes} value={chosen} onChange={setChosen} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Chip testID="integration-rudel-none" label={tr('admin.integrations.wholeClub')} selected={rudelId === null} onPress={() => setRudelId(null)} />
        {rudel.map((r) => (
          <Chip key={r.id} testID={`integration-rudel-${r.id}`} label={tr('admin.integrations.onlyName', { name: r.name })} selected={rudelId === r.id} onPress={() => setRudelId(r.id)} />
        ))}
      </View>
      <Button
        testID="integration-create"
        label={tr('admin.create')}
        disabled={busy || !name.trim()}
        onPress={() =>
          void onCreate({ name: name.trim(), scopes: chosen, rudel_id: rudelId }).then((r) => {
            if (r) {
              setName('');
              setChosen([]);
              setRudelId(null);
            }
          })
        }
      />
    </Section>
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
  const [days, setDays] = useState<30 | 90 | 365>(90);
  const [url, setUrl] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const allowed = events.filter((e) => e.scope === null || a.scopes.includes(e.scope));
  const live = a.tokens.filter((k) => !k.revoked_at && (!k.expires_at || k.expires_at > new Date().toISOString()));
  const rights = a.scopes.length ? a.scopes.join(', ') : tr('admin.integrations.noRights');
  const scope = a.rudel_name ? tr('admin.integrations.onlyGroup', { group: g.one, name: a.rudel_name }) : tr('admin.integrations.whole');
  return (
    <Section
      title={a.name}
      testID={`account-${a.id}`}
      action={a.disabled_at ? <StatusPill label={tr('admin.integrations.offPill')} color={t.danger} /> : <StatusPill label={tr('admin.integrations.onPill')} color={t.going} />}
    >
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{rights + scope}</Text>
      {secret ? <SecretBox s={secret} onDone={() => onSecret(null)} /> : null}

      <Group>
        {a.tokens.map((k) => (
          <ListRow
            key={k.id}
            testID={`token-${k.id}`}
            chevron={false}
            title={`${k.prefix}…`}
            subtitle={
              k.revoked_at
                ? tr('admin.integrations.revoked', { when: whenText(k.revoked_at, tr, locale) })
                : tr('admin.integrations.tokenMeta', { until: whenText(k.expires_at, tr, locale), used: whenText(k.last_used_at, tr, locale), count: k.use_count })
            }
            trailing={
              k.revoked_at ? null : (
                <ConfirmButton testID={`token-revoke-${k.id}`} label={tr('admin.integrations.revoke')} confirm={tr('admin.integrations.revoke')} disabled={busy} onPress={() => void send('DELETE', `/tokens/${k.id}`)} />
              )
            }
          />
        ))}
      </Group>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        {([30, 90, 365] as const).map((d) => (
          <Chip key={d} label={tr('admin.integrations.days', { count: d })} selected={days === d} onPress={() => setDays(d)} />
        ))}
        <Button
          testID={`token-create-${a.id}`}
          label={live.length ? tr('admin.integrations.anotherToken') : tr('admin.integrations.newToken')}
          disabled={busy}
          onPress={() =>
            void send<{ token: string }>('POST', `/accounts/${a.id}/tokens`, { days }).then((r) => r && onSecret({ accountId: a.id, kind: 'token', value: r.token }))
          }
        />
      </View>

      <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('admin.integrations.webhooks')}</Text>
      {a.webhooks.length ? (
        <Group>
          {a.webhooks.map((w) => (
            <ListRow
              key={w.id}
              testID={`webhook-${w.id}`}
              chevron={false}
              title={w.url}
              subtitle={[w.event_types.join(', '), w.failures ? tr('admin.integrations.failures', { count: w.failures }) : null, w.disabled_reason].filter(Boolean).join(' · ')}
              trailing={
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Button
                    kind="secondary"
                    label={w.disabled_at ? tr('admin.enable') : tr('admin.pause')}
                    disabled={busy}
                    onPress={() => void send('PATCH', `/webhooks/${w.id}`, { enabled: !!w.disabled_at })}
                  />
                  <ConfirmButton testID={`webhook-delete-${w.id}`} label={tr('common.delete')} confirm={tr('common.delete')} disabled={busy} onPress={() => void send('DELETE', `/webhooks/${w.id}`)} />
                </View>
              }
            />
          ))}
        </Group>
      ) : null}
      <TextField testID={`webhook-url-${a.id}`} label={tr('admin.address')} help={tr('admin.integrations.urlHelp')} value={url} onChangeText={setUrl} maxLength={1000} keyboardType="url" inputMode="url" autoCapitalize="none" autoCorrect={false} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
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
          })
        }
      />

      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button
          testID={`account-toggle-${a.id}`}
          kind="secondary"
          label={a.disabled_at ? tr('admin.enable') : tr('admin.disable')}
          disabled={busy}
          onPress={() => void send('PATCH', `/accounts/${a.id}`, { disabled: !a.disabled_at })}
        />
        <ConfirmButton testID={`account-delete-${a.id}`} label={tr('admin.integrations.deleteAccount')} confirm={tr('admin.integrations.deleteForever')} disabled={busy} onPress={() => void send('DELETE', `/accounts/${a.id}`)} />
      </View>
    </Section>
  );
}
