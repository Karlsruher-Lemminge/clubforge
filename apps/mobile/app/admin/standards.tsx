/**
 * Verwaltung › Standardwerte (SPEC-plattform § 4.2): Vorbelegung neuer Termine und die Standardkanäle der
 * Benachrichtigungen für diesen Verein. Was eine Person selbst eingestellt hat, geht weiter vor.
 */
import { type Channels, dmHistoryForNew, readReceiptsOn, hiddenUntilLogin, noMailUntilLogin, eventDefaultsOf, parsePersonGb, PERSON_GB, personGb, fmtTerms, matrixWithDefaults, type NotificationChannel, NOTIFICATION_MATRIX, REMINDER_OPTIONS, parseWithin, VIDEO_PARALLEL, VIDEO_SECONDS, videoParallel, videoSeconds } from '@clubforge/core';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig, useModule } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, SaveBar, TableHead, useAdminAction, useAdminWide } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { HolidaySetting } from '../../src/ui/holiday-setting';
import { Button, Section, Segmented, Switch, SwitchRow, Tag, Text, TextField } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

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
  const attachments = useModule('attachments');
  const videosOn = useModule('videos');
  const [gb, setGb] = useState(String(personGb(cfg)));
  const newGb = parsePersonGb(gb);
  const [rules, setRules] = useState<Record<string, Channels>>({});
  useEffect(() => setEv(eventDefaultsOf({ event_defaults: cfg.event_defaults })), [cfg.event_defaults]);
  useEffect(() => setGb(String(personGb({ files: cfg.files }))), [cfg.files]);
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

  const wide = useAdminWide(820);
  const panel = { borderRadius: CARD_RADIUS, overflow: 'hidden', backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider } as const;
  const groups = [...new Set(rows.map((r) => r.group))];
  const changed = Object.values(rules).reduce((n, c) => n + Object.keys(c).length, 0);
  const chLabel = (ch: NotificationChannel) => tr(`notify.channel.${ch}`);

  return (
    <AdminPage testID="admin-defaults" title={tr('admin.home.defaults')} subtitle={tr('admin.defaults.subtitle', { events: terms.event.other })} action={a}>
      <Section title={tr('admin.defaults.newEvents', { events: terms.event.other })} testID="event-defaults">
        <View style={{ gap: 14 }}>
          <Hint>{tr('admin.defaults.eventsHint', { group: terms.group.one, event: terms.event.one })}</Hint>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            <View style={[panel, { flexGrow: 1, flexBasis: 260 }]}>
              <SwitchRow testID="def-waitlist" label={tr('admin.defaults.waitlist')} help={tr('admin.defaults.waitlistHelp')} value={ev.waitlist} onChange={(v) => setEv({ ...ev, waitlist: v })} />
            </View>
            <View style={[panel, { flexGrow: 1, flexBasis: 260 }]}>
              <SwitchRow testID="def-guests" label={tr('admin.defaults.guests')} help={tr('admin.defaults.guestsHelp')} value={ev.allow_guests} onChange={(v) => setEv({ ...ev, allow_guests: v })} />
            </View>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 20 }}>
            <View style={{ flexGrow: 1, flexBasis: 280, gap: 8 }}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.defaults.deadlineTitle')}</Text>
              <Segmented
                radio
                label={tr('admin.defaults.deadlineTitle')}
                value={String(ev.rsvp_deadline_min ?? 'none')}
                onChange={(k) => setEv({ ...ev, rsvp_deadline_min: DEADLINE_MIN.find((m) => String(m) === k) ?? null })}
                options={DEADLINE_MIN.map((min) => ({ key: String(min ?? 'none'), label: deadlineLabel(min, tr), testID: `def-deadline-${min ?? 'none'}` }))}
              />
            </View>
            <View style={{ flexGrow: 1, flexBasis: 280, gap: 8 }}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.defaults.reminder', { eventDat: terms.event.the.dat })}</Text>
              {/* notify.reminder ist der Matrix-Satz; die Minuten stehen deshalb unter notify.reminders */}
              <Segmented
                radio
                label={tr('admin.defaults.reminder', { eventDat: terms.event.the.dat })}
                value={String(ev.reminder_min)}
                onChange={(k) => setEv({ ...ev, reminder_min: Number(k) })}
                options={REMINDER_OPTIONS.map((r) => ({ key: String(r.min), label: tr(`notify.reminders.${r.min}`), testID: `def-reminder-${r.min}` }))}
              />
            </View>
          </View>
          <SaveBar>
            <Button testID="def-event-save" label={tr('common.save')} disabled={a.busy} onPress={() => void a.save('event_defaults', ev, tr('admin.defaults.saved'))} />
          </SaveBar>
        </View>
      </Section>

      <HolidaySetting a={a} />
      <Section title={tr('nav.notifications')} testID="notify-defaults">
        <View style={{ gap: 12 }}>
          <Hint>{tr('admin.defaults.hint')}</Hint>
          <View style={panel}>
            {wide ? (
              <TableHead
                cols={[
                  { label: tr('admin.defaults.event') },
                  ...CHANNELS.map((ch) => ({ label: chLabel(ch), width: 72 })),
                ]}
              />
            ) : null}
            {groups.map((grp) => (
              <View key={grp}>
                <View style={{ paddingVertical: 8, paddingHorizontal: 14, backgroundColor: t.surface2, borderTopWidth: 1, borderTopColor: t.divider }}>
                  <Text accessibilityRole="header" style={{ fontSize: FS.sm, fontWeight: '700', color: t.muted }}>{fmtTerms(tr(`notify.group.${grp}`), g, terms)}</Text>
                </View>
                {rows
                  .filter((r) => r.group === grp)
                  .map((r) => {
                    const label = fmtTerms(tr(`notify.${r.key}`), g, terms);
                    return (
                      <View key={r.key} style={{ flexDirection: 'row', flexWrap: wide ? 'nowrap' : 'wrap', alignItems: 'center', gap: 12, paddingVertical: 8, paddingHorizontal: 14, borderTopWidth: 1, borderTopColor: t.divider }}>
                        <Text style={{ flexGrow: 1, flexBasis: wide ? 0 : '100%', fontSize: FS.md, color: t.text }}>{label}</Text>
                        {CHANNELS.map((ch) =>
                          r.forced === ch ? (
                            <View key={ch} style={{ width: wide ? 72 : undefined, alignItems: wide ? 'center' : 'flex-start' }}>
                              <Tag tone="dashed" label={wide ? tr('admin.defaults.always') : tr('notify.alwaysChip', { label: chLabel(ch) })} />
                            </View>
                          ) : (
                            <View key={ch} style={{ width: wide ? 72 : undefined, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
                              {wide ? null : <Text style={{ fontSize: FS.sm, color: t.muted }}>{chLabel(ch)}</Text>}
                              <Switch testID={`def-${r.key}-${ch}`} label={`${label}, ${chLabel(ch)}`} value={!!r[ch]} onChange={() => flip(r.key, ch)} />
                            </View>
                          ),
                        )}
                      </View>
                    );
                  })}
              </View>
            ))}
          </View>
          <SaveBar note={changed ? tr('admin.defaults.changed', { count: changed }) : tr('admin.defaults.unchanged')}>
            <Button testID="def-notify-save" label={tr('common.save')} disabled={a.busy} onPress={() => void a.save('notify_defaults', { rules }, tr('admin.defaults.channelsSaved'))} />
            <Button kind="secondary" label={tr('admin.defaults.reset')} disabled={a.busy} onPress={() => void a.run('config.unset', { key: 'notify_defaults' }, tr('admin.defaults.resetDone'))} />
          </SaveBar>
        </View>
      </Section>

      <Section title={tr('admin.defaults.chats')} testID="chat-defaults">
        <SwitchRow
          testID="def-dm-history"
          label={tr('admin.defaults.dmHistory')}
          help={tr('admin.defaults.dmHistoryHelp')}
          value={dmHistoryForNew(cfg)}
          onChange={(on) => void a.save('chats', { dm_history_for_new: on }, on ? tr('admin.defaults.dmHistoryOn') : tr('admin.defaults.dmHistoryOff'))}
        />
        <SwitchRow
          testID="def-read-receipts"
          label={tr('admin.defaults.receipts')}
          help={tr('admin.defaults.receiptsHelp')}
          value={readReceiptsOn(cfg)}
          onChange={(on) => void a.save('read_receipts', { enabled: on }, on ? tr('admin.defaults.receiptsOn') : tr('admin.defaults.receiptsOff'))}
        />
      </Section>

      <Section title={tr('admin.defaults.members')} testID="member-defaults">
        <SwitchRow
          testID="def-members-hidden"
          label={tr('admin.defaults.membersHidden')}
          help={tr('admin.defaults.membersHiddenHelp')}
          value={hiddenUntilLogin(cfg)}
          onChange={(on) =>
            void a.save('members', { hidden_until_login: on, no_mail_until_login: noMailUntilLogin(cfg) }, on ? tr('admin.defaults.membersHiddenOn') : tr('admin.defaults.membersHiddenOff'))
          }
        />
        <SwitchRow
          testID="def-members-no-mail"
          label={tr('admin.defaults.membersNoMail')}
          help={tr('admin.defaults.membersNoMailHelp')}
          value={noMailUntilLogin(cfg)}
          onChange={(on) =>
            void a.save('members', { hidden_until_login: hiddenUntilLogin(cfg), no_mail_until_login: on }, on ? tr('admin.defaults.membersNoMailOn') : tr('admin.defaults.membersNoMailOff'))
          }
        />
      </Section>

      {attachments ? (
        <Section title={tr('admin.defaults.files')} testID="file-defaults">
          <View style={{ gap: 12 }}>
            <Hint>{tr('admin.defaults.personGbHelp')}</Hint>
            <View style={{ maxWidth: 280 }}>
              <TextField
                testID="def-person-gb"
                errorTestID="def-person-gb-error"
                label={tr('admin.defaults.personGb')}
                value={gb}
                onChangeText={setGb}
                maxLength={4}
                keyboardType="number-pad"
                inputMode="numeric"
                error={newGb === null ? tr('admin.defaults.personGbInvalid', { min: PERSON_GB.min, max: PERSON_GB.max }) : null}
              />
            </View>
            <SaveBar>
              <Button
                testID="def-person-gb-save"
                label={tr('common.save')}
                disabled={a.busy || newGb === null || newGb === personGb(cfg)}
                onPress={() => newGb !== null && void a.save('files', { person_gb: newGb }, tr('admin.defaults.personGbSaved', { count: newGb }))}
              />
            </SaveBar>
          </View>
        </Section>
      ) : null}
      {videosOn ? <VideoDefaults a={a} /> : null}
    </AdminPage>
  );
}

/** Videos im Chat: Höchstdauer und gleichzeitige Umwandlungen; nur bei eingeschaltetem Modul. */
function VideoDefaults({ a }: { a: ReturnType<typeof useAdminAction> }) {
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const [seconds, setSeconds] = useState(String(videoSeconds(cfg)));
  const [parallel, setParallel] = useState(String(videoParallel(cfg)));
  useEffect(() => {
    setSeconds(String(videoSeconds({ videos: cfg.videos })));
    setParallel(String(videoParallel({ videos: cfg.videos })));
  }, [cfg.videos]);
  const max = parseWithin(seconds, VIDEO_SECONDS);
  const n = parseWithin(parallel, VIDEO_PARALLEL);
  const same = max === videoSeconds(cfg) && n === videoParallel(cfg);
  const field = (testID: string, label: string, value: string, set: (v: string) => void, ok: boolean, range: { min: number; max: number }) => (
    <View style={{ width: 280, maxWidth: '100%' }}>
      <TextField
        testID={testID}
        errorTestID={`${testID}-error`}
        label={label}
        value={value}
        onChangeText={set}
        maxLength={3}
        keyboardType="number-pad"
        inputMode="numeric"
        error={ok ? null : tr('admin.defaults.videoInvalid', range)}
      />
    </View>
  );
  return (
    <Section title={tr('admin.defaults.videos')} testID="video-defaults">
      <View style={{ gap: 12 }}>
        <Hint>{tr('admin.defaults.videosHelp')}</Hint>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          {field('def-video-seconds', tr('admin.defaults.videoSeconds'), seconds, setSeconds, max !== null, { min: VIDEO_SECONDS.min, max: VIDEO_SECONDS.max })}
          {field('def-video-parallel', tr('admin.defaults.videoParallel'), parallel, setParallel, n !== null, { min: VIDEO_PARALLEL.min, max: VIDEO_PARALLEL.max })}
        </View>
        <SaveBar>
          <Button
            testID="def-video-save"
            label={tr('common.save')}
            disabled={a.busy || max === null || n === null || same}
            onPress={() => max !== null && n !== null && void a.save('videos', { max_seconds: max, parallel: n }, tr('admin.defaults.videosSaved', { max }))}
          />
        </SaveBar>
      </View>
    </Section>
  );
}
