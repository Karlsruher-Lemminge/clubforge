/**
 * Verwaltung › Anmeldung (SPEC-anmeldung § 2, § 6): Anmeldewege des Vereins. Link per Mail (welche Adressen der
 * Mitgliederquelle zählen) und OIDC-Anbieter aus Vorlagen (Google, Microsoft, Authentik, Keycloak, Zitadel, frei).
 * Eine Liste, je Weg eine Zeile mit Schalter; Google und Microsoft stehen auch da, bevor sie eingerichtet sind, und führen
 * Schritt für Schritt. Nur online über `/api/v1/admin/auth-providers`; Geheimnisse gehen nur hin, nie zurück (`has_secret`).
 */
import { AUTH_EMAIL_SOURCES, AUTH_TEMPLATES, type AuthTemplate } from '@clubforge/core';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { copyToClipboard } from '../../src/clipboard';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction, Warning } from '../../src/ui/admin';
import { AddPanel, Topic } from '../../src/ui/admin-forms';
import { useLeaveGuard } from '../../src/ui/back';
import { FS } from '../../src/ui/fonts';
import { Button, Chip, ConfirmButton, Group, Skeleton, Switch, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { SecondStepRules } from '../../src/ui/second-step-admin';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

const SOURCES = AUTH_EMAIL_SOURCES;
const TEMPLATES = AUTH_TEMPLATES;
/** Stehen immer in der Liste, die übrigen Vorlagen unter „Anmeldeweg hinzufügen“ */
const SUGGESTED = ['google', 'microsoft'] as const;
type Template = AuthTemplate;

interface Provider {
  id: string;
  type: 'email' | 'oidc';
  template: Template | 'email';
  label: string;
  icon: string;
  issuer: string | null;
  client_id: string | null;
  has_secret: boolean;
  extra_params: Record<string, string>;
  link_by_email: boolean;
  allowed_domains: string[];
  required_claims: Record<string, string>;
  settings: { sources?: string[] | null };
  enabled: boolean;
  position: number;
  available: boolean;
  reason: string | null;
  redirect_uri: string | null;
}

interface Listing {
  providers: Provider[];
  smtp: boolean;
  /** Google oder Microsoft ist aktiv: Der Link per Mail muss es dann auch sein. */
  email_required: boolean;
  public_url: string;
  templates: Record<string, { issuer?: string }>;
}

/** Schlüsselreihenfolge zählt nicht: Die Datenbank gibt sie anders zurück */
const sorted = (o: Record<string, string>) => JSON.stringify(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
const pairs = (o: Record<string, string>) =>
  Object.entries(o)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

function parsePairs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

export default function AuthAdmin() {
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const action = useAdminAction();
  const [data, setData] = useState<Listing | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const base = '/api/v1/admin/auth-providers';

  const load = useCallback(async () => {
    const r = await action.wrap(() => auth.apiGet<Listing>(base));
    if (r) setData(r);
  }, [auth, action.wrap]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void load();
  }, [load]);

  const patch = async (id: string, body: object) => {
    const r = await action.wrap(() => auth.apiSend<Provider>('PATCH', `${base}/${id}`, body), tr('admin.saved'));
    if (r) await load();
    return r;
  };

  const create = async (template: Template, id: string) => {
    const r = await action.wrap(() => auth.apiSend<Provider>('POST', base, { id, template }), tr('admin.auth.created'));
    if (r) {
      await load();
      setOpen(id);
    }
  };
  const row = (id: string) => ({ open: open === id, onToggle: () => setOpen(open === id ? null : id) });

  return (
    <AdminPage testID="auth-admin" title={tr('admin.auth.title')} subtitle={tr('admin.auth.subtitle')} action={action}>
      {data ? (
        <>
          <Group testID="auth-list">
            {data.providers.map((p) =>
              p.type === 'email' ? (
                <EmailProvider key={p.id} {...row(p.id)} p={p} smtp={data.smtp} required={data.email_required} busy={action.busy} patch={patch} />
              ) : (
                <OidcProvider
                  key={p.id}
                  {...row(p.id)}
                  p={p}
                  hint={data.templates[p.template]?.issuer}
                  busy={action.busy}
                  patch={patch}
                  test={() => action.wrap(() => auth.apiSend<{ ok: boolean; reason: string | null; detail?: string }>('POST', `${base}/${p.id}/test`))}
                  remove={async () => {
                    const r = await action.wrap(() => auth.apiSend('DELETE', `${base}/${p.id}`), tr('admin.auth.deleted'));
                    if (r !== null) await load();
                  }}
                />
              ),
            )}
            {SUGGESTED.filter((k) => !data.providers.some((p) => p.template === k || p.id === k)).map((k) => (
              <Topic key={k} testID={`auth-suggest-${k}`} title={tr(`admin.auth.template.${k}`)} sub={tr('admin.auth.notSetUp')} leads open={false} onToggle={() => !action.busy && void create(k, k)} />
            ))}
          </Group>
          <AddProvider busy={action.busy} existing={data.providers.map((p) => p.id)} create={create} />
          <SecondStepRules action={action} />
        </>
      ) : action.error ? null : (
        <Skeleton />
      )}
    </AdminPage>
  );
}

/** Warum ein Weg nicht angeboten werden kann, sonst nichts. */
function useStatus() {
  const { t: tr } = useI18n();
  return (p: Provider) => (p.available ? null : tr(`admin.auth.reason.${p.reason ?? 'incomplete'}`));
}

function EmailProvider({ p, smtp, required, busy, patch, open, onToggle }: { p: Provider; smtp: boolean; required: boolean; busy: boolean; patch: (id: string, body: object) => Promise<Provider | null>; open: boolean; onToggle: () => void }) {
  const { t: tr } = useI18n();
  const status = useStatus()(p);
  const all = p.settings.sources == null;
  const chosen = new Set(p.settings.sources ?? SOURCES);
  const toggle = (s: string) => {
    const next = new Set(chosen);
    if (next.has(s)) next.delete(s);
    else next.add(s);
    if (!next.size) return; // mindestens eine Quelle
    void patch(p.id, { sources: next.size === SOURCES.length ? [] : [...next] });
  };
  const names = SOURCES.filter((s) => chosen.has(s)).map((s) => tr(`admin.auth.source.${s}`)).join(', ');
  return (
    <View testID="auth-email">
      <Topic
        testID="auth-email-row"
        title={tr('admin.auth.email.title')}
        sub={[status, all ? tr('admin.auth.email.toAll') : tr('admin.auth.email.toSome', { names })].filter(Boolean).join('. ')}
        open={open}
        onToggle={onToggle}
        trailing={<Switch testID="auth-email-enabled" label={tr('admin.auth.email.title')} disabled={(required && p.enabled) || busy} value={p.enabled} onChange={(v) => void patch(p.id, { enabled: v })} />}
      >
        <View style={{ gap: 12 }}>
          <Text style={styles.label}>{tr('admin.auth.email.sources')}</Text>
          <View style={styles.chips}>
            {SOURCES.map((s) => (
              <Chip key={s} testID={`auth-source-${s}`} label={tr(`admin.auth.source.${s}`)} selected={all || chosen.has(s)} onPress={() => !busy && toggle(s)} />
            ))}
          </View>
          <Hint>{tr('admin.auth.email.sourcesHelp')}</Hint>
        </View>
      </Topic>
      {/* Warum der Schalter gesperrt ist oder niemand einen Link bekommt, steht da, ohne aufzuklappen */}
      {required || !smtp ? (
        <View style={{ gap: 8, paddingHorizontal: 14, paddingBottom: 12 }}>
          {required ? <Hint>{tr('admin.auth.email.required')}</Hint> : null}
          {smtp ? null : required ? (
            <Warning testID="auth-email-social-no-smtp">{tr('admin.auth.email.socialNoSmtp')}</Warning>
          ) : (
            <Hint testID="auth-email-no-smtp">{tr('admin.auth.email.noSmtp')}</Hint>
          )}
        </View>
      ) : null}
    </View>
  );
}

/** Nummerierter Schritt beim Einrichten. */
function Step({ n, text, children }: { n: number; text: string; children?: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <Text style={{ minWidth: 20, fontSize: FS.md, fontWeight: '700', color: t.muted, fontVariant: ['tabular-nums'] }}>{`${n}.`}</Text>
      <View style={{ flex: 1, minWidth: 0, gap: 10 }}>
        <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>{text}</Text>
        {children}
      </View>
    </View>
  );
}

/** Adresse zum Abschreiben mit „Kopieren“ (ohne https gibt es keine Zwischenablage, dann bleibt der Text markierbar). */
function CopyLine({ value, testID }: { value: string; testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [state, setState] = useState<'copy' | 'copied' | 'copyFailed'>('copy');
  useEffect(() => setState('copy'), [value]);
  return (
    <View style={[styles.box, { borderColor: t.border, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }]}>
      <Text testID={testID} selectable style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, fontSize: FS.sm, color: t.text }}>
        {value}
      </Text>
      <Button testID={`${testID}-copy`} kind="secondary" label={tr(`chat.message.${state}`)} onPress={() => void copyToClipboard(value).then(() => setState('copied'), () => setState('copyFailed'))} />
    </View>
  );
}

function OidcProvider({
  open,
  onToggle,
  p,
  hint,
  busy,
  patch,
  test,
  remove,
}: {
  open: boolean;
  onToggle: () => void;
  p: Provider;
  /** Form des Ausstellers aus der Vorlage */
  hint?: string;
  busy: boolean;
  patch: (id: string, body: object) => Promise<Provider | null>;
  test: () => Promise<{ ok: boolean; reason: string | null; detail?: string } | null>;
  remove: () => Promise<void>;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const status = useStatus()(p);
  const [more, setMore] = useState(false);
  const named = tr(`admin.auth.template.${p.template}`) === p.label;
  const [label, setLabel] = useState(p.label);
  const [issuer, setIssuer] = useState(p.issuer ?? '');
  const [clientId, setClientId] = useState(p.client_id ?? '');
  const [secret, setSecret] = useState('');
  const [domains, setDomains] = useState(p.allowed_domains.join(', '));
  const [claims, setClaims] = useState(pairs(p.required_claims));
  const [extra, setExtra] = useState(pairs(p.extra_params));
  const [byEmail, setByEmail] = useState(p.link_by_email);
  const [result, setResult] = useState<string | null>(null);
  const zitadelFromFile = p.template === 'zitadel' && !p.client_id;

  const domainList = domains.split(/[,\s]+/).filter(Boolean);
  // „Prüfen“ gilt dem gespeicherten Stand
  const dirty =
    label.trim() !== p.label ||
    issuer.trim() !== (p.issuer ?? '') ||
    clientId.trim() !== (p.client_id ?? '') ||
    !!secret ||
    domainList.join() !== p.allowed_domains.join() ||
    sorted(parsePairs(claims)) !== sorted(p.required_claims) ||
    sorted(parsePairs(extra)) !== sorted(p.extra_params) ||
    byEmail !== p.link_by_email;
  useLeaveGuard(dirty);
  const noIssuer = !!p.issuer && !issuer.trim();
  const noClient = !!p.client_id && !clientId.trim();
  const blocked = busy || !dirty || !label.trim() || noIssuer || noClient;
  const missing = tr('admin.auth.reason.incomplete');
  const moved = p.has_secret && !!issuer.trim() && issuer.trim() !== p.issuer && !secret;

  const save = () => {
    setResult(null);
    void patch(p.id, {
      label: label.trim(),
      ...(zitadelFromFile ? {} : { issuer: issuer.trim() || null, client_id: clientId.trim() || null }),
      ...(secret ? { client_secret: secret } : {}),
      allowed_domains: domainList,
      required_claims: parsePairs(claims),
      extra_params: parsePairs(extra),
      link_by_email: byEmail,
    }).then((r) => {
      if (!r) return; // abgelehnt: Alles bleibt stehen, auch das Geheimnis
      setSecret('');
      setLabel(r.label);
      setIssuer(r.issuer ?? '');
      setClientId(r.client_id ?? '');
      setDomains(r.allowed_domains.join(', '));
      setClaims(pairs(r.required_claims));
      setExtra(pairs(r.extra_params));
    });
  };

  const guided = !zitadelFromFile;
  const check = () =>
    void test().then((r) =>
      setResult(r ? (r.ok ? tr('admin.auth.testOk') : `${tr(`admin.auth.reason.${r.reason ?? 'incomplete'}`)}${r.detail ? ` (${r.detail})` : ''}`) : null),
    );
  const credentials = (
    <View style={{ gap: 14 }}>
      {/* Der Aussteller von Google steht fest und kommt aus der Vorlage */}
      {p.template === 'google' ? null : <TextField testID={`auth-${p.id}-issuer`} label={tr('admin.auth.issuer')} value={issuer} placeholder={hint} onChangeText={setIssuer} error={noIssuer ? missing : null} autoCapitalize="none" autoCorrect={false} />}
      <TextField testID={`auth-${p.id}-client`} label={tr('admin.auth.clientId')} value={clientId} onChangeText={setClientId} error={noClient ? missing : null} autoCapitalize="none" autoCorrect={false} />
      <TextField
        testID={`auth-${p.id}-secret`}
        label={tr('admin.auth.secret')}
        help={p.has_secret ? tr('admin.auth.secretSet') : tr('admin.auth.secretMissing')}
        value={secret}
        onChangeText={setSecret}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
      />
      {moved ? <Hint testID={`auth-${p.id}-secret-again`}>{tr('admin.auth.secretAgain')}</Hint> : null}
    </View>
  );
  const buttons = (
    <View style={{ gap: 8 }}>
      <View style={styles.row}>
        <Button testID={`auth-${p.id}-save`} label={tr('common.save')} disabled={blocked} onPress={save} />
        <Button testID={`auth-${p.id}-test`} kind="secondary" label={tr('admin.auth.test')} disabled={busy || dirty} onPress={check} />
      </View>
      {dirty ? <Hint>{tr('admin.auth.saveFirst')}</Hint> : null}
    </View>
  );

  return (
    <View testID={`auth-${p.id}`}>
      <Topic
        testID={`auth-${p.id}-row`}
        title={p.label}
        sub={[named ? null : tr(`admin.auth.template.${p.template}`), status ?? (named ? tr('admin.auth.ready') : null)].filter(Boolean).join(', ')}
        open={open}
        onToggle={onToggle}
        trailing={<Switch testID={`auth-${p.id}-enabled`} label={p.label} value={p.enabled} disabled={busy || (!p.available && !p.enabled)} onChange={(v) => void patch(p.id, { enabled: v })} />}
      >
        <View style={{ gap: 16 }}>
          {zitadelFromFile ? <Hint>{tr('admin.auth.zitadelFile')}</Hint> : null}
          {guided ? (
            <>
              <Step n={1} text={tr(p.template === 'google' ? 'admin.auth.step.google' : p.template === 'microsoft' ? 'admin.auth.step.microsoft' : 'admin.auth.step.other')} />
              {p.redirect_uri ? (
                <Step n={2} text={tr('admin.auth.step.redirect')}>
                  <CopyLine testID={`auth-${p.id}-redirect`} value={p.redirect_uri} />
                </Step>
              ) : null}
              <Step n={3} text={tr('admin.auth.step.credentials')}>{credentials}</Step>
              <Step n={4} text={tr('admin.auth.step.test')}>{buttons}</Step>
            </>
          ) : p.redirect_uri ? (
            <View style={{ gap: 6 }}>
              <Text style={[styles.label, { color: t.muted }]}>{tr('admin.auth.redirect')}</Text>
              <CopyLine testID={`auth-${p.id}-redirect`} value={p.redirect_uri} />
            </View>
          ) : null}
          {result ? (
            <Text testID={`auth-${p.id}-test-result`} accessibilityRole="alert" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
              {result}
            </Text>
          ) : null}
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID={`auth-${p.id}-more`} kind="ghost" label={tr(more ? 'admin.auth.lessOptions' : 'admin.auth.moreOptions')} onPress={() => setMore(!more)} />
          </View>
          {more ? (
            <View style={{ gap: 14 }}>
              <TextField testID={`auth-${p.id}-label`} label={tr('admin.auth.label')} value={label} onChangeText={setLabel} maxLength={80} />
              {p.template === 'google' ? (
                <>
                  <TextField testID={`auth-${p.id}-issuer`} label={tr('admin.auth.issuer')} value={issuer} placeholder={hint} onChangeText={setIssuer} error={noIssuer ? missing : null} autoCapitalize="none" autoCorrect={false} />
                  <Hint>{tr('admin.auth.googleHelp')}</Hint>
                </>
              ) : null}
              <TextField testID={`auth-${p.id}-domains`} label={tr('admin.auth.domains')} help={tr('admin.auth.domainsHelp')} value={domains} onChangeText={setDomains} autoCapitalize="none" autoCorrect={false} />
              <TextField testID={`auth-${p.id}-claims`} label={tr('admin.auth.claims')} help={tr('admin.auth.claimsHelp')} value={claims} onChangeText={setClaims} multiline autoCapitalize="none" />
              <TextField testID={`auth-${p.id}-extra`} label={tr('admin.auth.extra')} help={tr('admin.auth.extraHelp')} value={extra} onChangeText={setExtra} multiline autoCapitalize="none" />
              <SwitchRow testID={`auth-${p.id}-by-email`} label={tr('admin.auth.byEmail')} help={tr('admin.auth.byEmailHelp')} value={byEmail} onChange={setByEmail} />
              <Text style={[styles.meta, { color: t.muted }]}>{`${tr('admin.auth.id')}: ${p.id}`}</Text>
              <View style={styles.row}>
                <Button testID={`auth-${p.id}-save-more`} kind="secondary" label={tr('common.save')} disabled={blocked} onPress={save} />
                <ConfirmButton testID={`auth-${p.id}-delete`} label={tr('common.delete')} confirm={tr('admin.auth.deleteConfirm')} disabled={busy} onPress={() => void remove()} />
              </View>
            </View>
          ) : null}
          {guided || more ? null : buttons}
        </View>
      </Topic>
    </View>
  );
}

function AddProvider({ busy, existing, create }: { busy: boolean; existing: string[]; create: (t: Template, id: string) => Promise<void> }) {
  const { t: tr } = useI18n();
  const [open, setOpen] = useState(false);
  const [template, setTemplate] = useState<Template>('authentik');
  const [id, setId] = useState('authentik');
  const valid = /^[a-z][a-z0-9-]{1,30}$/.test(id) && !existing.includes(id);
  return (
    <AddPanel testID="auth-add" label={tr('admin.auth.add')} open={open} onOpen={setOpen}>
      <View accessibilityRole="radiogroup" accessibilityLabel={tr('admin.auth.add')} style={styles.chips}>
        {TEMPLATES.map((k) => (
          <Chip
            key={k}
            testID={`auth-add-${k}`}
            label={tr(`admin.auth.template.${k}`)}
            selected={template === k}
            onPress={() => {
              setTemplate(k);
              setId(k === 'generic' ? '' : k);
            }}
          />
        ))}
      </View>
      <TextField testID="auth-add-id" label={tr('admin.auth.id')} help={tr('admin.auth.idHelp')} value={id} onChangeText={(v) => setId(v.toLowerCase())} autoCapitalize="none" autoCorrect={false} maxLength={31} />
      <View style={{ alignSelf: 'flex-start' }}>
        <Button testID="auth-add-create" label={tr('admin.auth.create')} disabled={busy || !valid} onPress={() => void create(template, id).then(() => setOpen(false))} />
      </View>
    </AddPanel>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: FS.sm + 1 },
  meta: { fontSize: FS.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  box: { gap: 12, padding: 14, borderWidth: 1, borderRadius: CARD_RADIUS },
});
