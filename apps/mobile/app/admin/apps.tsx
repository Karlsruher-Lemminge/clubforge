/**
 * Verwaltung › Apps: eigene Apps des Vereins, die sich über clubforge anmelden (Server `clubforge/oidc/clients.py`). Je App
 * Adressen, Angaben, Freigabe und Rollen; das Geheimnis zeigt der Server genau einmal. Nur online.
 */
import { type Access, type AdminApp, APP_CLAIMS, APP_ICONS, APP_ROLE_KEY, type AppInput, appInput, draftChanged, NEW_APP, PERSONAL_RIGHTS, uriLines } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useIsClubAdmin } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AccessTopic } from '../../src/ui/access-picker';
import { type AdminAction, AdminPage, Hint, useAdminAction, Warning } from '../../src/ui/admin';
import { ClosablePanel, ModuleOff, Topic } from '../../src/ui/admin-forms';
import { leave, useLeaveGuard } from '../../src/ui/back';
import { APP_ICON } from '../../src/ui/app-icons';
import { FS, MONO } from '../../src/ui/fonts';
import { AppWindow } from '../../src/ui/icons';
import { SecretBox, whenText } from '../../src/ui/integrations-admin';
import { Button, Chip, ConfirmButton, EmptyState, Group, Loading, Section, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { IconTile, Panel } from '../../src/ui/profile-kit';
import { useTheme } from '../../src/ui/theme';

interface Overview {
  enabled: boolean;
  issuer: string;
  api_enabled: boolean;
  apps: AdminApp[];
  forgotten: { app: string; subject: string; at: string }[];
}
interface WithSecret {
  app: AdminApp;
  client_secret: string;
}

const BASE = '/api/v1/admin/apps';
const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as const;
const empty = (a: Access) => !a.everyone && !a.club_admins && !a.club_roles.length && !a.rudel_ids.length && !a.member_ids.length;

export default function AppsAdmin() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { auth } = useSession();
  const admin = useIsClubAdmin();
  const a = useAdminAction();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [secret, setSecret] = useState<{ id: string; value: string } | null>(null);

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

  const create = async (input: AppInput) => {
    const r = await a.wrap(() => auth.apiSend<WithSecret>('POST', BASE, input), tr('apps.admin.created'));
    if (!r) return;
    setAdding(false);
    setSecret({ id: r.app.id, value: r.client_secret });
    setOpen(r.app.id);
    await load();
  };

  return (
    <AdminPage
      testID="apps-admin"
      title={tr('apps.title')}
      subtitle={tr('apps.admin.subtitle')}
      action={a}
      actions={data?.enabled && !adding ? (
        <View style={{ marginRight: 12 }}>
          <Button testID="app-add" label={tr('apps.admin.add')} onPress={() => setAdding(true)} />
        </View>
      ) : undefined}
    >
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
            <ModuleOff testID="apps-admin-off" module="apps" text={tr('apps.admin.off')} action={a} onDone={() => void load()} />
          )}
          {adding ? (
            <ClosablePanel testID="app-new" title={tr('apps.admin.addTitle')} onClose={() => leave(() => setAdding(false))}>
              <AppForm acts={data.api_enabled} stored={NEW_APP} busy={a.busy} label={tr('apps.admin.create')} onSave={create} />
            </ClosablePanel>
          ) : null}
          {data.apps.length || adding ? null : <EmptyState testID="apps-admin-none" icon={AppWindow} title={tr('apps.admin.none')}>{tr('apps.admin.noneHelp')}</EmptyState>}
          {data.apps.map((x) => (
            <AppPanel
              key={x.id}
              app={x}
              issuer={data.issuer}
              acts={data.api_enabled}
              a={a}
              open={open === x.id}
              onToggle={() => leave(() => setOpen(open === x.id ? null : x.id))}
              secret={secret?.id === x.id ? secret.value : null}
              onSecret={(value) => setSecret(value ? { id: x.id, value } : null)}
              reload={load}
            />
          ))}
          {data.forgotten.length ? (
            <Section title={tr('apps.admin.forgotten')} testID="apps-forgotten">
              <Hint>{tr('apps.admin.forgottenHelp')}</Hint>
              {data.forgotten.map((f) => (
                <Text key={`${f.app}/${f.subject}`} selectable style={{ fontSize: FS.sm, color: t.text }}>
                  {[f.app, f.subject, whenText(f.at, tr, locale)].join(' · ')}
                </Text>
              ))}
            </Section>
          ) : null}
        </>
      )}
    </AdminPage>
  );
}

function AppPanel({
  app,
  issuer,
  acts,
  a,
  open,
  onToggle,
  secret,
  onSecret,
  reload,
}: {
  app: AdminApp;
  issuer: string;
  /** Modul „Zugriff für Programme“ an */
  acts: boolean;
  a: AdminAction;
  open: boolean;
  onToggle: () => void;
  secret: string | null;
  onSecret: (value: string | null) => void;
  reload: () => Promise<void>;
}) {
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const url = `${BASE}/${app.id}`;
  const act = async (method: 'POST' | 'PUT' | 'DELETE', path: string, done: string, body?: unknown) => {
    const ok = await a.wrap(async () => (await auth.apiSend(method, url + path, body), true), done);
    await reload();
    return ok === true;
  };
  const renew = async () => {
    const r = await a.wrap(() => auth.apiSend<WithSecret>('POST', `${url}/secret`));
    if (r) onSecret(r.client_secret);
  };
  const id = `admin-app-${app.id}`;
  return (
    <Panel testID={id} style={{ gap: 0, padding: 0 }}>
      <Topic
        toggleID={`${id}-toggle`}
        leading={<IconTile icon={APP_ICON[app.icon] ?? AppWindow} />}
        title={app.name}
        sub={[app.enabled ? null : tr('apps.admin.stateOff'), app.local ? tr('apps.admin.stateLocal') : null, empty(app.access) ? tr('apps.admin.stateNobody') : null, tr('apps.admin.people', { count: app.people })].filter(Boolean).join(', ')}
        open={open}
        onToggle={onToggle}
      >
        {null}
      </Topic>
      {app.logout.failed || app.logout.open || secret || open ? (
      <View style={{ gap: 16, padding: 16, paddingTop: 4 }}>
      {app.logout.failed ? <Warning testID={`${id}-logout-failed`}>{tr('apps.admin.logoutFailed', { count: app.logout.failed, error: app.logout.last_error ?? '' })}</Warning> : null}
      {app.logout.open ? <Hint>{tr('apps.admin.logoutOpen', { count: app.logout.open })}</Hint> : null}
      {secret ? <SecretBox s={{ kind: 'secret', value: secret }} body={tr('apps.admin.secretShown')} onDone={() => onSecret(null)} /> : null}
      {open ? (
        <>
          <Section title={tr('apps.admin.connect')}>
            <Fact label={tr('apps.admin.issuer')} value={issuer} testID={`${id}-issuer`} />
            <Fact label={tr('apps.admin.clientId')} value={app.client_id} testID={`${id}-client`} />
            <View style={{ alignSelf: 'flex-start' }}>
              <ConfirmButton testID={`${id}-secret`} label={tr('apps.admin.newSecret')} confirm={tr('apps.admin.newSecretConfirm')} disabled={a.busy} onPress={() => void renew()} />
            </View>
            {app.local ? <Hint>{tr('apps.admin.local')}</Hint> : null}
          </Section>
          <Group>
            <AccessTopic testID={`${id}-access`} title={tr('apps.admin.access')} stored={app.access} busy={a.busy} onSave={(v) => act('PUT', '/access', tr('apps.admin.accessSaved'), v)} />
          </Group>
          {/* Ein anderer gespeicherter Stand beginnt neu; Rollen und Freigaben lassen Getipptes stehen */}
          <AppForm key={JSON.stringify(appInput(app))} acts={acts} stored={appInput(app)} busy={a.busy} label={tr('apps.admin.save')} onSave={(v) => act('PUT', '', tr('apps.admin.saved'), v)} />
          <Section title={tr('apps.admin.roles')} testID={`${id}-roles`}>
            <Hint>{tr('apps.admin.rolesHelp')}</Hint>
            <Group>
            {app.roles.map((r) => (
              <View key={r.id} testID={`app-role-${r.key}`}>
                <AccessTopic testID={`app-role-${r.key}-access`} title={r.label} help={`${tr('apps.admin.roleKey')}: ${r.key}`} stored={r.access} busy={a.busy} onSave={(v) => act('PUT', `/roles/${r.id}/access`, tr('apps.admin.accessSaved'), v)}>
                  <ConfirmButton testID={`app-role-${r.key}-delete`} label={tr('apps.admin.roleDelete')} confirm={tr('apps.admin.roleDeleteConfirm')} disabled={a.busy} onPress={() => void act('DELETE', `/roles/${r.id}`, tr('apps.admin.roleDeleted'))} />
                </AccessTopic>
              </View>
            ))}
            </Group>
            <NewRole taken={app.roles.map((r) => r.key)} busy={a.busy} onSave={(v) => act('POST', '/roles', tr('apps.admin.roleAdded'), v)} />
          </Section>
          <View style={{ alignSelf: 'flex-start' }}>
            <ConfirmButton testID={`${id}-delete`} label={tr('apps.admin.delete')} confirm={tr('apps.admin.deleteConfirm')} disabled={a.busy} onPress={() => void act('DELETE', '', tr('apps.admin.deleted'))} />
          </View>
        </>
      ) : null}
      </View>
      ) : null}
    </Panel>
  );
}

function Fact({ label, value, testID }: { label: string; value: string; testID: string }) {
  const t = useTheme();
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{label}</Text>
      <Text testID={testID} selectable style={{ fontFamily: MONO, fontSize: FS.sm + 1, color: t.text }}>
        {value}
      </Text>
    </View>
  );
}

function NewRole({ taken, busy, onSave }: { taken: string[]; busy: boolean; onSave: (v: { key: string; label: string }) => Promise<boolean> }) {
  const { t: tr } = useI18n();
  const [key, setKey] = useState('');
  const [label, setLabel] = useState('');
  useLeaveGuard(!!(key || label.trim()));
  const ok = APP_ROLE_KEY.test(key) && !taken.includes(key) && label.trim() !== '';
  return (
    <View style={{ gap: 12 }}>
      <TextField testID="app-role-key" label={tr('apps.admin.roleKey')} help={tr('apps.admin.roleKeyHelp')} value={key} onChangeText={(v) => setKey(v.trim())} maxLength={40} autoCapitalize="none" autoCorrect={false} />
      <TextField testID="app-role-label" label={tr('apps.admin.roleLabel')} value={label} onChangeText={setLabel} maxLength={60} />
      <View style={{ alignSelf: 'flex-start' }}>
        <Button testID="app-role-add" kind="secondary" label={tr('apps.admin.roleAdd')} disabled={busy || !ok} onPress={() => void onSave({ key, label: label.trim() }).then((done) => done && (setKey(''), setLabel('')))} />
      </View>
    </View>
  );
}

/** Angaben einer App. Ob eine Adresse geht, sagt der Server: Seine Regeln stehen nur dort. */
function AppForm({ stored, acts, busy, label, onSave }: { stored: AppInput; acts: boolean; busy: boolean; label: string; onSave: (v: AppInput) => Promise<unknown> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const [groups, events] = [terms.group.other, terms.event.other];
  const [d, setD] = useState(stored);
  const [back, setBack] = useState(stored.redirect_uris.join('\n'));
  const [bye, setBye] = useState(stored.post_logout_redirect_uris.join('\n'));
  const set = (change: Partial<AppInput>) => setD((x) => ({ ...x, ...change }));
  const uri = { autoCapitalize: 'none', autoCorrect: false, keyboardType: 'url', maxLength: 500 } as const;
  const lines = { ...uri, maxLength: undefined, keyboardType: undefined, multiline: true };
  const tidy = (x: AppInput, to: string, out: string): AppInput => ({ ...x, name: x.name.trim(), start_url: x.start_url.trim(), backchannel_logout_uri: x.backchannel_logout_uri?.trim() || null, redirect_uris: uriLines(to), post_logout_redirect_uris: uriLines(out) });
  const value = tidy(d, back, bye);
  useLeaveGuard(draftChanged(tidy(stored, stored.redirect_uris.join('\n'), stored.post_logout_redirect_uris.join('\n')), value));
  return (
    <View testID="app-form" style={{ gap: 16 }}>
      <TextField testID="app-name" label={tr('apps.admin.name')} value={d.name} onChangeText={(name) => set({ name })} maxLength={60} />
      <TextField testID="app-description" label={tr('apps.admin.description')} value={d.description} onChangeText={(description) => set({ description })} maxLength={200} />
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('apps.admin.iconLabel')}</Text>
        <View style={row}>
          {APP_ICONS.map((i) => (
            <Chip key={i} testID={`app-icon-${i}`} label={tr(`apps.icon.${i}`)} selected={d.icon === i} onPress={() => set({ icon: i })} />
          ))}
        </View>
      </View>
      <TextField testID="app-start" label={tr('apps.admin.start')} help={tr('apps.admin.startHelp')} placeholder="https://kasse.example.org/login" value={d.start_url} onChangeText={(start_url) => set({ start_url })} {...uri} />
      <TextField testID="app-redirects" label={tr('apps.admin.redirects')} help={tr('apps.admin.redirectsHelp')} placeholder="https://kasse.example.org/login/zurueck" value={back} onChangeText={setBack} {...lines} />
      <TextField testID="app-logouts" label={tr('apps.admin.logouts')} help={tr('apps.admin.logoutsHelp')} value={bye} onChangeText={setBye} {...lines} />
      <TextField testID="app-backchannel" label={tr('apps.admin.backchannel')} help={tr('apps.admin.backchannelHelp')} value={d.backchannel_logout_uri ?? ''} onChangeText={(v) => set({ backchannel_logout_uri: v })} {...uri} />
      <Section title={tr('apps.admin.claims')}>
        <Hint>{tr('apps.admin.claimsHelp')}</Hint>
        {APP_CLAIMS.map((c) => (
          <SwitchRow
            key={c}
            testID={`app-claim-${c}`}
            label={tr(`apps.claim.${c}`, { groups })}
            help={tr(`apps.claimHelp.${c}`, { groups })}
            value={d.claims.includes(c)}
            onChange={(on) => set({ claims: APP_CLAIMS.filter((x) => (x === c ? on : d.claims.includes(x))) })}
          />
        ))}
        {d.claims.includes('email') ? (
          <SwitchRow testID="app-unconfirmed" label={tr('apps.admin.unconfirmed')} help={tr('apps.admin.unconfirmedHelp')} value={d.unconfirmed_email} onChange={(unconfirmed_email) => set({ unconfirmed_email })} />
        ) : null}
      </Section>
      <Section title={tr('apps.admin.rights')}>
        <Hint>{tr('apps.admin.rightsHelp')}</Hint>
        {acts || !d.api_rights.length ? null : <Warning>{tr('apps.admin.rightsOff')}</Warning>}
        {PERSONAL_RIGHTS.map((r) => (
          <SwitchRow
            key={r}
            testID={`app-right-${r}`}
            label={tr(`personal.right.${r}`)}
            help={tr(`personal.rightHelp.${r}`, { events, groups })}
            value={d.api_rights.includes(r)}
            onChange={(on) => set({ api_rights: PERSONAL_RIGHTS.filter((x) => (x === r ? on : d.api_rights.includes(x))) })}
          />
        ))}
      </Section>
      <SwitchRow testID="app-pkce" label={tr('apps.admin.pkce')} help={tr('apps.admin.pkceHelp')} value={d.require_pkce} onChange={(require_pkce) => set({ require_pkce })} />
      <SwitchRow testID="app-enabled" label={tr('apps.admin.enabled')} help={tr('apps.admin.enabledHelp')} value={d.enabled} onChange={(enabled) => set({ enabled })} />
      <View style={row}>
        <Button testID="app-save" label={label} disabled={busy || !value.name || !value.start_url || !value.redirect_uris.length} onPress={() => void onSave(value)} />
      </View>
    </View>
  );
}
