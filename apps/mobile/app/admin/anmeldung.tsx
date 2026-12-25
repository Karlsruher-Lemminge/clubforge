/**
 * Verwaltung › Anmeldung (SPEC-anmeldung § 2, § 6): Anmeldewege des Vereins. Link per Mail (welche Adressen der
 * Mitgliederquelle zählen) und OIDC-Anbieter aus Vorlagen (Google, Microsoft, Authentik, Keycloak, Zitadel, frei).
 * Nur online über `/api/v1/admin/auth-providers`; Geheimnisse gehen nur hin, nie zurück (`has_secret`).
 */
import { AUTH_EMAIL_SOURCES, AUTH_TEMPLATES, type AuthTemplate } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction, Warning } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Chip, ConfirmButton, Group, Section, Segmented, SwitchRow, Tag, Text, TextField } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

const SOURCES = AUTH_EMAIL_SOURCES;
const TEMPLATES = AUTH_TEMPLATES;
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
}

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
  };

  return (
    <AdminPage testID="auth-admin" title={tr('admin.auth.title')} subtitle={tr('admin.auth.subtitle')} action={action}>
      {data ? (
        <>
          {data.providers.map((p) =>
            p.type === 'email' ? (
              <EmailProvider key={p.id} p={p} smtp={data.smtp} required={data.email_required} busy={action.busy} patch={patch} />
            ) : (
              <OidcProvider
                key={p.id}
                p={p}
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
          <AddProvider
            busy={action.busy}
            existing={data.providers.map((p) => p.id)}
            create={async (template, id) => {
              const r = await action.wrap(() => auth.apiSend<Provider>('POST', base, { id, template }), tr('admin.auth.created'));
              if (r) await load();
            }}
          />
        </>
      ) : null}
    </AdminPage>
  );
}

function Status({ p }: { p: Provider }) {
  const { t: tr } = useI18n();
  if (!p.available) return <Tag testID={`auth-${p.id}-status`} tone="signal" label={tr(`admin.auth.reason.${p.reason ?? 'incomplete'}`)} />;
  return <Tag testID={`auth-${p.id}-status`} tone={p.enabled ? 'chip' : 'muted'} label={p.enabled ? tr('admin.auth.on') : tr('admin.auth.off')} />;
}

function EmailProvider({ p, smtp, required, busy, patch }: { p: Provider; smtp: boolean; required: boolean; busy: boolean; patch: (id: string, body: object) => Promise<void> }) {
  const { t: tr } = useI18n();
  const all = p.settings.sources == null;
  const chosen = new Set(p.settings.sources ?? SOURCES);
  const toggle = (s: string) => {
    const next = new Set(chosen);
    if (next.has(s)) next.delete(s);
    else next.add(s);
    if (!next.size) return; // mindestens eine Quelle
    void patch(p.id, { sources: next.size === SOURCES.length ? [] : [...next] });
  };
  return (
    <Section title={tr('admin.auth.email.title')} action={<Status p={p} />} testID="auth-email">
      <Group>
        <SwitchRow
          testID="auth-email-enabled"
          label={tr('admin.auth.enabled')}
          help={required ? tr('admin.auth.email.required') : undefined}
          disabled={required && p.enabled}
          value={p.enabled}
          onChange={(v) => void patch(p.id, { enabled: v })}
        />
      </Group>
      {smtp ? null : required ? (
        <Warning testID="auth-email-social-no-smtp">{tr('admin.auth.email.socialNoSmtp')}</Warning>
      ) : (
        <Hint testID="auth-email-no-smtp">{tr('admin.auth.email.noSmtp')}</Hint>
      )}
      <Text style={styles.label}>{tr('admin.auth.email.sources')}</Text>
      <View style={styles.chips}>
        {SOURCES.map((s) => (
          <Chip key={s} testID={`auth-source-${s}`} label={tr(`admin.auth.source.${s}`)} selected={all || chosen.has(s)} onPress={() => !busy && toggle(s)} />
        ))}
      </View>
      <Hint>{tr('admin.auth.email.sourcesHelp')}</Hint>
    </Section>
  );
}

function OidcProvider({
  p,
  busy,
  patch,
  test,
  remove,
}: {
  p: Provider;
  busy: boolean;
  patch: (id: string, body: object) => Promise<void>;
  test: () => Promise<{ ok: boolean; reason: string | null; detail?: string } | null>;
  remove: () => Promise<void>;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [open, setOpen] = useState(!p.available && p.template !== 'zitadel');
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

  const save = () =>
    void patch(p.id, {
      label: label.trim(),
      ...(zitadelFromFile ? {} : { issuer: issuer.trim() || null, client_id: clientId.trim() || null }),
      ...(secret ? { client_secret: secret } : {}),
      allowed_domains: domains
        .split(/[,\s]+/)
        .map((d) => d.trim())
        .filter(Boolean),
      required_claims: parsePairs(claims),
      extra_params: parsePairs(extra),
      link_by_email: byEmail,
    }).then(() => setSecret(''));

  return (
    <Section title={p.label} action={<Status p={p} />} testID={`auth-${p.id}`}>
      <Group>
        <SwitchRow testID={`auth-${p.id}-enabled`} label={tr('admin.auth.enabled')} value={p.enabled} onChange={(v) => void patch(p.id, { enabled: v })} />
      </Group>
      <Text style={[styles.meta, { color: t.muted }]}>
        {tr(`admin.auth.template.${p.template}`)} · {p.id}
      </Text>
      {p.redirect_uri ? (
        <View style={[styles.box, { borderColor: t.border }]}>
          <Text style={[styles.label, { color: t.muted }]}>{tr('admin.auth.redirect')}</Text>
          <Text testID={`auth-${p.id}-redirect`} selectable style={{ fontSize: FS.sm, color: t.text }}>
            {p.redirect_uri}
          </Text>
        </View>
      ) : null}
      {zitadelFromFile ? <Hint>{tr('admin.auth.zitadelFile')}</Hint> : null}
      {p.template === 'google' ? <Hint>{tr('admin.auth.googleHelp')}</Hint> : null}
      {open ? (
        <View style={{ gap: 14 }}>
          <TextField testID={`auth-${p.id}-label`} label={tr('admin.auth.label')} value={label} onChangeText={setLabel} maxLength={80} />
          {zitadelFromFile ? null : (
            <>
              <TextField testID={`auth-${p.id}-issuer`} label={tr('admin.auth.issuer')} value={issuer} onChangeText={setIssuer} autoCapitalize="none" autoCorrect={false} />
              <TextField testID={`auth-${p.id}-client`} label={tr('admin.auth.clientId')} value={clientId} onChangeText={setClientId} autoCapitalize="none" autoCorrect={false} />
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
            </>
          )}
          <TextField
            testID={`auth-${p.id}-domains`}
            label={tr('admin.auth.domains')}
            help={tr('admin.auth.domainsHelp')}
            value={domains}
            onChangeText={setDomains}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <TextField testID={`auth-${p.id}-claims`} label={tr('admin.auth.claims')} help={tr('admin.auth.claimsHelp')} value={claims} onChangeText={setClaims} multiline autoCapitalize="none" />
          <TextField testID={`auth-${p.id}-extra`} label={tr('admin.auth.extra')} help={tr('admin.auth.extraHelp')} value={extra} onChangeText={setExtra} multiline autoCapitalize="none" />
          <Group>
            <SwitchRow testID={`auth-${p.id}-by-email`} label={tr('admin.auth.byEmail')} help={tr('admin.auth.byEmailHelp')} value={byEmail} onChange={setByEmail} />
          </Group>
          <View style={styles.row}>
            <Button testID={`auth-${p.id}-save`} label={tr('common.save')} disabled={busy} onPress={save} />
            <Button testID={`auth-${p.id}-collapse`} kind="secondary" label={tr('common.close')} onPress={() => setOpen(false)} />
          </View>
        </View>
      ) : null}
      <View style={styles.row}>
        {open ? null : <Button testID={`auth-${p.id}-edit`} kind="secondary" label={tr('common.edit')} onPress={() => setOpen(true)} />}
        <Button
          testID={`auth-${p.id}-test`}
          kind="secondary"
          label={tr('admin.auth.test')}
          disabled={busy}
          onPress={() =>
            void test().then((r) =>
              setResult(r ? (r.ok ? tr('admin.auth.testOk') : `${tr(`admin.auth.reason.${r.reason ?? 'incomplete'}`)}${r.detail ? ` (${r.detail})` : ''}`) : null),
            )
          }
        />
        <ConfirmButton testID={`auth-${p.id}-delete`} label={tr('common.delete')} confirm={tr('admin.auth.deleteConfirm')} disabled={busy} onPress={() => void remove()} />
      </View>
      {result ? (
        <Text testID={`auth-${p.id}-test-result`} accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.text }}>
          {result}
        </Text>
      ) : null}
    </Section>
  );
}

function AddProvider({ busy, existing, create }: { busy: boolean; existing: string[]; create: (t: Template, id: string) => Promise<void> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [template, setTemplate] = useState<Template>('google');
  const [id, setId] = useState('google');
  const valid = /^[a-z][a-z0-9-]{1,30}$/.test(id) && !existing.includes(id);
  return (
    <Section title={tr('admin.auth.add')} testID="auth-add">
      <View style={[styles.box, { borderColor: t.border, borderStyle: 'dashed' }]}>
        <Segmented
          compact
          options={TEMPLATES.map((k) => ({ key: k, label: tr(`admin.auth.template.${k}`), testID: `auth-add-${k}` }))}
          value={template}
          onChange={(k) => {
            setTemplate(k);
            setId(k === 'generic' ? '' : k);
          }}
        />
        <TextField testID="auth-add-id" label={tr('admin.auth.id')} help={tr('admin.auth.idHelp')} value={id} onChangeText={(v) => setId(v.toLowerCase())} autoCapitalize="none" autoCorrect={false} maxLength={31} />
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="auth-add-create" label={tr('admin.auth.create')} disabled={busy || !valid} onPress={() => void create(template, id)} />
        </View>
      </View>
    </Section>
  );
}

const styles = StyleSheet.create({
  label: { fontSize: FS.sm + 1 },
  meta: { fontSize: FS.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  box: { gap: 12, padding: 14, borderWidth: 1, borderRadius: CARD_RADIUS },
});
