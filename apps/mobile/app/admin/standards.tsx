/**
 * Verwaltung › Standardwerte (SPEC-plattform § 4.2): Vorbelegung neuer Termine und die Standardkanäle der
 * Benachrichtigungen für diesen Verein. Was eine Person selbst eingestellt hat, geht weiter vor.
 */
import { type Channels, eventDefaultsOf, fmtTerms, matrixWithDefaults, type NotificationChannel, NOTIFICATION_MATRIX, REMINDER_OPTIONS } from '@clubforge/core';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Card, Chip, Section, SwitchRow, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const DEADLINE_MIN = [null, 60, 180, 1440] as const;
const CHANNELS: NotificationChannel[] = ['push', 'mail', 'bell'];

function deadlineLabel(min: number | null, tr: ReturnType<typeof useI18n>['t']): string {
  if (min === null) return tr('admin.defaults.deadline.none');
  if (min === 60) return tr('admin.defaults.deadline.h1');
  if (min === 180) return tr('admin.defaults.deadline.h3');
  return tr('admin.defaults.deadline.d1');
}

export default function AdminDefaults() {
  const t = useTheme();
  const { t: tr } = useI18n();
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
  const flip = (key: string, ch: NotificationChannel) => {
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
    <AdminPage testID="admin-defaults" title={tr('admin.home.defaults')} subtitle={tr('admin.home.defaultsSub', { events: terms.event.other })} action={a}>
      <Section title={tr('admin.defaults.newEvents', { events: terms.event.other })} testID="event-defaults">
        <Card>
          <SwitchRow testID="def-waitlist" label={tr('admin.defaults.waitlist')} value={ev.waitlist} onChange={(v) => setEv({ ...ev, waitlist: v })} />
          <SwitchRow testID="def-guests" label={tr('admin.defaults.guests')} value={ev.allow_guests} onChange={(v) => setEv({ ...ev, allow_guests: v })} />
        </Card>
        <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('admin.defaults.deadlineTitle')}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {DEADLINE_MIN.map((min) => (
            <Chip key={String(min)} testID={`def-deadline-${min ?? 'none'}`} label={deadlineLabel(min, tr)} selected={ev.rsvp_deadline_min === min} onPress={() => setEv({ ...ev, rsvp_deadline_min: min })} />
          ))}
        </View>
        <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('admin.defaults.reminder', { eventDat: terms.event.the.dat })}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {/* notify.reminder ist der Matrix-Satz; die Minuten stehen deshalb unter notify.reminders */}
          {REMINDER_OPTIONS.map((r) => (
            <Chip key={r.min} testID={`def-reminder-${r.min}`} label={tr(`notify.reminders.${r.min}`, undefined, r.label)} selected={ev.reminder_min === r.min} onPress={() => setEv({ ...ev, reminder_min: r.min })} />
          ))}
        </View>
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="def-event-save" label={tr('common.save')} disabled={a.busy} onPress={() => void a.save('event_defaults', ev, tr('admin.defaults.saved'))} />
        </View>
      </Section>

      <Section title={tr('nav.notifications')} testID="notify-defaults">
        <Hint>{tr('admin.defaults.hint')}</Hint>
        <Card>
          {rows.map((r) => (
            <View key={r.key} style={{ gap: 6, paddingVertical: 6 }}>
              <Text style={{ fontSize: FS.md, color: t.text }}>{fmtTerms(tr(`notify.${r.key}`, undefined, r.label), g, terms)}</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {CHANNELS.map((ch) =>
                  r.forced === ch ? (
                    <Chip key={ch} label={tr('notify.alwaysChip', { label: tr(`notify.channel.${ch}`) })} selected onPress={() => undefined} />
                  ) : (
                    <Chip key={ch} testID={`def-${r.key}-${ch}`} label={tr(`notify.channel.${ch}`)} selected={r[ch]} onPress={() => flip(r.key, ch)} />
                  ),
                )}
              </View>
            </View>
          ))}
        </Card>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button testID="def-notify-save" label={tr('common.save')} disabled={a.busy} onPress={() => void a.save('notify_defaults', { rules }, tr('admin.defaults.channelsSaved'))} />
          <Button kind="ghost" label={tr('admin.defaults.reset')} disabled={a.busy} onPress={() => void a.run('config.unset', { key: 'notify_defaults' }, tr('admin.defaults.resetDone'))} />
        </View>
      </Section>
    </AdminPage>
  );
}
