/**
 * Verwaltung › Standardwerte (SPEC-plattform § 4.2): Vorbelegung neuer Termine und die Standardkanäle der
 * Benachrichtigungen für diesen Verein. Was eine Person selbst eingestellt hat, geht weiter vor.
 */
import { type Channels, eventDefaultsOf, fmtTerms, matrixWithDefaults, NOTIFICATION_MATRIX, REMINDER_OPTIONS } from '@clubforge/core';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Card, Chip, Section, SwitchRow, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const DEADLINES: [number | null, string][] = [
  [null, 'Keiner'],
  [60, '1 Std. vorher'],
  [180, '3 Std. vorher'],
  [1440, '1 Tag vorher'],
];
const CHANNELS: ['push' | 'mail' | 'bell', string][] = [
  ['push', 'Push'],
  ['mail', 'Mail'],
  ['bell', 'Glocke'],
];

export default function AdminDefaults() {
  const t = useTheme();
  const g = useTerms();
  const terms = useAllTerms();
  const cfg = useClubConfig();
  const a = useAdminAction();
  const [ev, setEv] = useState(eventDefaultsOf(cfg));
  const [rules, setRules] = useState<Record<string, Channels>>({});
  useEffect(() => setEv(eventDefaultsOf({ event_defaults: cfg.event_defaults })), [cfg.event_defaults]);
  useEffect(() => setRules(cfg.notify_defaults?.rules ?? {}), [cfg.notify_defaults]);

  const rows = matrixWithDefaults(NOTIFICATION_MATRIX, { notify_defaults: { rules } });
  const base = new Map(NOTIFICATION_MATRIX.map((r) => [r.key, r]));
  const flip = (key: string, ch: 'push' | 'mail' | 'bell') => {
    const r = rows.find((x) => x.key === key)!;
    const next: Channels = { ...rules[key], [ch]: !r[ch] };
    if (next[ch] === base.get(key)![ch]) delete next[ch]; // wieder wie der Produktstandard
    setRules((all) => {
      const copy = { ...all };
      if (Object.keys(next).length) copy[key] = next;
      else delete copy[key];
      return copy;
    });
  };

  return (
    <AdminPage testID="admin-defaults" title="Standardwerte" subtitle={`Für neue ${terms.event.other} und für Benachrichtigungen`} action={a}>
      <Section title={`Neue ${terms.event.other}`} testID="event-defaults">
        <Card>
          <SwitchRow testID="def-waitlist" label="Warteliste" value={ev.waitlist} onChange={(v) => setEv({ ...ev, waitlist: v })} />
          <SwitchRow testID="def-guests" label="Gäste erlaubt" value={ev.allow_guests} onChange={(v) => setEv({ ...ev, allow_guests: v })} />
        </Card>
        <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>Anmeldeschluss</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {DEADLINES.map(([min, label]) => (
            <Chip key={label} testID={`def-deadline-${min ?? 'none'}`} label={label} selected={ev.rsvp_deadline_min === min} onPress={() => setEv({ ...ev, rsvp_deadline_min: min })} />
          ))}
        </View>
        <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{`Erinnerung vor ${terms.event.the.dat} (Standard, jede Person kann ihn ändern)`}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {REMINDER_OPTIONS.map((r) => (
            <Chip key={r.min} testID={`def-reminder-${r.min}`} label={r.label} selected={ev.reminder_min === r.min} onPress={() => setEv({ ...ev, reminder_min: r.min })} />
          ))}
        </View>
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="def-event-save" label="Speichern" disabled={a.busy} onPress={() => void a.save('event_defaults', ev, 'Standardwerte gespeichert.')} />
        </View>
      </Section>

      <Section title="Benachrichtigungen" testID="notify-defaults">
        <Hint>Hervorgehoben ist eingeschaltet. Gilt für alle, die die Regel nicht selbst eingestellt haben.</Hint>
        <Card>
          {rows.map((r) => (
            <View key={r.key} style={{ gap: 6, paddingVertical: 6 }}>
              <Text style={{ fontSize: FS.md, color: t.text }}>{fmtTerms(r.label, g, terms)}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {CHANNELS.map(([ch, label]) =>
                  r.forced === ch ? (
                    <Chip key={ch} label={`${label} (immer)`} selected onPress={() => undefined} />
                  ) : (
                    <Chip key={ch} testID={`def-${r.key}-${ch}`} label={label} selected={r[ch]} onPress={() => flip(r.key, ch)} />
                  ),
                )}
              </View>
            </View>
          ))}
        </Card>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button testID="def-notify-save" label="Speichern" disabled={a.busy} onPress={() => void a.save('notify_defaults', { rules }, 'Standardkanäle gespeichert.')} />
          <Button kind="ghost" label="Auf Produktstandard zurücksetzen" disabled={a.busy} onPress={() => void a.run('config.unset', { key: 'notify_defaults' }, 'Zurückgesetzt.')} />
        </View>
      </Section>
    </AdminPage>
  );
}
