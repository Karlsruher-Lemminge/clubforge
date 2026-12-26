/**
 * Verwaltung › Google-Kalender (SPEC.md F-CAL-02, optionales Modul `gcal`): Service-Account-Schlüssel hinterlegen,
 * einschalten, gemeinsamen Kalender und Kalender je Abteilung oder Rudel festlegen, neu abgleichen. Nur Vereins-Admins,
 * nur online über `/api/v1/admin/gcal`; den Schlüssel zeigt der Server nie wieder an. Der Inhalt steckt in
 * `GcalPanel`, damit ihn der Admin-Bereich (Module/Einstellungen) einhängen kann; `app/admin/google-kalender.tsx` ist
 * die eigenständige Seite.
 */
import { cap, dateLocale, fmtDay, fmtTime, type Locale } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { FAMILY, FS, MONO } from './fonts';
import { TriangleAlert } from './icons';
import { Button, Chip, ConfirmButton, Group, Section, SwitchRow, Tag, Text, TextField } from './kit';
import { CARD_RADIUS, useTheme } from './theme';

interface Status {
  configured: boolean;
  enabled: boolean;
  client_email: string | null;
  default_calendar_id: string | null;
  /** fehlt bei Servern vor 0.8.7 */
  meeting_links?: boolean;
  last_sync_at: string | null;
  last_error: string | null;
  queue: number;
  mapped: number;
  purge_pending: boolean;
  targets: { id: string; kind: 'rudel' | 'department'; ref_id: string; name: string; calendar_id: string }[];
  departments: { id: string; name: string }[];
  rudel: { id: string; name: string }[];
}

const BASE = '/api/v1/admin/gcal';

type Tr = ReturnType<typeof useI18n>['t'];

function whenText(iso: string | null, tr: Tr, locale: Locale): string {
  if (!iso) return '–';
  const dl = dateLocale(locale);
  return tr('admin.when', { day: fmtDay(iso, dl), time: fmtTime(iso, dl) });
}

function accessLabel(s: Status, tr: Tr): string {
  if (s.enabled) return tr('admin.gcal.on');
  if (s.configured) return tr('admin.gcal.configuredOff');
  return tr('admin.gcal.notConfigured');
}

export function GcalPanel() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const g = useTerms();
  const { event: E, department: D } = useAllTerms();
  const n = (k: number) => `${k} ${k === 1 ? E.one : E.other}`;
  const { auth } = useSession();
  const [s, setS] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [key, setKey] = useState('');
  const [defaultCal, setDefaultCal] = useState<string | null>(null);
  const [pick, setPick] = useState<{ kind: 'rudel' | 'department'; id: string } | null>(null);
  const [cal, setCal] = useState('');
  // Ausschalten oder „Alles entfernen“: erst fragen, ob die übertragenen Termine in Google bleiben sollen
  const [ask, setAsk] = useState<'off' | 'purge' | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);

  const load = useCallback(async () => {
    try {
      setS(await auth.apiGet<Status>(BASE));
    } catch (e) {
      setError(errorText(e));
    }
  }, [auth, errorText]);
  useEffect(() => void load(), [load]);

  const send = async (method: 'PUT' | 'POST' | 'DELETE', path: string, body: unknown, ok: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await auth.apiSend(method, BASE + path, body);
      setDone(ok);
      await load();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!s) return error ? <Text testID="admin-error" style={{ color: t.danger }}>{error}</Text> : null;
  const defaultValue = defaultCal ?? s.default_calendar_id ?? '';
  const showKey = !s.configured || keyOpen;

  return (
    <View testID="gcal-panel" style={{ maxWidth: 980, gap: 22 }}>
      <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23 }}>
        {tr('admin.gcal.intro', { events: E.other, groups: g.other, groupGen: g.the.gen, deptGen: D.the.gen })}
      </Text>
      {error ? <Text testID="admin-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
      {done ? <Text testID="admin-done" accessibilityLiveRegion="polite" style={{ fontSize: FS.sm, color: t.goingInk }}>{done}</Text> : null}

      <View testID="gcal-state" accessibilityLabel={tr('admin.gcal.state', { when: whenText(s.last_sync_at, tr, locale), events: n(s.mapped), count: s.queue })} style={styles.stats}>
        <Stat label={tr('admin.gcal.statLast')} value={s.last_sync_at ? lastSync(s.last_sync_at, tr, locale) : '–'} color={t.text} />
        <Stat label={tr('admin.gcal.statMapped', { events: E.other })} value={String(s.mapped)} color={t.text} />
        <Stat label={tr('admin.gcal.statQueue')} value={String(s.queue)} color={t.text} />
      </View>

      {s.last_error ? (
        <View accessibilityRole="alert" style={[styles.alert, { borderColor: t.signal }]}>
          <TriangleAlert size={20} color={t.signal} strokeWidth={2.2} />
          <Text testID="gcal-last-error" style={{ flex: 1, fontSize: FS.md, color: t.text, lineHeight: 22 }}>{tr('admin.gcal.lastError', { error: s.last_error })}</Text>
        </View>
      ) : null}

      <View style={[styles.box, { borderColor: t.divider }]}>
        <Section title={tr('admin.gcal.access')} testID="gcal-access" action={<Tag label={accessLabel(s, tr)} tone={s.enabled ? 'chip' : 'outline'} />}>
          <View style={{ gap: 12 }}>
            {s.client_email ? (
              <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>
                {tr('admin.gcal.serviceAccount')}{' '}
                <Text testID="gcal-client-email" style={{ color: t.text }}>{s.client_email}</Text>
              </Text>
            ) : null}
            {showKey ? (
              <>
                <TextField
                  testID="gcal-key"
                  label={s.configured ? tr('admin.gcal.keyNew') : tr('admin.gcal.key')}
                  help={tr('admin.gcal.keyHelp')}
                  value={key}
                  onChangeText={setKey}
                  multiline
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder='{"type": "service_account", …}'
                  style={{ fontFamily: MONO, fontSize: FS.sm }}
                />
                <View style={styles.row}>
                  <Button
                    testID="gcal-key-save"
                    label={tr('admin.gcal.keySave')}
                    disabled={busy || !key.trim()}
                    onPress={() => void send('PUT', '', { service_account: key.trim() }, tr('admin.gcal.keySaved')).then((ok) => ok && (setKey(''), setKeyOpen(false)))}
                  />
                  {s.configured ? <Button kind="ghost" label={tr('common.cancel')} onPress={() => (setKey(''), setKeyOpen(false))} /> : null}
                </View>
              </>
            ) : (
              <View style={{ alignSelf: 'flex-start' }}>
                <Button testID="gcal-key-open" kind="secondary" label={tr('admin.gcal.keyNew')} onPress={() => setKeyOpen(true)} />
              </View>
            )}
            <Group>
              <SwitchRow
                testID="gcal-enabled"
                label={tr('admin.gcal.syncOn')}
                help={s.configured ? tr('admin.gcal.syncHelpOn') : tr('admin.gcal.syncHelpOff')}
                value={s.enabled}
                onChange={(v) =>
                  !v && s.mapped > 0 ? setAsk('off') : void send('PUT', '', { enabled: v }, v ? tr('admin.gcal.syncEnabled') : tr('admin.gcal.syncDisabled'))
                }
              />
              {s.meeting_links === undefined ? null : (
                <SwitchRow
                  testID="gcal-meeting-links"
                  label={tr('admin.gcal.meetingLinks')}
                  help={tr('admin.gcal.meetingLinksHelp')}
                  value={s.meeting_links}
                  onChange={(v) => void send('PUT', '', { meeting_links: v }, tr('admin.gcal.meetingLinksSaved'))}
                />
              )}
            </Group>
            {ask ? (
              <View testID="gcal-ask" accessibilityRole="alert" style={[styles.ask, { borderColor: t.signal }]}>
                <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{tr('admin.gcal.ask', { count: s.mapped, events: n(s.mapped) })}</Text>
                <View style={styles.row}>
                  <Button
                    testID="gcal-purge-confirm"
                    kind="danger"
                    label={tr('admin.gcal.purgeOff')}
                    disabled={busy}
                    onPress={() => void send('POST', '/purge', {}, tr('admin.gcal.purgeDone', { events: E.other })).then(() => setAsk(null))}
                  />
                  {ask === 'off' ? (
                    <Button
                      testID="gcal-off-keep"
                      kind="secondary"
                      label={tr('admin.gcal.onlyOff')}
                      disabled={busy}
                      onPress={() => void send('PUT', '', { enabled: false }, tr('admin.gcal.syncDisabled')).then(() => setAsk(null))}
                    />
                  ) : null}
                  <Button testID="gcal-ask-cancel" kind="ghost" label={tr('common.cancel')} onPress={() => setAsk(null)} />
                </View>
              </View>
            ) : null}
            {s.purge_pending ? (
              <Text testID="gcal-purge-pending" accessibilityLiveRegion="polite" style={{ fontSize: FS.sm + 1, color: t.signal }}>
                {tr('admin.gcal.purging')}
              </Text>
            ) : null}
            <View style={styles.row}>
              <Button testID="gcal-resync" kind="secondary" label={tr('admin.gcal.resync')} disabled={busy || !s.configured} onPress={() => void send('POST', '/resync', {}, tr('admin.gcal.resyncDone'))} />
              <Button
                testID="gcal-purge"
                kind="secondary"
                color={t.danger}
                label={tr('admin.gcal.purge')}
                disabled={busy || !s.configured || s.mapped === 0 || s.purge_pending}
                onPress={() => setAsk('purge')}
              />
            </View>
          </View>
        </Section>
      </View>

      <Section title={tr('admin.gcal.calendars')} testID="gcal-calendars">
        <View style={{ gap: 12 }}>
          <View style={[styles.row, { alignItems: 'flex-start', gap: 10 }]}>
            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 320, minWidth: 0 }}>
              <TextField
                testID="gcal-default"
                label={tr('admin.gcal.shared')}
                help={tr('admin.gcal.sharedHelp', { events: E.other })}
                value={defaultValue}
                onChangeText={setDefaultCal}
                autoCapitalize="none"
                keyboardType="email-address"
                inputMode="email"
                autoCorrect={false}
              />
            </View>
            <View style={{ paddingTop: 26 }}>
              <Button
                testID="gcal-default-save"
                kind="secondary"
                label={tr('common.save')}
                disabled={busy || defaultValue === (s.default_calendar_id ?? '')}
                onPress={() => void send('PUT', '', { default_calendar_id: defaultValue.trim() }, tr('admin.gcal.sharedSaved')).then(() => setDefaultCal(null))}
              />
            </View>
          </View>

          <Text accessibilityRole="header" style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text, marginTop: 8 }}>
            {tr('admin.gcal.own', { dept: D.a.acc, group: g.a.acc })}
          </Text>
          {s.targets.length ? (
            <View style={[styles.table, { borderColor: t.divider }]}>
              {s.targets.map((x, i) => (
                <View key={x.id} testID={`gcal-target-${x.ref_id}`} style={[styles.target, i > 0 && { borderTopWidth: 1, borderTopColor: t.divider }]}>
                  <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }}>
                    <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{x.name}</Text>
                    <Text style={{ fontSize: FS.sm, color: t.muted }}>{x.kind === 'department' ? cap(D.one) : cap(g.one)}</Text>
                  </View>
                  <Text style={{ flexGrow: 2, flexShrink: 1, flexBasis: 240, minWidth: 0, fontSize: FS.sm + 1, color: t.text }}>{x.calendar_id}</Text>
                  <ConfirmButton testID={`gcal-target-remove-${x.ref_id}`} label={tr('admin.remove')} confirm={tr('admin.gcal.removeConfirm')} disabled={busy} onPress={() => void send('DELETE', `/targets/${x.id}`, undefined, tr('admin.gcal.removed'))} />
                </View>
              ))}
            </View>
          ) : null}
          <View style={[styles.dashed, { borderColor: t.border }]}>
            {s.departments.length ? (
              <View style={[styles.row, { gap: 6 }]}>
                {s.departments.map((d) => (
                  <Chip key={d.id} testID={`gcal-pick-department-${d.id}`} label={d.name} selected={pick?.id === d.id} onPress={() => setPick({ kind: 'department', id: d.id })} />
                ))}
              </View>
            ) : null}
            <View style={[styles.row, { gap: 6 }]}>
              {s.rudel.map((r) => (
                <Chip key={r.id} testID={`gcal-pick-rudel-${r.id}`} label={r.name} selected={pick?.id === r.id} onPress={() => setPick({ kind: 'rudel', id: r.id })} />
              ))}
            </View>
            <View style={[styles.row, { alignItems: 'flex-end', gap: 10 }]}>
              <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 280, minWidth: 0 }}>
                <TextField
                  testID="gcal-target-calendar"
                  label={tr('admin.gcal.calendarId')}
                  value={cal}
                  onChangeText={setCal}
                  placeholder="…@group.calendar.google.com"
                  autoCapitalize="none"
                  keyboardType="email-address"
                  inputMode="email"
                  autoCorrect={false}
                />
              </View>
              <Button
                testID="gcal-target-add"
                label={tr('admin.gcal.assign')}
                disabled={busy || !pick || cal.trim().length < 3}
                onPress={() =>
                  void send(
                    'POST',
                    '/targets',
                    { [pick!.kind === 'rudel' ? 'rudel_id' : 'department_id']: pick!.id, calendar_id: cal.trim() },
                    tr('admin.gcal.assigned'),
                  ).then((ok) => {
                    if (ok) {
                      setPick(null);
                      setCal('');
                    }
                  })
                }
              />
            </View>
          </View>
        </View>
      </Section>
    </View>
  );
}

/** Kennzahl: Beschriftung über einer großen Zahl in der Titel-Schrift (Entwurf „Startblock“). */
function Stat({ label, value, color }: { label: string; value: string; color: string }) {
  const t = useTheme();
  return (
    <View style={[styles.stat, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{label}</Text>
      <Text style={{ fontFamily: FAMILY.display, fontSize: 34, lineHeight: 38, color, fontVariant: ['tabular-nums'] }}>{value}</Text>
    </View>
  );
}

/** „heute 10:14“ bzw. Tag und Uhrzeit, kurz genug für die Kennzahl. */
function lastSync(iso: string, tr: Tr, locale: Locale): string {
  const dl = dateLocale(locale);
  const same = new Date(iso).toDateString() === new Date().toDateString();
  return same ? tr('admin.gcal.today', { time: fmtTime(iso, dl) }) : tr('admin.when', { day: fmtDay(iso, dl), time: fmtTime(iso, dl) });
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  stats: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  stat: { flexGrow: 1, flexShrink: 1, flexBasis: 160, paddingVertical: 14, paddingHorizontal: 16, borderRadius: CARD_RADIUS, gap: 2 },
  alert: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderWidth: 1, borderRadius: CARD_RADIUS },
  box: { padding: 16, borderWidth: 1, borderRadius: CARD_RADIUS },
  ask: { padding: 14, borderWidth: 2, borderRadius: CARD_RADIUS, gap: 10 },
  table: { borderWidth: 1, borderRadius: CARD_RADIUS, overflow: 'hidden' },
  target: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14 },
  dashed: { padding: 12, borderWidth: 1, borderStyle: 'dashed', borderRadius: CARD_RADIUS, gap: 10 },
});
