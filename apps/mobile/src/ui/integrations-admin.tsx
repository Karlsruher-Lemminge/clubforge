/**
 * Verwaltung › Integrationen (SPEC-plattform § 4.4): Dienstkonten mit Rechten und optionaler Rudel-Beschränkung, Tokens
 * (nur einmal sichtbar), Webhook-Abos (Geheimnis nur einmal sichtbar), Zustell-Log und Erweiterungsdaten je Namespace.
 * Nur Vereins-Admins, nur online über `/api/v1/admin/integrations`. Der Inhalt steckt in `IntegrationsPanel`, damit ihn
 * der Admin-Bereich ohne eigene Kopfzeile einhängen kann; `app/admin/integrationen.tsx` ist die eigenständige Seite.
 */
import { fmtDay, fmtTime } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useState } from 'react';
import { Platform, Share, View } from 'react-native';

import { useTerms } from '../clubs/branding';
import { errorText } from '../online';
import { useSession } from '../session';
import { FS } from './fonts';
import { Button, Card, Chip, EmptyState, Group, ListRow, Section, StatusPill, Text, TextField } from './kit';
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
const when = (iso: string | null) => (iso ? `${fmtDay(iso)}, ${fmtTime(iso)}` : '–');
const NS = /^[a-z][a-z0-9-]{1,39}$/;
const STATUS_LABEL: Record<Delivery['status'], string> = {
  pending: 'wartet',
  sent: 'zugestellt',
  failed: 'fehlgeschlagen',
  suppressed: 'verworfen',
  cancelled: 'abgebrochen (Abo oder Recht entfallen)',
};
const Q_INTEGRATION_RUDEL = `SELECT id, name FROM rudel WHERE kind <> 'all_members' AND archived_at IS NULL AND visibility <> 'private' ORDER BY name`;

/** Knopf, der vor einer endgültigen Aktion einmal nachfragt. */
function ConfirmButton({ label, confirm, onPress, disabled, testID }: { label: string; confirm: string; onPress: () => void; disabled?: boolean; testID?: string }) {
  const t = useTheme();
  const [armed, setArmed] = useState(false);
  return armed ? (
    <View style={{ flexDirection: 'row', gap: 6 }}>
      <Button testID={`${testID}-confirm`} kind="danger" label={confirm} disabled={disabled} onPress={() => (setArmed(false), onPress())} />
      <Button kind="ghost" label="Abbrechen" onPress={() => setArmed(false)} />
    </View>
  ) : (
    <Button testID={testID} kind="ghost" color={t.danger} label={label} disabled={disabled} onPress={() => setArmed(true)} />
  );
}

function SecretBox({ s, onDone }: { s: Secret; onDone: () => void }) {
  const t = useTheme();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (Platform.OS === 'web') await navigator.clipboard.writeText(s.value);
    else await Share.share({ message: s.value });
    setCopied(true);
  };
  return (
    <Card testID={s.kind === 'token' ? 'token-shown' : 'secret-shown'} style={{ gap: 8, borderColor: t.signal, borderWidth: 2 }}>
      <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>
        {s.kind === 'token' ? 'Neues Token' : 'Geheimnis für die Signatur'}: nur jetzt sichtbar. Gespeichert wird nur ein Hash.
      </Text>
      <Text testID={s.kind === 'token' ? 'token-value' : 'secret-value'} selectable style={{ fontSize: FS.sm, color: t.text, fontFamily: Platform.OS === 'web' ? 'monospace' : undefined }}>
        {s.value}
      </Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button kind="secondary" label={copied ? 'Kopiert' : 'Kopieren'} onPress={() => void copy()} />
        <Button testID="secret-done" kind="ghost" label="Ausblenden" onPress={onDone} />
      </View>
    </Card>
  );
}

export function IntegrationsPanel() {
  const t = useTheme();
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
  }, [auth]);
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
      <Text style={{ fontSize: FS.sm, color: t.muted }}>
        Externe Werkzeuge greifen mit einem Token über die Integrations-API zu und bekommen Ereignisse per Webhook. Was ein Dienstkonto darf, legen seine Rechte fest;
        auf {g.a.acc} beschränkt, sieht und schreibt es nur dort. Doku: /api/v1/integration/docs
      </Text>
      {error ? <Text testID="admin-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}

      <NewAccount scopes={data.scopes} rudel={rudel} busy={busy} onCreate={(body) => send<{ id: string }>('POST', '/accounts', body)} />

      {data.accounts.length === 0 ? <EmptyState>Noch kein Dienstkonto.</EmptyState> : null}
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

      <Section title="Zustell-Log" testID="integration-deliveries">
        {log.length === 0 ? (
          <Text style={{ fontSize: FS.sm, color: t.muted }}>Noch keine Webhook-Zustellung.</Text>
        ) : (
          <Group>
            {log.map((d) => (
              <ListRow
                key={d.id}
                testID={`delivery-${d.id}`}
                chevron={false}
                title={`${d.event_type} → ${d.url.replace(/^https?:\/\//, '').split('/')[0]}`}
                subtitle={[when(d.created_at), `${d.attempts} Versuch${d.attempts === 1 ? '' : 'e'}`, d.last_status ? `HTTP ${d.last_status}` : null, d.last_error, d.reason]
                  .filter(Boolean)
                  .join(' · ')}
                trailing={<StatusPill label={STATUS_LABEL[d.status]} color={d.status === 'sent' ? t.going : d.status === 'pending' ? t.maybe : t.danger} />}
              />
            ))}
          </Group>
        )}
      </Section>

      <Section title="Erweiterungsdaten" testID="integration-namespaces">
        {data.namespaces.length === 0 ? (
          <Text style={{ fontSize: FS.sm, color: t.muted }}>Keine Daten von Integrationen gespeichert.</Text>
        ) : (
          <Group>
            {data.namespaces.map((n) => (
              <ListRow
                key={n.namespace}
                testID={`namespace-${n.namespace}`}
                chevron={false}
                title={n.namespace}
                subtitle={`${n.records} ${n.records === 1 ? 'Eintrag' : 'Einträge'}, zuletzt ${when(n.updated_at)}`}
                trailing={
                  <ConfirmButton
                    testID={`namespace-delete-${n.namespace}`}
                    label="Löschen"
                    confirm="Alle löschen"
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
  const [ns, setNs] = useState('');
  const toggle = (s: string) => onChange(value.includes(s) ? value.filter((x) => x !== s) : [...value, s]);
  const ext = value.filter((s) => s.startsWith('ext:write:'));
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>Rechte</Text>
      {scopes.map((s) => (
        <Chip key={s.scope} testID={`${testID}-${s.scope}`} label={s.label} selected={value.includes(s.scope)} onPress={() => toggle(s.scope)} />
      ))}
      {ext.map((s) => (
        <Chip key={s} testID={`${testID}-${s}`} label={`Erweiterungsdaten schreiben: ${s.slice(10)} (entfernen)`} selected onPress={() => toggle(s)} />
      ))}
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
        <View style={{ flex: 1 }}>
          <TextField testID={`${testID}-ns`} label="Namespace für Erweiterungsdaten" help="z. B. halle (Kleinbuchstaben, Ziffern, Bindestrich)" value={ns} onChangeText={setNs} maxLength={40} autoCapitalize="none" />
        </View>
        <Button
          testID={`${testID}-ns-add`}
          kind="secondary"
          label="Hinzufügen"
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
  const [name, setName] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [rudelId, setRudelId] = useState<string | null>(null);
  return (
    <Section title="Dienstkonto anlegen" testID="integration-new">
      <TextField testID="integration-name" label="Name" help="Erscheint als Absender „Integration …“" value={name} onChangeText={setName} maxLength={60} />
      <ScopePicker testID="integration-scope" scopes={scopes} value={chosen} onChange={setChosen} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Chip testID="integration-rudel-none" label="Ganzer Verein" selected={rudelId === null} onPress={() => setRudelId(null)} />
        {rudel.map((r) => (
          <Chip key={r.id} testID={`integration-rudel-${r.id}`} label={`Nur ${r.name}`} selected={rudelId === r.id} onPress={() => setRudelId(r.id)} />
        ))}
      </View>
      <Button
        testID="integration-create"
        label="Anlegen"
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
  const g = useTerms();
  const [days, setDays] = useState<30 | 90 | 365>(90);
  const [url, setUrl] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const allowed = events.filter((e) => e.scope === null || a.scopes.includes(e.scope));
  const live = a.tokens.filter((k) => !k.revoked_at && (!k.expires_at || k.expires_at > new Date().toISOString()));
  return (
    <Section
      title={a.name}
      testID={`account-${a.id}`}
      action={a.disabled_at ? <StatusPill label="abgeschaltet" color={t.danger} /> : <StatusPill label="aktiv" color={t.going} />}
    >
      <Text style={{ fontSize: FS.sm, color: t.muted }}>
        {(a.scopes.length ? a.scopes.join(', ') : 'keine Rechte') + (a.rudel_name ? ` · nur ${g.one} ${a.rudel_name}` : ' · ganzer Verein')}
      </Text>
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
                ? `widerrufen ${when(k.revoked_at)}`
                : `gültig bis ${when(k.expires_at)} · zuletzt benutzt ${when(k.last_used_at)} · ${k.use_count} Anfragen`
            }
            trailing={
              k.revoked_at ? null : (
                <ConfirmButton testID={`token-revoke-${k.id}`} label="Widerrufen" confirm="Widerrufen" disabled={busy} onPress={() => void send('DELETE', `/tokens/${k.id}`)} />
              )
            }
          />
        ))}
      </Group>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        {([30, 90, 365] as const).map((d) => (
          <Chip key={d} label={`${d} Tage`} selected={days === d} onPress={() => setDays(d)} />
        ))}
        <Button
          testID={`token-create-${a.id}`}
          label={live.length ? 'Weiteres Token' : 'Token erzeugen'}
          disabled={busy}
          onPress={() =>
            void send<{ token: string }>('POST', `/accounts/${a.id}/tokens`, { days }).then((r) => r && onSecret({ accountId: a.id, kind: 'token', value: r.token }))
          }
        />
      </View>

      <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>Webhooks</Text>
      {a.webhooks.length ? (
        <Group>
          {a.webhooks.map((w) => (
            <ListRow
              key={w.id}
              testID={`webhook-${w.id}`}
              chevron={false}
              title={w.url}
              subtitle={[w.event_types.join(', '), w.failures ? `${w.failures} Fehlversuche in Folge` : null, w.disabled_reason].filter(Boolean).join(' · ')}
              trailing={
                <View style={{ flexDirection: 'row', gap: 6 }}>
                  <Button
                    kind="secondary"
                    label={w.disabled_at ? 'Einschalten' : 'Pausieren'}
                    disabled={busy}
                    onPress={() => void send('PATCH', `/webhooks/${w.id}`, { enabled: !!w.disabled_at })}
                  />
                  <ConfirmButton testID={`webhook-delete-${w.id}`} label="Löschen" confirm="Löschen" disabled={busy} onPress={() => void send('DELETE', `/webhooks/${w.id}`)} />
                </View>
              }
            />
          ))}
        </Group>
      ) : null}
      <TextField testID={`webhook-url-${a.id}`} label="Adresse" help="Nur https, öffentlich erreichbar; Weiterleitungen werden nicht verfolgt" value={url} onChangeText={setUrl} maxLength={1000} keyboardType="url" inputMode="url" autoCapitalize="none" autoCorrect={false} />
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
        label="Webhook abonnieren"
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
          label={a.disabled_at ? 'Einschalten' : 'Abschalten'}
          disabled={busy}
          onPress={() => void send('PATCH', `/accounts/${a.id}`, { disabled: !a.disabled_at })}
        />
        <ConfirmButton testID={`account-delete-${a.id}`} label="Dienstkonto löschen" confirm="Endgültig löschen" disabled={busy} onPress={() => void send('DELETE', `/accounts/${a.id}`)} />
      </View>
    </Section>
  );
}
