/**
 * Verwaltung › Wartung und Hinweise (F-ADM-10): Wartungsfenster ankündigen, beenden, absagen; Systemhinweis für alle
 * setzen und entfernen. Nur Vereins-Admins, nur online (der Server prüft das Recht). Die Banner selbst lesen alle Geräte
 * aus dem Sync (ui/banners.tsx). Erreichbar über Verwaltung › Wartung und Hinweise und das Profil.
 */
import { addDays, berlinToIso, dateLocale, fmtDay, fmtTime, isDateValue, isTime, type Locale, localDate, maintenanceState, todayValue, uuid7 } from '@clubforge/core';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useMaintenanceWindows, useNowIso, useSystemNotices } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { DateField, TimeField } from '../../src/ui/date-field';
import { AdminPage } from '../../src/ui/admin';
import { AddPanel } from '../../src/ui/admin-forms';
import { FS } from '../../src/ui/fonts';
import { Button, ConfirmButton, Group, Section, Segmented, SwitchRow, Tag, Text, TextField } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

const HOUR = 3_600_000;

type Tr = ReturnType<typeof useI18n>['t'];

function whenPlain(iso: string, tr: Tr, locale: Locale): string {
  const dl = dateLocale(locale);
  return tr('admin.when', { day: fmtDay(iso, dl), time: fmtTime(iso, dl) });
}

function expiryLabel(d: 0 | 1 | 7, tr: Tr): string {
  if (d === 0) return tr('admin.maintenance.noExpiry');
  if (d === 1) return tr('admin.maintenance.oneDay');
  return tr('admin.maintenance.sevenDays');
}

export default function MaintenanceAdmin() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const { data: windows } = useMaintenanceWindows();
  const { data: notices } = useSystemNotices();
  const now = Date.parse(useNowIso(15_000));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const later = new Date(now + 2 * HOUR).toISOString();
  const [date, setDate] = useState(localDate(later));
  // Uhrzeit für die Felder immer 24h (de-DE): die Eingabe liest die Stunde über slice(0, 2).
  const [from, setFrom] = useState(fmtTime(later).slice(0, 2) + ':00');
  const [to, setTo] = useState(fmtTime(new Date(now + 3 * HOUR).toISOString()).slice(0, 2) + ':00');
  const [message, setMessage] = useState('');
  const [notify, setNotify] = useState(false);
  const [notice, setNotice] = useState('');
  const [level, setLevel] = useState<'info' | 'warning'>('info');
  const [expiry, setExpiry] = useState<0 | 1 | 7>(0);
  const [adding, setAdding] = useState<'window' | 'notice' | null>(null);
  const dl = dateLocale(locale);
  // Schnellwahl: abends nach dem Training, morgens vor dem Alltag; sie füllt nur die Felder
  const evening = berlinToIso(todayValue(), '20:00');
  const pick = (day: string, start: string, end: string) => (setDate(day), setFrom(start), setTo(end));

  const run = async (name: string, payload: unknown, ok: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await runOnline(auth, name, payload);
      setDone(ok);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const validDate = isDateValue(date) && isTime(from) && isTime(to) && berlinToIso(date, from) > new Date().toISOString();
  const create = (startIso: string, endIso: string) =>
    run('maintenance.create', { id: uuid7(), starts_at: startIso, ends_at: endIso, message: message.trim() || null, notify }, tr('admin.maintenance.created')).then((ok) => ok && setAdding(null));
  const createPlanned = () => {
    const start = berlinToIso(date, from);
    let end = berlinToIso(date, to);
    if (end <= start) end = new Date(Date.parse(end) + 24 * HOUR).toISOString(); // über Mitternacht
    void create(start, end);
  };

  const current = maintenanceState(windows, now, true);
  const open = windows.filter((w) => !w.cancelled_at && Date.parse(w.ends_at) > now);
  const past = windows.filter((w) => !open.includes(w)).slice(0, 10);
  const live = notices.filter((n) => !n.cancelled_at && (!n.expires_at || Date.parse(n.expires_at) > now));
  const recent = past
    .map((w) => {
      const when = whenPlain(w.starts_at, tr, locale);
      return w.cancelled_at ? tr('admin.maintenance.recentCancelled', { when }) : when;
    })
    .join(' · ');

  return (
    <AdminPage testID="maintenance-admin" title={tr('admin.home.maintenance')} subtitle={tr('admin.maintenance.subtitle')} action={{ error, done }}>
      {/* Entwurf „Startblock“: am Desktop Wartung und Systemhinweis nebeneinander, am Handy untereinander */}
      <View style={styles.columns}>
        <View style={[styles.column, { flexBasis: 360 }]}>
          <Section title={current.kind === 'active' ? tr('admin.maintenance.openRunning') : tr('admin.maintenance.open')} testID="maintenance-open">
            {open.length === 0 ? (
              <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.maintenance.none')}</Text>
            ) : (
              <View style={{ gap: 8 }}>
                {open.map((w) => {
                  const running = Date.parse(w.starts_at) <= now;
                  const end = localDate(w.ends_at) === localDate(w.starts_at) ? fmtTime(w.ends_at, dl) : whenPlain(w.ends_at, tr, locale);
                  return (
                    <View key={w.id} testID={`maint-row-${w.id}`} style={[styles.item, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
                      <View style={{ flexGrow: 1, flexBasis: 200, minWidth: 0, gap: 2 }}>
                        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text, fontVariant: ['tabular-nums'] }}>
                          {tr('admin.maintenance.row', { start: whenPlain(w.starts_at, tr, locale), end })}
                        </Text>
                        {w.message ? <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{w.message}</Text> : null}
                      </View>
                      <Tag label={running ? tr('admin.maintenance.running') : tr('admin.maintenance.planned')} tone={running ? 'signal' : 'chip'} />
                      {running ? (
                        <Button testID={`maint-close-${w.id}`} kind="secondary" label={tr('admin.maintenance.close')} disabled={busy} onPress={() => void run('maintenance.close', { id: w.id }, tr('admin.maintenance.closed'))} />
                      ) : null}
                      <ConfirmButton testID={`maint-cancel-${w.id}`} label={tr('admin.maintenance.cancel')} confirm={tr('admin.maintenance.cancelConfirm')} disabled={busy} onPress={() => void run('maintenance.cancel', { id: w.id }, tr('admin.maintenance.cancelled'))} />
                    </View>
                  );
                })}
              </View>
            )}
            {past.length ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.maintenance.recent', { list: recent })}</Text> : null}
          </Section>

          <AddPanel testID="maint-open" kind="primary" label={tr('admin.maintenance.announce')} open={adding === 'window'} onOpen={(v) => setAdding(v ? 'window' : null)}>
            <View style={{ gap: 14 }}>
              <Text style={{ fontSize: FS.sm + 1, color: t.muted, lineHeight: 21 }}>{tr('admin.maintenance.intro')}</Text>
              <View style={styles.buttons}>
                {evening > new Date(now).toISOString() ? <Button testID="maint-quick-evening" kind="secondary" label={tr('admin.maintenance.evening')} onPress={() => pick(todayValue(), '20:00', '22:00')} /> : null}
                <Button testID="maint-quick-morning" kind="secondary" label={tr('admin.maintenance.morning')} onPress={() => pick(addDays(todayValue(), 1), '06:00', '08:00')} />
              </View>
              <View style={styles.fields}>
                <View style={{ flexGrow: 2, flexBasis: 160, minWidth: 0 }}>
                  <DateField testID="maint-date" label={tr('admin.maintenance.day')} min={todayValue()} value={date} onChange={setDate} />
                </View>
                <View style={{ flexGrow: 1, flexBasis: 100, minWidth: 0 }}>
                  <TimeField
                    testID="maint-start"
                    label={tr('admin.maintenance.start')}
                    value={from}
                    onChange={setFrom}
                    error={isDateValue(date) && isTime(from) && berlinToIso(date, from) <= new Date().toISOString() ? tr('admin.maintenance.past') : null}
                  />
                </View>
                <View style={{ flexGrow: 1, flexBasis: 100, minWidth: 0 }}>
                  <TimeField testID="maint-end" label={tr('admin.maintenance.end')} value={to} onChange={setTo} help={isTime(from) && isTime(to) && to <= from ? tr('admin.maintenance.nextDay') : undefined} />
                </View>
              </View>
              <TextField testID="maint-message" label={tr('admin.maintenance.message')} value={message} onChangeText={setMessage} maxLength={500} placeholder={tr('admin.maintenance.messagePh')} />
              <Group>
                <SwitchRow testID="maint-notify" label={tr('admin.maintenance.notify')} help={tr('admin.maintenance.notifyHelp')} value={notify} onChange={setNotify} />
              </Group>
              <View style={styles.buttons}>
                <Button testID="maint-create" label={tr('admin.maintenance.create')} disabled={busy || !validDate} onPress={createPlanned} />
                <Button
                  testID="maint-now"
                  kind="secondary"
                  label={tr('admin.maintenance.now')}
                  disabled={busy}
                  onPress={() => void create(new Date(now).toISOString(), new Date(now + HOUR).toISOString())}
                />
              </View>
            </View>
          </AddPanel>
        </View>

        <View style={[styles.column, { flexBasis: 320 }]}>
          <Section title={tr('admin.maintenance.visible')} testID="notice-list">
            {live.length ? (
              <View style={{ gap: 8 }}>
                {live.map((n) => {
                  const levelLabel = n.level === 'warning' ? tr('admin.warning') : tr('admin.info');
                  const subtitle = n.expires_at
                    ? tr('admin.maintenance.noticeUntil', { level: levelLabel, when: whenPlain(n.expires_at, tr, locale) })
                    : tr('admin.maintenance.noticeNoExpiry', { level: levelLabel });
                  return (
                    <View key={n.id} testID={`notice-row-${n.id}`} style={[styles.item, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
                      <View style={{ flexGrow: 1, flexBasis: 200, minWidth: 0, gap: 2 }}>
                        <Text style={{ fontSize: FS.md, color: t.text }}>{n.message}</Text>
                        <Text style={{ fontSize: FS.sm, color: t.muted }}>{subtitle}</Text>
                      </View>
                      {n.level === 'warning' ? <Tag label={levelLabel} tone="signal" /> : null}
                      <Button testID={`notice-remove-${n.id}`} kind="secondary" color={t.danger} label={tr('admin.remove')} disabled={busy} onPress={() => void run('notice.remove', { id: n.id }, tr('admin.maintenance.noticeRemoved'))} />
                    </View>
                  );
                })}
              </View>
            ) : (
              <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.maintenance.noNotice')}</Text>
            )}
          </Section>

          <AddPanel testID="notice-open" label={tr('admin.maintenance.notice')} open={adding === 'notice'} onOpen={(v) => setAdding(v ? 'notice' : null)}>
            <View style={{ gap: 14 }}>
              <TextField testID="notice-text" label={tr('admin.text')} value={notice} onChangeText={setNotice} maxLength={500} multiline placeholder={tr('admin.maintenance.noticePh')} />
              <Segmented
                value={level}
                onChange={setLevel}
                options={[
                  { key: 'info', label: tr('admin.info'), testID: 'notice-level-info' },
                  { key: 'warning', label: tr('admin.warning'), testID: 'notice-level-warning' },
                ]}
              />
              <Segmented
                radio
                value={String(expiry)}
                onChange={(k) => setExpiry(Number(k) as 0 | 1 | 7)}
                options={([0, 1, 7] as const).map((d) => ({ key: String(d), label: expiryLabel(d, tr), testID: `notice-expiry-${d}` }))}
              />
              <View style={{ alignSelf: 'flex-start' }}>
                <Button
                  testID="notice-create"
                  label={tr('admin.maintenance.setNotice')}
                  disabled={busy || !notice.trim()}
                  onPress={() =>
                    void run(
                      'notice.set',
                      { id: uuid7(), message: notice.trim(), level, expires_at: expiry ? new Date(now + expiry * 24 * HOUR).toISOString() : null },
                      tr('admin.maintenance.noticeSet'),
                    ).then((ok) => ok && (setNotice(''), setAdding(null)))
                  }
                />
              </View>
            </View>
          </AddPanel>
        </View>
      </View>
    </AdminPage>
  );
}

const styles = StyleSheet.create({
  columns: { flexDirection: 'row', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' },
  column: { flexGrow: 1, flexShrink: 1, minWidth: 0, gap: 24 },
  fields: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'flex-start' },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  item: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 14, borderRadius: CARD_RADIUS },
});
