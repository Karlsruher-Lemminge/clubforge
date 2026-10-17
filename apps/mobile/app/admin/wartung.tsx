/**
 * Verwaltung › Wartung und Hinweise (F-ADM-10): Wartungsfenster ankündigen, beenden, absagen; Systemhinweis für alle
 * setzen und entfernen. Nur Vereins-Admins, nur online (der Server prüft das Recht). Die Banner selbst lesen alle Geräte
 * aus dem Sync (ui/banners.tsx). Erreichbar über Verwaltung › Wartung und Hinweise und das Profil.
 */
import { berlinToIso, dateLocale, fmtDay, fmtTime, isDateValue, isTime, type Locale, localDate, maintenanceState, todayValue, uuid7 } from '@clubforge/core';
import { useState } from 'react';
import { View } from 'react-native';

import { useIsClubAdmin, useMaintenanceWindows, useNowIso, useSystemNotices } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { DateField, TimeField } from '../../src/ui/date-field';
import { FS } from '../../src/ui/fonts';
import { Button, Chip, ConfirmButton, DetailScreen, EmptyState, Group, ListRow, Section, Segmented, StatusPill, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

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
  const admin = useIsClubAdmin();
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
  const dl = dateLocale(locale);

  const run = async (name: string, payload: unknown, ok: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await runOnline(auth, name, payload);
      setDone(ok);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const validDate = isDateValue(date) && isTime(from) && isTime(to) && berlinToIso(date, from) > new Date().toISOString();
  const create = (startIso: string, endIso: string) =>
    run('maintenance.create', { id: uuid7(), starts_at: startIso, ends_at: endIso, message: message.trim() || null, notify }, tr('admin.maintenance.created'));
  const createPlanned = () => {
    const start = berlinToIso(date, from);
    let end = berlinToIso(date, to);
    if (end <= start) end = new Date(Date.parse(end) + 24 * HOUR).toISOString(); // über Mitternacht
    void create(start, end);
  };

  if (!admin)
    return (
      <DetailScreen testID="maintenance-admin" title={tr('admin.home.maintenance')} back="/admin">
        <EmptyState>{tr('admin.adminsOnly')}</EmptyState>
      </DetailScreen>
    );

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
    <DetailScreen
      testID="maintenance-admin"
      title={tr('admin.home.maintenance')}
      subtitle={tr('admin.maintenance.subtitle')}
      back="/admin"
    >
      <View style={{ maxWidth: 720, gap: 20 }}>
        {error ? <Text testID="admin-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
        {done ? <Text testID="admin-done" style={{ fontSize: FS.sm, color: t.text }}>{done}</Text> : null}

        <Section title={tr('admin.maintenance.announce')} testID="maintenance-form">
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.maintenance.intro')}</Text>
          <DateField testID="maint-date" label={tr('admin.maintenance.day')} min={todayValue()} value={date} onChange={setDate} />
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
            <View style={{ flex: 1 }}>
              <TimeField
                testID="maint-start"
                label={tr('admin.maintenance.start')}
                value={from}
                onChange={setFrom}
                error={isDateValue(date) && isTime(from) && berlinToIso(date, from) <= new Date().toISOString() ? tr('admin.maintenance.past') : null}
              />
            </View>
            <View style={{ flex: 1 }}>
              <TimeField testID="maint-end" label={tr('admin.maintenance.end')} value={to} onChange={setTo} help={isTime(from) && isTime(to) && to <= from ? tr('admin.maintenance.nextDay') : undefined} />
            </View>
          </View>
          <TextField testID="maint-message" label={tr('admin.maintenance.message')} value={message} onChangeText={setMessage} maxLength={500} placeholder={tr('admin.maintenance.messagePh')} />
          <SwitchRow testID="maint-notify" label={tr('admin.maintenance.notify')} help={tr('admin.maintenance.notifyHelp')} value={notify} onChange={setNotify} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button testID="maint-create" label={tr('admin.maintenance.create')} disabled={busy || !validDate} onPress={createPlanned} />
            <Button
              testID="maint-now"
              kind="secondary"
              label={tr('admin.maintenance.now')}
              disabled={busy}
              onPress={() => void create(new Date(now).toISOString(), new Date(now + HOUR).toISOString())}
            />
          </View>
        </Section>

        <Section title={current.kind === 'active' ? tr('admin.maintenance.openRunning') : tr('admin.maintenance.open')} testID="maintenance-open">
          {open.length === 0 ? (
            <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.maintenance.none')}</Text>
          ) : (
            <Group>
              {open.map((w) => {
                const running = Date.parse(w.starts_at) <= now;
                const end = localDate(w.ends_at) === localDate(w.starts_at) ? fmtTime(w.ends_at, dl) : whenPlain(w.ends_at, tr, locale);
                return (
                  <ListRow
                    key={w.id}
                    testID={`maint-row-${w.id}`}
                    chevron={false}
                    title={tr('admin.maintenance.row', { start: whenPlain(w.starts_at, tr, locale), end })}
                    subtitle={w.message ?? undefined}
                    trailing={
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <StatusPill label={running ? tr('admin.maintenance.running') : tr('admin.maintenance.planned')} color={running ? t.danger : t.going} />
                        {running ? (
                          <Button testID={`maint-close-${w.id}`} kind="secondary" label={tr('admin.maintenance.close')} disabled={busy} onPress={() => void run('maintenance.close', { id: w.id }, tr('admin.maintenance.closed'))} />
                        ) : null}
                        <ConfirmButton testID={`maint-cancel-${w.id}`} label={tr('admin.maintenance.cancel')} confirm={tr('admin.maintenance.cancelConfirm')} disabled={busy} onPress={() => void run('maintenance.cancel', { id: w.id }, tr('admin.maintenance.cancelled'))} />
                      </View>
                    }
                  />
                );
              })}
            </Group>
          )}
          {past.length ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.maintenance.recent', { list: recent })}</Text> : null}
        </Section>

        <Section title={tr('admin.maintenance.notice')} testID="notice-form">
          <TextField testID="notice-text" label={tr('admin.text')} value={notice} onChangeText={setNotice} maxLength={500} multiline placeholder={tr('admin.maintenance.noticePh')} />
          <Segmented
            value={level}
            onChange={setLevel}
            options={[
              { key: 'info', label: tr('admin.info'), testID: 'notice-level-info' },
              { key: 'warning', label: tr('admin.warning'), testID: 'notice-level-warning' },
            ]}
          />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {([0, 1, 7] as const).map((d) => (
              <Chip key={d} testID={`notice-expiry-${d}`} label={expiryLabel(d, tr)} selected={expiry === d} onPress={() => setExpiry(d)} />
            ))}
          </View>
          <Button
            testID="notice-create"
            label={tr('admin.maintenance.setNotice')}
            disabled={busy || !notice.trim()}
            onPress={() =>
              void run(
                'notice.set',
                { id: uuid7(), message: notice.trim(), level, expires_at: expiry ? new Date(now + expiry * 24 * HOUR).toISOString() : null },
                tr('admin.maintenance.noticeSet'),
              ).then(() => setNotice(''))
            }
          />
          {live.length ? (
            <Group>
              {live.map((n) => {
                const levelLabel = n.level === 'warning' ? tr('admin.warning') : tr('admin.info');
                const subtitle = n.expires_at
                  ? tr('admin.maintenance.noticeUntil', { level: levelLabel, when: whenPlain(n.expires_at, tr, locale) })
                  : levelLabel;
                return (
                  <ListRow
                    key={n.id}
                    testID={`notice-row-${n.id}`}
                    chevron={false}
                    title={n.message}
                    subtitle={subtitle}
                    trailing={<Button testID={`notice-remove-${n.id}`} kind="ghost" color={t.danger} label={tr('admin.remove')} disabled={busy} onPress={() => void run('notice.remove', { id: n.id }, tr('admin.maintenance.noticeRemoved'))} />}
                  />
                );
              })}
            </Group>
          ) : null}
        </Section>
      </View>
    </DetailScreen>
  );
}
