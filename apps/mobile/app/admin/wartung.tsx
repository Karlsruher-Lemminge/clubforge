/**
 * Verwaltung › Wartung und Hinweise (F-ADM-10): Wartungsfenster ankündigen, beenden, absagen; Systemhinweis für alle
 * setzen und entfernen. Nur Vereins-Admins, nur online (der Server prüft das Recht). Die Banner selbst lesen alle Geräte
 * aus dem Sync (ui/banners.tsx). Erreichbar über Verwaltung › Wartung und Hinweise und das Profil.
 */
import { berlinToIso, fmtDay, fmtTime, isDateValue, isTime, localDate, maintenanceState, todayValue, uuid7 } from '@clubforge/core';
import { useState } from 'react';
import { View } from 'react-native';

import { useIsClubAdmin, useMaintenanceWindows, useNowIso, useSystemNotices } from '../../src/data';
import { errorText, runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { DateField, TimeField } from '../../src/ui/date-field';
import { FS } from '../../src/ui/fonts';
import { Button, Chip, ConfirmButton, DetailScreen, EmptyState, Group, ListRow, Section, Segmented, StatusPill, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const HOUR = 3_600_000;
const when = (iso: string) => `${fmtDay(iso)}, ${fmtTime(iso)}`;

export default function MaintenanceAdmin() {
  const t = useTheme();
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
  const [from, setFrom] = useState(fmtTime(later).slice(0, 2) + ':00');
  const [to, setTo] = useState(fmtTime(new Date(now + 3 * HOUR).toISOString()).slice(0, 2) + ':00');
  const [message, setMessage] = useState('');
  const [notify, setNotify] = useState(false);
  const [notice, setNotice] = useState('');
  const [level, setLevel] = useState<'info' | 'warning'>('info');
  const [expiry, setExpiry] = useState<0 | 1 | 7>(0);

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
    run('maintenance.create', { id: uuid7(), starts_at: startIso, ends_at: endIso, message: message.trim() || null, notify }, 'Wartungsfenster angelegt.');
  const createPlanned = () => {
    const start = berlinToIso(date, from);
    let end = berlinToIso(date, to);
    if (end <= start) end = new Date(Date.parse(end) + 24 * HOUR).toISOString(); // über Mitternacht
    void create(start, end);
  };

  if (!admin)
    return (
      <DetailScreen testID="maintenance-admin" title="Wartung und Hinweise" back="/admin">
        <EmptyState>Diese Seite ist nur für Vereins-Admins.</EmptyState>
      </DetailScreen>
    );

  const current = maintenanceState(windows, now, true);
  const open = windows.filter((w) => !w.cancelled_at && Date.parse(w.ends_at) > now);
  const past = windows.filter((w) => !open.includes(w)).slice(0, 10);
  const live = notices.filter((n) => !n.cancelled_at && (!n.expires_at || Date.parse(n.expires_at) > now));

  return (
    <DetailScreen
      testID="maintenance-admin"
      title="Wartung und Hinweise"
      subtitle="Alle Geräte bekommen Wartungsfenster und Hinweise vorher per Sync und zeigen sie auch ohne Verbindung an."
      back="/admin"
    >
      <View style={{ maxWidth: 720, gap: 20 }}>
        {error ? <Text testID="admin-error" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
        {done ? <Text testID="admin-done" style={{ fontSize: FS.sm, color: t.text }}>{done}</Text> : null}

        <Section title="Wartungsfenster ankündigen" testID="maintenance-form">
          <Text style={{ fontSize: FS.sm, color: t.muted }}>
            Ab 48 Stunden vorher erscheint ein Hinweis, während der Wartung „Wartungsarbeiten im Gange“. Herunterfahren erst zum Beginn: Bis dahin arbeitet
            der Server normal.
          </Text>
          <DateField testID="maint-date" label="Tag" min={todayValue()} value={date} onChange={setDate} />
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
            <View style={{ flex: 1 }}>
              <TimeField
                testID="maint-start"
                label="Beginn"
                value={from}
                onChange={setFrom}
                error={isDateValue(date) && isTime(from) && berlinToIso(date, from) <= new Date().toISOString() ? 'Liegt in der Vergangenheit.' : null}
              />
            </View>
            <View style={{ flex: 1 }}>
              <TimeField testID="maint-end" label="Voraussichtliches Ende" value={to} onChange={setTo} help={isTime(from) && isTime(to) && to <= from ? 'am nächsten Tag' : undefined} />
            </View>
          </View>
          <TextField testID="maint-message" label="Text (optional)" value={message} onChangeText={setMessage} maxLength={500} placeholder="z. B. Update auf die neue Version" />
          <SwitchRow testID="maint-notify" label="Alle benachrichtigen" help="Eintrag in der Glocke; sonst nur das Banner" value={notify} onChange={setNotify} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button testID="maint-create" label="Ankündigen" disabled={busy || !validDate} onPress={createPlanned} />
            <Button
              testID="maint-now"
              kind="secondary"
              label="Jetzt beginnen (1 Stunde)"
              disabled={busy}
              onPress={() => void create(new Date(now).toISOString(), new Date(now + HOUR).toISOString())}
            />
          </View>
        </Section>

        <Section title={current.kind === 'active' ? 'Läuft und geplant' : 'Geplant'} testID="maintenance-open">
          {open.length === 0 ? (
            <Text style={{ fontSize: FS.md, color: t.muted }}>Kein Wartungsfenster geplant.</Text>
          ) : (
            <Group>
              {open.map((w) => {
                const running = Date.parse(w.starts_at) <= now;
                return (
                  <ListRow
                    key={w.id}
                    testID={`maint-row-${w.id}`}
                    chevron={false}
                    title={`${when(w.starts_at)} – ${localDate(w.ends_at) === localDate(w.starts_at) ? fmtTime(w.ends_at) : when(w.ends_at)} Uhr`}
                    subtitle={w.message ?? undefined}
                    trailing={
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <StatusPill label={running ? 'läuft' : 'geplant'} color={running ? t.danger : t.going} />
                        {running ? (
                          <Button testID={`maint-close-${w.id}`} kind="secondary" label="Beenden" disabled={busy} onPress={() => void run('maintenance.close', { id: w.id }, 'Wartung beendet.')} />
                        ) : null}
                        <ConfirmButton testID={`maint-cancel-${w.id}`} label="Absagen" confirm="Wirklich absagen" disabled={busy} onPress={() => void run('maintenance.cancel', { id: w.id }, 'Wartungsfenster abgesagt.')} />
                      </View>
                    }
                  />
                );
              })}
            </Group>
          )}
          {past.length ? (
            <Text style={{ fontSize: FS.sm, color: t.muted }}>
              Zuletzt: {past.map((w) => `${when(w.starts_at)}${w.cancelled_at ? ' (abgesagt)' : ''}`).join(' · ')}
            </Text>
          ) : null}
        </Section>

        <Section title="Systemhinweis für alle" testID="notice-form">
          <TextField testID="notice-text" label="Text" value={notice} onChangeText={setNotice} maxLength={500} multiline placeholder="z. B. Die Halle ist am Samstag gesperrt." />
          <Segmented
            value={level}
            onChange={setLevel}
            options={[
              { key: 'info', label: 'Info', testID: 'notice-level-info' },
              { key: 'warning', label: 'Warnung', testID: 'notice-level-warning' },
            ]}
          />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {([0, 1, 7] as const).map((d) => (
              <Chip key={d} testID={`notice-expiry-${d}`} label={d === 0 ? 'Ohne Ablauf' : d === 1 ? '1 Tag' : '7 Tage'} selected={expiry === d} onPress={() => setExpiry(d)} />
            ))}
          </View>
          <Button
            testID="notice-create"
            label="Hinweis setzen"
            disabled={busy || !notice.trim()}
            onPress={() =>
              void run(
                'notice.set',
                { id: uuid7(), message: notice.trim(), level, expires_at: expiry ? new Date(now + expiry * 24 * HOUR).toISOString() : null },
                'Hinweis gesetzt.',
              ).then(() => setNotice(''))
            }
          />
          {live.length ? (
            <Group>
              {live.map((n) => (
                <ListRow
                  key={n.id}
                  testID={`notice-row-${n.id}`}
                  chevron={false}
                  title={n.message}
                  subtitle={`${n.level === 'warning' ? 'Warnung' : 'Info'}${n.expires_at ? `, bis ${when(n.expires_at)} Uhr` : ''}`}
                  trailing={<Button testID={`notice-remove-${n.id}`} kind="ghost" color={t.danger} label="Entfernen" disabled={busy} onPress={() => void run('notice.remove', { id: n.id }, 'Hinweis entfernt.')} />}
                />
              ))}
            </Group>
          ) : null}
        </Section>
      </View>
    </DetailScreen>
  );
}
