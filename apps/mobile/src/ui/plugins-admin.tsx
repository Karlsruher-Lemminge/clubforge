/**
 * Verwaltung › Plugins (ADR 0004, Schnittstellen § 4): hochladen, freigeben, Rechte und Rollen ändern, Einstellungen,
 * Zugang des Dienstes, öffentlich schalten, zurückdrehen, abschalten, entfernen. Für Vereins-Admins und, ohne alles, was nur
 * sie entscheiden, für Betreuer (`data.admin === false`). Nur online über `/api/v1/admin/plugins`; nichts davon liegt im Sync. Token und Geheimnisse zeigt die Seite genau einmal.
 */
import {
  type AdminPlugin,
  anonymousPluginUrl,
  cap,
  dateLocale,
  fmtDayLong,
  formHasReviewer,
  hasPluginEntries,
  manifestText,
  needsSettings,
  pageRecognizes,
  pluginAccessHints,
  pluginChoice,
  type PluginChoice,
  pluginFacts,
  pluginGroupHints,
  type PluginManifest,
  pluginNotices,
  type PluginOverview,
  type PluginScopeInfo,
  pluginServiceChoice,
  pluginServiceMove,
  type PluginSetting,
  pluginSettingInput,
  pluginUpdate,
  pluginWidened,
  publicFormUrl,
  publicPage,
  toggleScope,
} from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { ApiError, fetchJson } from '../auth/types';
import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useI18n } from '../i18n';
import { pluginsChanged } from '../plugins-off';
import { useSession } from '../session';
import { AccessPicker, ManagersTopic, Q_OPEN_GROUPS } from './access-picker';
import { type AdminAction, Hint } from './admin';
import { GroupPicker } from './admin-forms';
import { MemberPicker } from './event-form';
import { leave, useDraftGuard, useLeaveGuard } from './back';
import { FS } from './fonts';
import { Blocks, ChevronDown, Plus, TriangleAlert } from './icons';
import { EventsBlocked, EventsFate } from './integrations-admin';
import { SecretBox, whenText } from './integrations-admin';
import { PluginData } from './plugin-data';
import { Button, Chip, ConfirmButton, EmptyState, Group, Section, Skeleton, SwitchRow, Tag, Text, TextField } from './kit';
import { ChoiceGrid } from './profile-kit';
import { CARD_RADIUS, useTheme } from './theme';

const BASE = '/api/v1/admin/plugins';

interface Uploaded {
  slug: string;
  version: string;
  state: 'active' | 'review';
  status: 'enabled' | 'disabled';
  manifest: PluginManifest;
}
/** Einmal sichtbar: Token und Webhook-Geheimnis eines Plugins */
interface Secrets {
  slug: string;
  token?: string;
  webhook_secret?: string;
}
type Issue = { path: string; message: string };
type Send = <T = unknown>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, ok?: string | ((r: T) => string)) => Promise<T | null>;

/** Datei wählen (nur Web) */
function pickFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.zip,.json,application/zip,application/json';
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

export function PluginsPanel({ a }: { a: AdminAction }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const [data, setData] = useState<PluginOverview | null>(null);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [secrets, setSecrets] = useState<Secrets | null>(null);

  const admin = data?.admin !== false; // ältere Server lassen nur Vereins-Admins hierher

  const load = useCallback(async () => setData(await auth.apiGet<PluginOverview>(BASE)), [auth]);
  // `wrap` wechselt mit der Sprache; dann kommen auch die Texte der Rechte neu
  const { wrap } = a;
  useEffect(() => void wrap(load), [wrap, load]);

  const say = (text: string) => wrap(() => Promise.resolve(true), text);
  const send: Send = async <T,>(method: 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, body?: unknown, ok?: string | ((r: T) => string)) => {
    setIssues([]);
    const done = await wrap(async () => {
      const r = await auth.apiSend<T>(method, `${BASE}${path}`, body).catch(async (e: unknown) => {
        // jemand anders war schneller: den neuen Stand zeigen, sonst scheitert jeder weitere Versuch genauso
        if (e instanceof ApiError && e.status === 409) await load().catch(() => undefined);
        throw e;
      });
      pluginsChanged();
      await load().catch(() => undefined); // die Änderung ist durch: Ein Geheimnis in `r` darf daran nicht verloren gehen
      return r;
    }, typeof ok === 'string' ? ok : undefined);
    if (done !== null && typeof ok === 'function') await say(ok(done));
    return done;
  };

  const upload = async () => {
    const file = await pickFile();
    if (!file) return;
    setIssues([]);
    let done = '';
    const zip = /\.zip$/i.test(file.name) || file.type.includes('zip');
    await wrap(async () => {
      try {
        const r = await fetchJson<Uploaded>(`${auth.apiBase}${BASE}`, {
          method: 'POST',
          credentials: 'same-origin',
          headers: { ...(await auth.headers()), 'Content-Type': zip ? 'application/zip' : 'application/json' },
          body: file,
        });
        done = tr(r.state === 'review' ? (admin ? 'admin.plugins.uploadedReview' : 'admin.plugins.waiting') : r.status === 'disabled' ? 'admin.plugins.activeOff' : 'admin.plugins.uploadedActive', { name: manifestText(r.manifest.name, locale), version: r.version });
      } catch (e) {
        if (e instanceof ApiError && Array.isArray(e.problem?.issues)) setIssues(e.problem.issues as Issue[]);
        throw e;
      }
      pluginsChanged();
      await load();
    });
    if (done) await say(done);
  };

  return (
    <View testID="plugins-panel" style={{ gap: 24 }}>
      <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23, maxWidth: 820 }}>{tr(admin ? 'admin.plugins.intro' : 'admin.plugins.introManager')}</Text>
      <View style={{ gap: 8, alignItems: 'flex-start', maxWidth: 820 }}>
        {Platform.OS === 'web' ? (
          <Button testID="plugin-upload" kind={admin && data?.plugins.some((p) => p.pending) ? 'secondary' : 'primary'} icon={Plus} label={a.busy ? tr('admin.plugins.uploading') : tr('admin.plugins.upload')} disabled={a.busy} onPress={() => void upload()} />
        ) : null}
        <Hint>{tr(Platform.OS !== 'web' ? 'admin.plugins.uploadWeb' : admin ? 'admin.plugins.uploadHelp' : data?.all ? 'admin.plugins.uploadManagerAll' : 'admin.plugins.uploadManager')}</Hint>
        {issues.length ? (
          <View testID="plugin-issues" accessibilityRole="alert" style={{ gap: 4 }}>
            <Text style={{ fontSize: FS.sm + 1, fontWeight: '700', color: t.text }}>{tr('admin.plugins.issues')}</Text>
            {issues.map((i, n) => (
              <Text key={n} selectable style={{ fontSize: FS.sm, color: t.text }}>{i.path ? `${i.path}: ${i.message}` : i.message}</Text>
            ))}
          </View>
        ) : null}
      </View>

      {data ? (
        <Section title={tr('admin.plugins.installed')} testID="plugin-list">
          <View style={{ gap: 10 }}>
            {data.plugins.length === 0 ? <EmptyState testID="plugins-none" icon={Blocks} title={tr('admin.plugins.none')} /> : null}
            {data.plugins.map((p) => (
              <PluginCard key={p.id} p={p} a={a} data={data} busy={a.busy} send={send} secrets={secrets?.slug === p.slug ? secrets : null} onSecrets={setSecrets}
                onRelease={(account) => void a.wrap(() => auth.apiSend('POST', `/api/v1/admin/integrations/accounts/${account}/release-events`).then(load), tr('admin.plugins.saved'))} />
            ))}
          </View>
        </Section>
      ) : a.error ? null : <Skeleton />}

      {data?.managers ? (
        <Group>
          <ManagersTopic testID="plugins-managers" title={tr('admin.plugins.managersAll')} help={tr('admin.plugins.managersAllHelp')} stored={data.managers} busy={a.busy} onSave={(v) => send('PUT', '/managers', v, tr('admin.plugins.saved')).then((r) => r !== null)} />
        </Group>
      ) : null}

      {admin && data?.removing.length ? (
        <Section title={tr('admin.plugins.removing')} testID="plugin-removing">
          <Hint>{tr('admin.plugins.removingHelp')}</Hint>
          {data.removing.map((r) => (
            <Text key={r.id} style={{ fontSize: FS.md, color: t.text }}>{`${r.name} · ${whenText(r.since, tr, locale)}`}</Text>
          ))}
        </Section>
      ) : null}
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

function Lines({ lines, testID }: { lines: string[]; testID?: string }) {
  const t = useTheme();
  return (
    <View testID={testID} role="list" style={{ gap: 4 }}>
      {lines.map((l, i) => (
        <View key={i} role="listitem" style={{ flexDirection: 'row', gap: 8 }}>
          <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>•</Text>
          <Text style={{ flex: 1, fontSize: FS.sm + 1, lineHeight: 21, color: t.text }}>{l}</Text>
        </View>
      ))}
    </View>
  );
}

function PluginCard({ p, a, data, busy, send, secrets, onSecrets, onRelease }: { p: AdminPlugin; a: AdminAction; data: PluginOverview; busy: boolean; send: Send; secrets: Secrets | null; onSecrets: (s: Secrets | null) => void; onRelease: (accountId: string) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const admin = data.admin !== false;
  const [open, setOpen] = useState(false);
  const [fate, setFate] = useState<'keep' | 'cancel'>('keep');
  const shown = p.manifest ?? p.pending!.manifest;
  const name = manifestText(p.name, locale);
  const expanded = open || !!p.pending || !!secrets;
  const keep = <T extends { token?: string; webhook_secret?: string }>(r: T | null) => {
    if (r?.token || r?.webhook_secret) onSecrets({ slug: p.slug, token: r.token, webhook_secret: r.webhook_secret });
    return r;
  };
  const patch = (body: unknown) => send<{ token?: string; webhook_secret?: string }>('PATCH', `/${p.slug}`, body, tr('admin.plugins.saved')).then(keep);
  const [disabling, setDisabling] = useState(false);
  const locked = !admin && p.disabled_by_admin === true;
  const reject = p.version && p.pending ? () => void send('DELETE', `/${p.slug}/pending?version=${encodeURIComponent(p.pending!.version)}`, undefined, tr('admin.plugins.rejected', { version: p.pending!.version })) : undefined;
  return (
    <View testID={`plugin-${p.slug}`} style={[styles.card, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
      <Pressable
        testID={`plugin-expand-${p.slug}`}
        onPress={() => (open ? leave(() => setOpen(false)) : setOpen(true))}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        style={({ pressed }) => [styles.head, pressed && { backgroundColor: t.surface2 }]}
      >
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 260, minWidth: 0, gap: 2 }}>
          <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>{name}</Text>
          <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>
            {[p.version ? tr('admin.plugins.version', { version: p.version }) : null, tr('admin.plugins.by', { name: shown.publisher.name })].filter(Boolean).join(' · ')}
          </Text>
        </View>
        {p.pending ? <Tag testID={`plugin-review-${p.slug}`} label={tr('admin.plugins.review')} tone="signal" /> : null}
        {pluginUpdate(p) ? <Tag testID={`plugin-update-tag-${p.slug}`} label={tr('admin.plugins.updateTag')} /> : null}
        {needsSettings(p) ? <Tag testID={`plugin-incomplete-${p.slug}`} label={tr('admin.plugins.incomplete')} tone="signal" /> : null}
        {p.version ? <Tag label={tr(p.status === 'enabled' ? 'admin.plugins.on' : 'admin.plugins.off')} tone={p.status === 'enabled' ? 'chip' : 'outline'} /> : null}
        <View style={expanded ? { transform: [{ rotate: '180deg' }] } : undefined}>
          <ChevronDown size={20} color={t.muted} strokeWidth={2.2} />
        </View>
      </Pressable>

      {expanded ? (
        <View style={[styles.body, { borderTopColor: t.divider }]}>
          {secrets?.token ? (
            <SecretBox
              s={{ kind: 'token', value: secrets.token }}
              body={tr('admin.plugins.secretBody', { title: tr('admin.plugins.tokenTitle') })}
              onDone={() => onSecrets(secrets.webhook_secret ? { ...secrets, token: undefined } : null)}
            />
          ) : null}
          {secrets?.webhook_secret ? (
            <SecretBox
              s={{ kind: 'secret', value: secrets.webhook_secret }}
              body={tr('admin.plugins.secretBody', { title: tr('admin.plugins.secretTitle') })}
              onDone={() => onSecrets(secrets.token ? { ...secrets, webhook_secret: undefined } : null)}
            />
          ) : null}
          <Text style={{ fontSize: FS.md, lineHeight: 23, color: t.text }}>{manifestText(shown.description, locale)}</Text>

          {p.pending && !admin ? <Waiting p={p} pending={p.pending} data={data} busy={busy} onReject={reject} /> : null}
          {p.pending && admin ? (
            <Review
              // Neu beginnen nur bei anderer gespeicherter Auswahl: Ein Schalter daneben ändert auch `updated_at`
              key={`${p.pending.version}-${JSON.stringify(pluginChoice(p, p.pending.manifest))}`}
              p={p}
              pending={p.pending}
              data={data}
              busy={busy}
              onApprove={(c) => void send<{ token?: string; webhook_secret?: string }>('POST', `/${p.slug}/approve`, { version: p.pending!.version, ...choiceBody(p, c, p.pending!.manifest, data.scopes) }, tr(p.status === 'disabled' ? 'admin.plugins.activeOff' : 'admin.plugins.approved', { name, version: p.pending!.version })).then(keep)}
              onReject={reject}
            />
          ) : null}

          {p.manifest ? (
            <>
              {p.manifest.identity === 'none' ? (
                <View testID={`plugin-anonymous-${p.slug}`} style={{ gap: 4 }}>
                  <Hint>{tr('admin.plugins.anonymous')}</Hint>
                  <Hint>{tr('admin.plugins.anonymousLogs')}</Hint>
                </View>
              ) : null}
              <SettingsForm p={p} busy={busy} send={send} />
              {p.token ? <ServiceBox p={p} admin={admin} busy={busy} send={send} keep={keep} /> : <Deletions p={p} />}
              {admin && p.show_entries !== undefined && hasPluginEntries(p.manifest) ? (
                <SwitchRow testID={`plugin-entries-${p.slug}`} label={tr('admin.plugins.entries')} help={tr('admin.plugins.entriesHelp')} value={p.show_entries} onChange={(v) => (busy ? undefined : void patch({ show_entries: v }))} />
              ) : null}
              {admin && p.manifest.identity === 'none' ? <PublicSwitch p={p} busy={busy} onChange={(v) => void patch({ public: v })} /> : null}
              {admin && p.manifest.tools?.length ? (
                <SwitchRow testID={`plugin-assistant-${p.slug}`} label={tr('admin.plugins.assistant')} help={tr('admin.plugins.assistantHelp')} value={!!p.assistant} onChange={(v) => (busy ? undefined : void patch({ assistant: v }))} />
              ) : null}
              {admin && p.manifest.public_forms?.length ? <PublicForms p={p} busy={busy} onChange={(ids) => void patch({ public_forms: ids })} /> : null}
              {admin ? <PluginData p={p} a={a} /> : null}
              {p.updates ? <Updates p={p} admin={admin} busy={busy} send={send} onCheck={(v) => void patch({ update_check: v })} /> : null}
              {admin ? <Configure key={`active-${p.service_url}-${JSON.stringify(pluginChoice(p, p.manifest))}`} p={p} m={p.manifest} data={data} busy={busy} onSave={(c) => void patch(choiceBody(p, c, p.manifest!, data.scopes))} /> : null}
              {p.managers ? (
                <Group>
                  <ManagersTopic testID={`plugin-managers-${p.slug}`} title={tr('admin.plugins.managers')} help={tr('admin.plugins.managersHelp')} stored={p.managers} busy={busy} onSave={(v) => send('PUT', `/${p.slug}/managers`, v, tr('admin.plugins.saved')).then((r) => r !== null)} />
                </Group>
              ) : null}
            </>
          ) : null}

          {admin && p.events?.blocked_at ? (
            <EventsBlocked id={p.slug} busy={busy} onRelease={() => onRelease(p.events!.account_id)} />
          ) : null}
          {admin && p.version && p.events?.earlier && p.effective_scopes?.includes('events:write') ? (
            <View testID={`plugin-earlier-${p.slug}`} style={{ gap: 8 }}>
              <Hint>{tr('admin.plugins.earlierEvents', { count: p.events.earlier })}</Hint>
              <View style={{ alignSelf: 'flex-start' }}>
                <Button testID={`plugin-adopt-${p.slug}`} kind="secondary" label={tr('admin.plugins.adoptEvents')} disabled={busy} onPress={() => void send('POST', `/${p.slug}/adopt-events`, {}, tr('admin.plugins.saved'))} />
              </View>
            </View>
          ) : null}
          {admin && p.events?.own ? <EventsFate id={p.slug} count={p.events.own} value={fate} onChange={setFate} /> : null}

          <View style={[styles.footer, { borderTopColor: t.divider }]}>
            {admin && Object.keys(p.manifest?.collections ?? {}).length && p.manifest?.identity !== 'none' ? <Hint>{tr('admin.plugins.dataRemoveHelp')}</Hint> : null}
            {disabling ? (
              <View testID={`plugin-disable-hint-${p.slug}`} style={{ gap: 8 }}>
                <Hint>{tr('admin.plugins.disableLate')}</Hint>
                <View style={styles.row}>
                  <Button testID={`plugin-disable-confirm-${p.slug}`} kind="secondary" label={tr('admin.plugins.disableConfirm')} disabled={busy} onPress={() => (setDisabling(false), void patch({ status: 'disabled' }))} />
                  <Button kind="ghost" label={tr('common.cancel')} onPress={() => setDisabling(false)} />
                </View>
              </View>
            ) : null}
            {locked ? <Hint testID={`plugin-locked-${p.slug}`}>{tr('admin.plugins.disabledByAdmin')}</Hint> : null}
            <View style={styles.row}>
              {p.version && !disabling && !locked ? (
                <Button
                  testID={`plugin-toggle-${p.slug}`}
                  kind="secondary"
                  label={tr(p.status === 'enabled' ? 'admin.disable' : 'admin.enable')}
                  disabled={busy}
                  onPress={() => (p.status === 'enabled' && p.manifest?.identity === 'none' ? setDisabling(true) : void patch({ status: p.status === 'enabled' ? 'disabled' : 'enabled' }))}
                />
              ) : null}
              {p.previous_version ? (
                <ConfirmButton
                  testID={`plugin-rollback-${p.slug}`}
                  label={tr('admin.plugins.rollback', { version: p.previous_version })}
                  confirm={tr('admin.plugins.rollbackConfirm')}
                  disabled={busy}
                  onPress={() => void send<Uploaded>('POST', `/${p.slug}/rollback`, {}, (r) => tr(r.state === 'review' ? (admin ? 'admin.plugins.rollbackReview' : 'admin.plugins.waiting') : r.status === 'disabled' ? 'admin.plugins.activeOff' : 'admin.plugins.rolledBack', { name, version: r.version }))}
                />
              ) : null}
              {admin ? <ConfirmButton
                testID={`plugin-remove-${p.slug}`}
                label={tr('admin.plugins.remove')}
                confirm={tr('admin.plugins.removeConfirm')}
                disabled={busy}
                onPress={() => void send('DELETE', `/${p.slug}${p.events?.own ? `?events=${fate}` : ''}`, undefined, tr(p.token ? 'admin.plugins.removed' : 'admin.plugins.removedNoService'))}
              /> : null}
            </View>
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** Nur schicken, was die Fassung kennt: Der Server lehnt eine Adresse ohne äußeren Dienst ab. */
function choiceBody(p: AdminPlugin, c: PluginChoice, m: PluginManifest, infos: PluginScopeInfo[]) {
  const { service_url, ...picked } = c;
  const rest = { ...picked, groups_bound: pluginGroupHints(m, c, infos).bound, updated_at: p.updated_at };
  return m.service?.mode === 'external' ? { ...rest, service_url } : rest;
}

function Review({ p, pending, data, busy, onApprove, onReject }: { p: AdminPlugin; pending: NonNullable<AdminPlugin['pending']>; data: PluginOverview; busy: boolean; onApprove: (c: PluginChoice) => void; onReject?: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [choice, setChoice] = useState(() => pluginChoice(p, pending.manifest));
  useDraftGuard(choice);
  const m = pending.manifest;
  const urls = pluginServiceChoice(p, m);
  return (
    <View testID={`plugin-pending-${p.slug}`} style={[styles.box, { borderColor: t.signal }]}>
      <SubHead>{p.version ? tr('admin.plugins.reviewUpdate', { version: pending.version }) : tr('admin.plugins.reviewNew')}</SubHead>
      {p.version ? (
        pending.widened.length ? (
          <>
            <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.plugins.reviewUpdateHelp', { version: p.version })}</Text>
            <Lines testID={`plugin-widened-${p.slug}`} lines={pending.widened.map((w) => pluginWidened(w, m, data, locale))} />
          </>
        ) : (
          <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.plugins.reviewOther')}</Text>
        )
      ) : null}
      <SubHead>{tr('admin.plugins.about')}</SubHead>
      <Lines testID={`plugin-facts-${p.slug}`} lines={pluginFacts(m, data.events, locale)} />
      {m.identity === 'none' ? <Hint>{tr('admin.plugins.anonymous')}</Hint> : null}
      <ChoiceForm p={p} m={m} data={data} choice={choice} onChange={setChoice} slug={p.slug} />
      {urls ? (
        <View testID={`plugin-url-choice-${p.slug}`} style={{ gap: 8 }}>
          <Hint>{tr('admin.plugins.serviceUrlChoice')}</Hint>
          <View style={styles.row}>
            <Chip testID={`plugin-url-current-${p.slug}`} label={tr('admin.plugins.serviceUrlCurrent', { url: urls.current })} selected={choice.service_url === urls.current} onPress={() => setChoice({ ...choice, service_url: urls.current })} />
            <Chip testID={`plugin-url-suggested-${p.slug}`} label={tr('admin.plugins.serviceUrlSuggested', { url: urls.suggested })} selected={choice.service_url === urls.suggested} onPress={() => setChoice({ ...choice, service_url: urls.suggested })} />
          </View>
        </View>
      ) : null}
      <View style={styles.row}>
        <Button
          testID={`plugin-approve-${p.slug}`}
          label={tr('admin.plugins.approve')}
          disabled={busy || pluginGroupHints(m, choice, data.scopes).open || (m.service?.mode === 'external' && !choice.service_url.trim().startsWith('https://'))}
          onPress={() => onApprove(choice)}
        />
        {onReject ? <ConfirmButton testID={`plugin-reject-${p.slug}`} label={tr('admin.plugins.reject')} confirm={tr('admin.plugins.rejectConfirm')} disabled={busy} onPress={onReject} /> : null}
      </View>
    </View>
  );
}

/** Dieselbe wartende Fassung für Betreuer: was neu ist und dass ein Vereins-Admin entscheidet */
function Waiting({ p, pending, data, busy, onReject }: { p: AdminPlugin; pending: NonNullable<AdminPlugin['pending']>; data: PluginOverview; busy: boolean; onReject?: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  return (
    <View testID={`plugin-waiting-${p.slug}`} style={[styles.box, { borderColor: t.signal }]}>
      <Text style={{ fontSize: FS.md, lineHeight: 23, color: t.text }}>{p.version ? tr('admin.plugins.waitingUpdate', { version: pending.version }) : tr('admin.plugins.waitingNew')}</Text>
      {pending.widened.length ? (
        <>
          <Hint>{tr('admin.plugins.waitingWhy')}</Hint>
          <Lines lines={pending.widened.map((w) => pluginWidened(w, pending.manifest, data, locale))} />
        </>
      ) : null}
      {onReject ? (
        <View style={styles.row}>
          <ConfirmButton testID={`plugin-reject-${p.slug}`} label={tr('admin.plugins.reject')} confirm={tr('admin.plugins.rejectConfirm')} disabled={busy} onPress={onReject} />
        </View>
      ) : null}
    </View>
  );
}

function Configure({ p, m, data, busy, onSave }: { p: AdminPlugin; m: PluginManifest; data: PluginOverview; busy: boolean; onSave: (c: PluginChoice) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [open, setOpen] = useState(false);
  // die gespeicherte Adresse gilt vor der aus dem Manifest: Der Admin kann sie geändert haben
  const [choice, setChoice] = useState(() => ({ ...pluginChoice(p, m), service_url: p.service_url ?? '' }));
  useDraftGuard(choice);
  return (
    <View style={{ gap: 12 }}>
      <Pressable testID={`plugin-configure-${p.slug}`} onPress={() => setOpen(!open)} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} style={styles.fold}>
        <SubHead>{tr('admin.plugins.configure')}</SubHead>
        <View style={open ? { transform: [{ rotate: '180deg' }] } : undefined}>
          <ChevronDown size={18} color={t.muted} strokeWidth={2.2} />
        </View>
      </Pressable>
      {open ? (
        <>
          <Lines lines={pluginFacts(m, data.events, locale)} />
          {/* neben einer wartenden Fassung stehen dieselben Felder zweimal da */}
          <ChoiceForm p={p} m={m} data={data} choice={choice} onChange={setChoice} slug={p.pending ? `active-${p.slug}` : p.slug} />
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID={`plugin-save-${p.slug}`} kind="secondary" label={tr('admin.plugins.saveRights')} disabled={busy} onPress={() => onSave(choice)} />
          </View>
        </>
      ) : null}
    </View>
  );
}

/** Wie viele Personen eine Auswahl umfasst, die noch nicht gespeichert ist; `null`, bis der Server geantwortet hat */
function usePeople(access: PluginChoice['access'] | null): number | null {
  const { auth } = useSession();
  const [people, setPeople] = useState<number | null>(null);
  const body = access && JSON.stringify(access);
  useEffect(() => {
    setPeople(null);
    if (!body) return;
    let current = true;
    auth
      .apiSend<{ people: number }>('POST', '/api/v1/admin/access/count', JSON.parse(body))
      .then((r) => current && setPeople(r.people))
      .catch(() => undefined); // nur ein Hinweis; ob die Auswahl gilt, sagt das Speichern
    return () => {
      current = false;
    };
  }, [auth, body]);
  return people;
}

/** Ein Plugin für eine einzelne Gruppe; zur Wahl stehen auch private, soweit der Admin selbst dabei ist */
function OwnGroup({ value, onChange, slug }: { value: string | null; onChange: (id: string | null) => void; slug: string }) {
  const { t: tr } = useI18n();
  const g = useTerms();
  const { data, isLoading } = useQuery<{ id: string; name: string }>("SELECT id, name FROM rudel WHERE kind <> 'all_members' AND archived_at IS NULL ORDER BY name");
  return (
    <View style={{ gap: 10 }}>
      <SubHead>{tr('admin.plugins.ownGroup')}</SubHead>
      <Hint>{tr('admin.plugins.ownGroupHelp', { group: g.the.gen, the: g.the.nom, groups: g.other })}</Hint>
      {!isLoading && value && !data.some((r) => r.id === value) ? <Hint testID={`plugin-own-group-hidden-${slug}`}>{tr('admin.plugins.ownGroupHidden')}</Hint> : null}
      <GroupPicker single testID={`plugin-own-group-${slug}`} itemTestID={`plugin-own-group-${slug}`} groups={data} value={value ? [value] : []} onChange={(ids) => onChange(ids[0] ?? null)} />
    </View>
  );
}

/** Freigabe, Rechte, Verbindungen, Rollen, Gruppen und Adresse: beim Freigeben und später dieselben Felder */
function ChoiceForm({ p, m, data, choice, onChange, slug }: { p: AdminPlugin; m: PluginManifest; data: PluginOverview; choice: PluginChoice; onChange: (c: PluginChoice) => void; slug: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const { data: clubRoles } = useQuery<{ id: string; name: string }>('SELECT id, name FROM club_role ORDER BY sort, name');
  const { data: groups, isLoading } = useQuery<{ id: string; name: string }>(Q_OPEN_GROUPS);
  const infos = [...m.scopes, ...m.optional_scopes].map((s) => data.scopes.find((i) => i.scope === s)).filter((i): i is PluginScopeInfo => !!i);
  const { hints, club, fixed, bound } = pluginGroupHints(m, choice, data.scopes);
  const notices = pluginNotices(m, locale);
  const hidden = isLoading ? [] : choice.group_ids.filter((id) => !groups.some((r) => r.id === id));
  const events = useAllTerms().event.other;
  const move = pluginServiceMove(p, m, choice.service_url);
  const flip = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const people = usePeople(m.identity === 'none' ? choice.access : null);
  return (
    <>
      {m.private_group ? <OwnGroup value={choice.private_group ?? null} onChange={(private_group) => onChange({ ...choice, private_group })} slug={slug} /> : <View style={{ gap: 10 }}>
        <SubHead>{tr('admin.plugins.access')}</SubHead>
        <AccessPicker testID={`plugin-access-${slug}`} value={choice.access} onChange={(access) => onChange({ ...choice, access })} />
        {pluginAccessHints(m, choice.access, people).map((h) => (
          <Hint key={h} testID={`plugin-access-${h}-${slug}`}>
            {tr(`admin.plugins.accessHelp.${h}`, { count: people ?? 0 })}
          </Hint>
        ))}
      </View>}
      <View style={{ gap: 10 }}>
        <SubHead>{tr('admin.plugins.rights')}</SubHead>
        <View testID={`plugin-forward-${slug}`} style={[styles.forward, { borderColor: t.signal, backgroundColor: t.surface }]}>
          <TriangleAlert size={18} color={t.signal} strokeWidth={1.8} />
          <Text style={{ flex: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.plugins.forward')}</Text>
        </View>
        {pageRecognizes(m) ? <Hint testID={`plugin-recognizable-${slug}`}>{tr('admin.plugins.recognizable', { events })}</Hint> : null}
        {infos.length === 0 ? <Hint>{tr('admin.plugins.rightsNone')}</Hint> : null}
        {infos.map((i) => {
          const fixed = m.scopes.includes(i.scope);
          const help = [i.allows, i.warning].filter(Boolean).join(' ');
          return fixed ? (
            <View key={i.scope} testID={`plugin-scope-${slug}-${i.scope}`} style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{i.label}</Text>
                <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text>
              </View>
              <Tag label={tr('admin.plugins.required')} tone="outline" />
            </View>
          ) : (
            <SwitchRow
              key={i.scope}
              testID={`plugin-scope-${slug}-${i.scope}`}
              label={i.label}
              help={`${tr('admin.plugins.optional')}. ${help}`}
              value={choice.scopes.includes(i.scope)}
              onChange={() => onChange({ ...choice, scopes: toggleScope(choice.scopes, i.scope, m, data.scopes) })}
            />
          );
        })}
      </View>

      {notices.length ? (
        <View testID={`plugin-notices-${slug}`} style={{ gap: 8 }}>
          <SubHead>{tr('admin.plugins.notices')}</SubHead>
          <Hint>{tr('admin.plugins.noticesHelp')}</Hint>
          {notices.map((n) => (
            <View key={n.id} style={{ gap: 2 }}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{n.text}</Text>
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{n.to}</Text>
            </View>
          ))}
        </View>
      ) : null}

      {hints.length ? (
        <View style={{ gap: 8 }}>
          <SubHead>{cap(g.other)}</SubHead>
          {fixed ? null : (
            <ChoiceGrid
              label={cap(g.other)}
              value={String(bound)}
              onChange={(k) => onChange(k === 'true' ? { ...choice, groups_bound: true } : { ...choice, groups_bound: false, group_ids: [] })}
              options={[
                { key: 'true', label: tr('admin.plugins.groupsBound', { groups: g.other }), testID: `plugin-bound-${slug}` },
                { key: 'false', label: tr('admin.plugins.groupsUnbound'), testID: `plugin-unbound-${slug}` },
              ]}
            />
          )}
          {hints.map((h) => (
            <Hint key={h} testID={`plugin-groups-${h}-${slug}`}>
              {tr(`admin.plugins.groupsHelp.${h}`, { groups: g.other, events, names: club.join(', ') })}
            </Hint>
          ))}
          {groups.length ? <GroupPicker testID={`plugin-groups-${slug}`} itemTestID={`plugin-group-${slug}`} groups={groups} value={choice.group_ids} onChange={(group_ids) => onChange({ ...choice, groups_bound: true, group_ids })} /> : null}
          {hidden.length ? (
            <View testID={`plugin-groups-hidden-${slug}`} style={{ gap: 8, alignItems: 'flex-start' }}>
              <Hint>{tr('admin.plugins.groupsHidden', { count: hidden.length })}</Hint>
              <Button kind="secondary" label={tr('admin.plugins.groupsHiddenRemove')} onPress={() => onChange({ ...choice, group_ids: choice.group_ids.filter((id) => !hidden.includes(id)) })} />
            </View>
          ) : null}
        </View>
      ) : null}

      {m.connect_hosts.length ? (
        <View style={{ gap: 8 }}>
          <SubHead>{tr('admin.plugins.connect')}</SubHead>
          <Hint>{tr('admin.plugins.connectHelp')}</Hint>
          <View style={styles.row}>
            {m.connect_hosts.map((h) =>
              data.own_hosts.includes(h) ? (
                <Tag key={h} label={`${h}: ${tr('admin.plugins.ownHost')}`} tone="signal" />
              ) : (
                <Chip key={h} testID={`plugin-host-${slug}-${h}`} label={h} selected={choice.connect_hosts.includes(h)} onPress={() => onChange({ ...choice, connect_hosts: flip(choice.connect_hosts, h) })} />
              ),
            )}
          </View>
        </View>
      ) : null}

      {m.roles.length ? (
        <View style={{ gap: 12 }}>
          <SubHead>{tr('admin.plugins.roles')}</SubHead>
          <Hint>{tr('admin.plugins.rolesHelp')}</Hint>
          {m.roles.map((r) => {
            const label = manifestText(r.label, locale);
            const cur = choice.roles[r.id] ?? { club_roles: [], member_ids: [] };
            const set = (next: typeof cur) => onChange({ ...choice, roles: { ...choice.roles, [r.id]: next } });
            return (
              <View key={r.id} testID={`plugin-role-${slug}-${r.id}`} style={{ gap: 8 }}>
                <Text style={{ fontSize: FS.md, color: t.text }}>{label}</Text>
                {clubRoles.length ? (
                  <View style={styles.row}>
                    {clubRoles.map((c) => (
                      <Chip key={c.id} testID={`plugin-role-${slug}-${r.id}-${c.id}`} label={c.name} selected={cur.club_roles.includes(c.id)} onPress={() => set({ ...cur, club_roles: flip(cur.club_roles, c.id) })} />
                    ))}
                  </View>
                ) : (
                  <Hint>{tr('admin.plugins.noClubRoles')}</Hint>
                )}
                <MemberPicker testID={`plugin-people-${slug}-${r.id}`} label={tr('admin.plugins.people', { role: label })} selected={cur.member_ids} onChange={(ids) => set({ ...cur, member_ids: ids })} />
              </View>
            );
          })}
        </View>
      ) : null}

      {m.service?.mode === 'external' ? (
        <TextField
          testID={`plugin-url-${slug}`}
          label={tr('admin.plugins.serviceUrl')}
          help={tr('admin.plugins.serviceUrlHelp')}
          value={choice.service_url}
          onChangeText={(v) => onChange({ ...choice, service_url: v })}
          maxLength={500}
          placeholder="https://…"
          keyboardType="url"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect={false}
        />
      ) : null}
      {move ? (
        <Text testID={`plugin-service-move-${slug}`} accessibilityLiveRegion="polite" style={{ fontSize: FS.sm + 1, color: t.signal }}>{[tr('admin.plugins.serviceMoved'), move === 'path' ? tr('admin.plugins.serviceMovedToken', { token: tr('admin.plugins.tokenRevoke'), secret: tr('admin.plugins.webhookNew') }) : null].filter(Boolean).join(' ')}</Text>
      ) : null}
    </>
  );
}

function SettingsForm({ p, busy, send }: { p: AdminPlugin; busy: boolean; send: Send }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const [rows, setRows] = useState<PluginSetting[]>([]);
  const [input, setInput] = useState<Record<string, string | boolean>>({});
  const any = !!p.manifest?.settings.length;
  useEffect(() => {
    if (!any) return;
    let live = true;
    void auth
      .apiGet<{ settings: PluginSetting[] }>(`${BASE}/${p.slug}/settings`)
      .then((r) => live && setRows(r.settings))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [auth, any, p.slug, p.version]);
  const changed = Object.fromEntries(rows.map((s) => [s.key, pluginSettingInput(s, input[s.key])] as const).filter(([, v]) => v !== undefined));
  useLeaveGuard(Object.keys(changed).length > 0);
  if (!any || !rows.length) return null;

  const store = async (values: Record<string, unknown>) => {
    const r = await send<{ settings: PluginSetting[] }>('PUT', `/${p.slug}/settings`, { values }, tr('admin.plugins.saved'));
    if (!r) return;
    setRows(r.settings);
    setInput((cur) => Object.fromEntries(Object.entries(cur).filter(([k]) => !(k in values))));
  };
  const text = (s: PluginSetting) => (input[s.key] as string | undefined) ?? (s.value === null ? '' : String(s.value));
  const put = (key: string, v: string | boolean) => setInput((cur) => ({ ...cur, [key]: v }));
  return (
    <View testID={`plugin-settings-${p.slug}`} style={{ gap: 12 }}>
      <SubHead>{tr('admin.plugins.settings')}</SubHead>
      {p.settings_missing.length ? <Text testID={`plugin-missing-${p.slug}`} style={{ fontSize: FS.sm + 1, color: t.signal }}>{tr('admin.plugins.settingsMissing')}</Text> : null}
      {rows.map((s) => {
        const name = manifestText(s.label, locale);
        const label = s.required ? `${name} (${tr('admin.plugins.required')})` : name;
        const help = [manifestText(s.help, locale), s.page ? tr('admin.plugins.settingPage') : '', s.type === 'secret' ? tr(s.set ? 'admin.plugins.secretSet' : 'admin.plugins.secretUnset') : ''].filter(Boolean).join(' ');
        const testID = `plugin-setting-${p.slug}-${s.key}`;
        if (s.type === 'boolean') return <SwitchRow key={s.key} testID={testID} label={label} help={help || undefined} value={(input[s.key] as boolean | undefined) ?? s.value === true} onChange={(v) => put(s.key, v)} />;
        if (s.type === 'select')
          return (
            <View key={s.key} testID={testID} style={{ gap: 6 }}>
              <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{label}</Text>
              <View style={styles.row}>
                {s.required ? null : <Chip label={tr('admin.plugins.settingNone')} selected={!text(s)} onPress={() => put(s.key, '')} />}
                {(s.options ?? []).map((o) => (
                  <Chip key={o.value} testID={`${testID}-${o.value}`} label={manifestText(o.label, locale)} selected={text(s) === o.value} onPress={() => put(s.key, o.value)} />
                ))}
              </View>
              {help ? <Hint>{help}</Hint> : null}
            </View>
          );
        return (
          <View key={s.key} style={{ gap: 6 }}>
            <TextField
              testID={testID}
              label={label}
              help={help || undefined}
              value={text(s)}
              onChangeText={(v) => put(s.key, v)}
              maxLength={4000}
              {...(s.type === 'secret' ? { secureTextEntry: true, autoCapitalize: 'none' as const, autoCorrect: false, autoComplete: 'off' as const } : {})}
              {...(s.type === 'number' ? { inputMode: 'decimal' as const } : {})}
            />
            {s.type === 'secret' && s.set && !s.required ? (
              <View style={{ alignSelf: 'flex-start' }}>
                <ConfirmButton testID={`${testID}-clear`} label={tr('admin.plugins.secretClear', { name })} confirm={tr('common.delete')} disabled={busy} onPress={() => void store({ [s.key]: null })} />
              </View>
            ) : null}
          </View>
        );
      })}
      <View style={{ alignSelf: 'flex-start' }}>
        <Button testID={`plugin-settings-save-${p.slug}`} kind="secondary" label={tr('admin.plugins.settingsSave')} disabled={busy || !Object.keys(changed).length} onPress={() => void store(changed)} />
      </View>
    </View>
  );
}

/** Neue Fassung beim Anbieter: suchen, täglich suchen lassen, holen. Geholt geht sie denselben Weg wie hochgeladen. */
function Updates({ p, admin, busy, send, onCheck }: { p: AdminPlugin; admin: boolean; busy: boolean; send: Send; onCheck: (v: boolean) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const u = p.updates!;
  const found = pluginUpdate(p);
  const text = { fontSize: FS.sm + 1, color: t.text };
  return (
    <View testID={`plugin-updates-${p.slug}`} style={{ gap: 8 }}>
      <SubHead>{tr('admin.plugins.updates')}</SubHead>
      {found ? (
        <View testID={`plugin-update-${p.slug}`} style={{ gap: 8, alignItems: 'flex-start' }}>
          <Text style={{ ...text, fontWeight: '700' }}>{tr('admin.plugins.updateFound', { version: found.version })}</Text>
          {found.notes ? <Text style={text}>{manifestText(found.notes, locale)}</Text> : null}
          {found.usable ? (
            <Button
              testID={`plugin-update-install-${p.slug}`}
              kind="secondary"
              label={tr('admin.plugins.updateInstall', { version: found.version })}
              disabled={busy}
              onPress={() => void send<Uploaded>('POST', `/${p.slug}/update`, { version: found.version }, (r) => tr(r.state === 'review' ? (admin ? 'admin.plugins.updateReview' : 'admin.plugins.waiting') : 'admin.plugins.updateActive', { name: manifestText(p.name, locale), version: r.version }))}
            />
          ) : <Text style={{ ...text, color: t.signal }}>{tr('admin.plugins.updateTooOld', { version: found.min_clubforge ?? '' })}</Text>}
        </View>
      ) : null}
      {u.error ? <Text style={{ ...text, color: t.signal }}>{u.error}</Text> : null}
      <SwitchRow testID={`plugin-update-check-${p.slug}`} label={tr('admin.plugins.updateCheck')} help={tr('admin.plugins.updateCheckHelp')} value={u.check} onChange={(v) => (busy ? undefined : onCheck(v))} />
      <View style={[styles.row, { alignItems: 'center' }]}>
        <Button testID={`plugin-update-now-${p.slug}`} kind="secondary" label={tr('admin.plugins.updateNow')} disabled={busy} onPress={() => void send<{ found: { version: string } | null; error: string | null }>('POST', `/${p.slug}/update/check`, {}, (r) => (r.error ? r.error : r.found ? tr('admin.plugins.updateFound', { version: r.found.version }) : tr('admin.plugins.updateNone')))} />
        {u.checked_at ? <Hint>{tr('admin.plugins.updateLast', { when: whenText(u.checked_at, tr, locale) })}</Hint> : null}
      </View>
    </View>
  );
}

/** Auch ohne Dienst in der aktiven Fassung: Der bisherige bekommt offene Löschhinweise noch */
function Deletions({ p }: { p: AdminPlugin }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <>
      {p.deletions.open ? <Hint testID={`plugin-deletions-open-${p.slug}`}>{tr('admin.plugins.deletionsOpen', { count: p.deletions.open })}</Hint> : null}
      {p.deletions.failed ? <Text testID={`plugin-deletions-${p.slug}`} style={{ fontSize: FS.sm + 1, color: t.signal }}>{tr('admin.plugins.deletionsFailed', { count: p.deletions.failed })}</Text> : null}
    </>
  );
}

function ServiceBox({ p, admin, busy, send, keep }: { p: AdminPlugin; admin: boolean; busy: boolean; send: Send; keep: (r: { token?: string; webhook_secret?: string } | null) => unknown }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const tok = p.token!;
  const signal = { fontSize: FS.sm + 1, color: t.signal };
  return (
    <View testID={`plugin-service-${p.slug}`} style={{ gap: 8 }}>
      <SubHead>{tr('admin.plugins.service')}</SubHead>
      {p.container ? <Text testID={`plugin-container-${p.slug}`} style={p.container === 'missing' ? signal : { fontSize: FS.sm + 1, color: t.text }}>{tr(p.container === 'missing' ? 'admin.plugins.containerMissing' : 'admin.plugins.containerReady')}</Text> : null}
      {p.container === 'missing' ? <Text selectable style={{ fontSize: FS.sm + 1, color: t.text, fontFamily: 'monospace' }}>{`deploy/plugin.sh add ${p.slug} --image …`}</Text> : null}
      {p.service_url && !p.container ? <Text selectable style={{ fontSize: FS.sm + 1, color: t.text }}>{p.service_url}</Text> : null}
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>
        {tok.expires_at ? tr('admin.plugins.tokenUntil', { until: fmtDayLong(tok.expires_at, dateLocale(locale), 'always'), used: whenText(tok.last_used_at, tr, locale) }) : tr('admin.plugins.tokenNone')}
      </Text>
      {tok.expires_soon ? <Text testID={`plugin-token-soon-${p.slug}`} style={signal}>{tr('admin.plugins.tokenSoon')}</Text> : null}
      {p.webhook?.failures ? <Text style={signal}>{tr('admin.plugins.webhookFailures', { count: p.webhook.failures })}</Text> : null}
      {p.webhook?.disabled_at ? (
        <View style={{ gap: 8, alignItems: 'flex-start' }}>
          <Text testID={`plugin-webhook-off-${p.slug}`} style={signal}>{tr('admin.plugins.webhookOff')}</Text>
          <Button testID={`plugin-webhook-on-${p.slug}`} kind="secondary" label={tr('admin.plugins.webhookOn')} disabled={busy} onPress={() => void send('POST', `/${p.slug}/webhook/enable`, {}, tr('admin.plugins.saved'))} />
        </View>
      ) : null}
      <Deletions p={p} />
      {admin ? <Hint>{tr('admin.plugins.tokenNewHelp')}</Hint> : null}
      {admin ? <View style={styles.row}>
        <Button testID={`plugin-token-${p.slug}`} kind="secondary" label={tr('admin.plugins.tokenNew')} disabled={busy} onPress={() => void send<{ token: string }>('POST', `/${p.slug}/token`, {}).then(keep)} />
        <ConfirmButton testID={`plugin-token-revoke-${p.slug}`} label={tr('admin.plugins.tokenRevoke')} confirm={tr('admin.plugins.tokenRevokeConfirm')} disabled={busy} onPress={() => void send<{ token: string }>('POST', `/${p.slug}/token`, { revoke: true }).then(keep)} />
        <ConfirmButton testID={`plugin-secret-${p.slug}`} label={tr('admin.plugins.webhookNew')} confirm={tr('admin.plugins.webhookNewConfirm')} disabled={busy} onPress={() => void send<{ webhook_secret: string }>('POST', `/${p.slug}/webhook-secret`, {}).then(keep)} />
      </View> : null}
    </View>
  );
}

/** Öffentlich schalten fragt nach; zurück geht sofort. */
function PublicSwitch({ p, busy, onChange }: { p: AdminPlugin; busy: boolean; onChange: (v: boolean) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const [asking, setAsking] = useState(false);
  const page = p.manifest && publicPage(p.manifest);
  return (
    <View style={{ gap: 8 }}>
      <SwitchRow testID={`plugin-public-${p.slug}`} label={tr('admin.plugins.public')} help={tr('admin.plugins.publicHelp')} value={p.public || asking} onChange={(v) => (busy ? undefined : v ? setAsking(true) : asking ? setAsking(false) : onChange(false))} />
      {!page ? <Text testID={`plugin-public-nopage-${p.slug}`} style={{ fontSize: FS.sm + 1, color: t.signal }}>{tr('admin.plugins.publicNoPage')}</Text> : null}
      {page && p.public ? (
        <Text testID={`plugin-public-link-${p.slug}`} selectable style={{ fontSize: FS.sm + 1, color: t.text }}>
          {tr('admin.plugins.publicLink', { url: anonymousPluginUrl(auth.apiBase || window.location.origin, p.slug, page) })}
        </Text>
      ) : null}
      <Hint testID={`plugin-public-late-${p.slug}`}>{tr('admin.plugins.publicLate')}</Hint>
      {asking && !p.public ? (
        <View accessibilityRole="alert" style={{ gap: 8 }}>
          <Text style={{ fontSize: FS.sm + 1, color: t.signal }}>{tr('admin.plugins.publicConfirm')}</Text>
          <View style={styles.row}>
            <Button testID={`plugin-public-confirm-${p.slug}`} kind="secondary" label={tr('admin.plugins.publicOpen')} disabled={busy} onPress={() => (setAsking(false), onChange(true))} />
            <Button kind="ghost" label={tr('common.cancel')} onPress={() => setAsking(false)} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** Formulare für Leute ohne Konto: je eines ein Schalter. Öffnen fragt nach, Schließen geht sofort. */
function PublicForms({ p, busy, onChange }: { p: AdminPlugin; busy: boolean; onChange: (ids: string[]) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const other = useAllTerms().group.other;
  const [asking, setAsking] = useState<string | null>(null);
  const open = p.public_forms ?? [];
  const small = { fontSize: FS.sm + 1, color: t.signal };
  return (
    <View testID={`plugin-forms-${p.slug}`} style={{ gap: 12 }}>
      <SubHead>{tr('admin.plugins.forms')}</SubHead>
      <Hint>{tr('admin.plugins.formsHelp')}</Hint>
      {p.groups_bound ? <Text style={small}>{tr('admin.plugins.formBound', { other })}</Text> : null}
      {p.manifest!.public_forms!.map((f) => {
        const on = open.includes(f.id);
        const ask = asking === f.id && !on;
        const toggle = (v: boolean) => {
          if (busy) return;
          if (v) setAsking(f.id);
          else if (ask) setAsking(null);
          else onChange(open.filter((x) => x !== f.id));
        };
        return (
          <View key={f.id} style={{ gap: 8 }}>
            {on || !p.groups_bound ? <SwitchRow testID={`plugin-form-${p.slug}-${f.id}`} label={tr('admin.plugins.formOpen', { title: manifestText(f.title, locale) })} help={tr('admin.plugins.formKeep', { count: f.keep_days })} value={on || ask} onChange={toggle} /> : null}
            {!formHasReviewer(p, f.review) ? (
              <Text testID={`plugin-form-nobody-${p.slug}-${f.id}`} style={small}>
                {tr('admin.plugins.formNobody', { roles: f.review.map((r) => manifestText(p.manifest!.roles.find((x) => x.id === r)?.label, locale) || r).join(', ') })}
              </Text>
            ) : null}
            {on ? (
              <Text testID={`plugin-form-link-${p.slug}-${f.id}`} selectable style={{ fontSize: FS.sm + 1, color: t.text }}>
                {tr('admin.plugins.formLink', { url: publicFormUrl(auth.apiBase || window.location.origin, p.slug, f.id) })}
              </Text>
            ) : null}
            {ask ? (
              <View accessibilityRole="alert" style={{ gap: 8 }}>
                <Text style={small}>{tr('admin.plugins.formConfirm')}</Text>
                <View style={styles.row}>
                  <Button testID={`plugin-form-confirm-${p.slug}-${f.id}`} kind="secondary" label={tr('admin.plugins.formConfirmYes')} disabled={busy} onPress={() => (setAsking(null), onChange([...open, f.id]))} />
                  <Button kind="ghost" label={tr('common.cancel')} onPress={() => setAsking(null)} />
                </View>
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  forward: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1 },
  card: { borderRadius: CARD_RADIUS, overflow: 'hidden' },
  head: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingVertical: 14, paddingHorizontal: 16 },
  body: { borderTopWidth: 1, paddingTop: 14, paddingHorizontal: 16, paddingBottom: 16, gap: 18 },
  box: { borderWidth: 1, borderRadius: CARD_RADIUS, padding: 14, gap: 14 },
  fold: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44 },
  footer: { borderTopWidth: 1, paddingTop: 12, gap: 12 },
});
