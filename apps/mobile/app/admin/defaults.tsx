/**
 * Verwaltung › Standardwerte (SPEC-plattform § 4.2): Vorbelegung neuer Termine und die Standardkanäle der
 * Benachrichtigungen für diesen Verein. Was eine Person selbst eingestellt hat, geht weiter vor. Je Thema eine Zeile;
 * Schalter und Auswahlen gelten sofort, Zahlen speichert die Leiste am unteren Rand.
 */
import { type Channels, DEFAULT_EVENT, dmHistoryForNew, isOfficeEmail, isHttpsUrl, officeEmail, officeUrl, readReceiptsOn, realNamesOn, hiddenUntilLogin, noMailUntilLogin, eventDefaultsOf, parsePersonGb, PERSON_GB, personGb, fmtTerms, matrixWithDefaults, type NotificationChannel, NOTIFICATION_MATRIX, REMINDER_OPTIONS, parseWithin, VIDEO_PARALLEL, VIDEO_SECONDS, videoParallel, videoSeconds } from '@clubforge/core';
import { useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig, useModule } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, TableHead, useAdminAction, useAdminWide } from '../../src/ui/admin';
import { Topic, UnsavedBar, useDraft, useInstant } from '../../src/ui/admin-forms';
import { FS } from '../../src/ui/fonts';
import { HolidaySetting } from '../../src/ui/holiday-setting';
import { Button, Group, Section, Switch, SwitchRow, Tag, Text, TextField } from '../../src/ui/kit';
import { ChoiceGrid } from '../../src/ui/profile-kit';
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
  const [open, setOpen] = useState<string | null>(null);
  const [ev, changeEv] = useInstant(eventDefaultsOf(cfg), (v) => a.save('event_defaults', v, tr('admin.defaults.saved')));
  const setEv = (patch: Partial<typeof ev>) => changeEv((cur) => ({ ...cur, ...patch }));
  const attachments = useModule('attachments');
  const videosOn = useModule('videos');
  const gb = useDraft(String(personGb(cfg)));
  const newGb = parsePersonGb(gb.value);
  const video = useDraft({ seconds: String(videoSeconds(cfg)), parallel: String(videoParallel(cfg)) });
  const seconds = parseWithin(video.value.seconds, VIDEO_SECONDS);
  const parallel = parseWithin(video.value.parallel, VIDEO_PARALLEL);
  const office = useDraft({ email: officeEmail(cfg), url: officeUrl(cfg) });
  const mail = office.value.email.trim();
  const portal = office.value.url.trim();
  const mailOk = !mail || isOfficeEmail(mail);
  const portalOk = !portal || isHttpsUrl(portal);
  const [rules, changeRules] = useInstant<Record<string, Channels>>(cfg.notify_defaults?.rules ?? {}, (v) => a.save('notify_defaults', { rules: v }, tr('admin.defaults.channelsSaved')));

  const rows = matrixWithDefaults(NOTIFICATION_MATRIX, { notify_defaults: { rules } });
  const base = new Map(NOTIFICATION_MATRIX.map((r) => [r.key, r]));
  const flip = (key: string, ch: NotificationChannel) =>
    changeRules((all) => {
      const was = all[key]?.[ch] ?? base.get(key)![ch];
      const next: Channels = { ...all[key], [ch]: !was };
      if (next[ch] === base.get(key)![ch]) delete next[ch]; // wieder wie der Produktstandard
      const { [key]: _old, ...rest } = all;
      return Object.keys(next).length ? { ...rest, [key]: next } : rest;
    });
  const save = async () => {
    if (office.dirty && mailOk && portalOk) {
      const done = mail || portal
        ? await a.save('member_office', { ...(mail && { email: mail }), ...(portal && { url: portal }) }, tr('admin.defaults.officeSaved'))
        : (await a.run('config.unset', { key: 'member_office' }, tr('admin.defaults.officeRemoved'))) !== null;
      if (!done) return;
      office.reset();
    }
    if (gb.dirty && newGb !== null) {
      if (!(await a.save('files', { person_gb: newGb }, tr('admin.defaults.personGbSaved', { count: newGb })))) return;
      gb.reset();
    }
    if (video.dirty && seconds !== null && parallel !== null && (await a.save('videos', { max_seconds: seconds, parallel }, tr('admin.defaults.videosSaved', { max: seconds })))) video.reset();
  };

  const wide = useAdminWide(820);
  const groups = [...new Set(rows.map((r) => r.group))];
  const chLabel = (ch: NotificationChannel) => tr(`notify.channel.${ch}`);

  const off = (keys: string[]) => keys.reduce((n, k) => n + Object.keys(rules[k] ?? {}).length, 0);
  const deviates = (n: number) => tr('admin.defaults.deviations', { count: n });
  const topic = (key: string) => ({ testID: `def-topic-${key}`, open: open === key, onToggle: () => setOpen(open === key ? null : key) });
  const yes = (v: boolean) => tr(v ? 'admin.defaults.on' : 'admin.defaults.off');
  const evOff = (['waitlist', 'allow_guests', 'rsvp_deadline_min', 'reminder_min'] as const).filter((k) => ev[k] !== DEFAULT_EVENT[k]).length;
  const evText = tr('admin.defaults.eventsShort', { waitlist: yes(ev.waitlist), guests: yes(ev.allow_guests), deadline: deadlineLabel(ev.rsvp_deadline_min, tr), reminder: tr(`notify.reminders.${ev.reminder_min}`) });
  const half = { flexGrow: 1, flexShrink: 1, flexBasis: 280, minWidth: 0, gap: 8 } as const;
  const numbers = open === 'files' || open === 'videos' || gb.dirty || video.dirty || office.dirty;

  return (
    <AdminPage testID="admin-defaults" title={tr('admin.home.defaults')} subtitle={tr('admin.defaults.subtitle', { events: terms.event.other })} action={a}>
      <Group testID="defaults">
        <Topic {...topic('events')} title={tr('admin.defaults.newEvents', { events: terms.event.other })} sub={evOff ? `${deviates(evOff)}. ${evText}` : evText}>
          <View style={{ gap: 14 }}>
            <Hint>{tr('admin.defaults.eventsHint', { group: terms.group.one, event: terms.event.one })}</Hint>
            <SwitchRow testID="def-waitlist" label={tr('admin.defaults.waitlist')} help={tr('admin.defaults.waitlistHelp')} value={ev.waitlist} onChange={(v) => setEv({ waitlist: v })} />
            <SwitchRow testID="def-guests" label={tr('admin.defaults.guests')} help={tr('admin.defaults.guestsHelp')} value={ev.allow_guests} onChange={(v) => setEv({ allow_guests: v })} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 20 }}>
              <View style={half}>
                <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.defaults.deadlineTitle')}</Text>
                <ChoiceGrid
                  label={tr('admin.defaults.deadlineTitle')}
                  value={String(ev.rsvp_deadline_min ?? 'none')}
                  onChange={(k) => setEv({ rsvp_deadline_min: DEADLINE_MIN.find((m) => String(m) === k) ?? null })}
                  options={DEADLINE_MIN.map((min) => ({ key: String(min ?? 'none'), label: deadlineLabel(min, tr), testID: `def-deadline-${min ?? 'none'}` }))}
                />
              </View>
              <View style={half}>
                <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.defaults.reminder', { eventDat: terms.event.the.dat })}</Text>
                {/* notify.reminder ist der Matrix-Satz; die Minuten stehen deshalb unter notify.reminders */}
                <ChoiceGrid
                  label={tr('admin.defaults.reminder', { eventDat: terms.event.the.dat })}
                  value={String(ev.reminder_min)}
                  onChange={(k) => setEv({ reminder_min: Number(k) })}
                  options={REMINDER_OPTIONS.map((r) => ({ key: String(r.min), label: tr(`notify.reminders.${r.min}`), testID: `def-reminder-${r.min}` }))}
                />
              </View>
            </View>
          </View>
        </Topic>

        <HolidaySetting a={a} {...topic('holidays')} />

        <Topic
          {...topic('chats')}
          title={tr('admin.defaults.chats')}
          sub={`${tr(readReceiptsOn(cfg) ? 'admin.defaults.receiptsShortOn' : 'admin.defaults.receiptsShortOff')}. ${tr(dmHistoryForNew(cfg) ? 'admin.defaults.dmHistoryShortOn' : 'admin.defaults.dmHistoryShortOff')}`}
        >
          <View>
            <SwitchRow
              testID="def-read-receipts"
              label={tr('admin.defaults.receipts')}
              help={tr('admin.defaults.receiptsHelp')}
              value={readReceiptsOn(cfg)}
              onChange={(on) => void a.save('read_receipts', { enabled: on }, on ? tr('admin.defaults.receiptsOn') : tr('admin.defaults.receiptsOff'))}
            />
            <SwitchRow
              testID="def-dm-history"
              label={tr('admin.defaults.dmHistory')}
              help={tr('admin.defaults.dmHistoryHelp')}
              value={dmHistoryForNew(cfg)}
              onChange={(on) => void a.save('chats', { dm_history_for_new: on }, on ? tr('admin.defaults.dmHistoryOn') : tr('admin.defaults.dmHistoryOff'))}
            />
          </View>
        </Topic>

        <Topic
          {...topic('members')}
          title={tr('admin.defaults.members')}
          sub={`${realNamesOn(cfg) ? `${tr('admin.defaults.realNamesShort')}, ` : ''}${tr(hiddenUntilLogin(cfg) ? 'admin.defaults.membersShortHidden' : 'admin.defaults.membersShortShown')}, ${tr(noMailUntilLogin(cfg) ? 'admin.defaults.membersShortNoMail' : 'admin.defaults.membersShortMail')}`}
        >
          <View>
            <SwitchRow
              testID="def-real-names"
              label={tr('admin.defaults.realNames')}
              help={tr('admin.defaults.realNamesHelp')}
              value={realNamesOn(cfg)}
              onChange={(on) => void a.save('real_names', { enabled: on }, tr(on ? 'admin.defaults.realNamesOn' : 'admin.defaults.realNamesOff'))}
            />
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
            <View style={{ maxWidth: 480, paddingTop: 12, gap: 14 }}>
              <TextField
                testID="def-office"
                errorTestID="def-office-error"
                label={tr('admin.defaults.office')}
                help={tr('admin.defaults.officeHelp')}
                value={office.value.email}
                onChangeText={(v) => office.set((cur) => ({ ...cur, email: v }))}
                maxLength={254}
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                error={mailOk ? null : tr('admin.defaults.officeInvalid')}
              />
              <TextField
                testID="def-office-url"
                errorTestID="def-office-url-error"
                label={tr('admin.defaults.officeUrl')}
                help={tr('admin.defaults.officeUrlHelp')}
                value={office.value.url}
                onChangeText={(v) => office.set((cur) => ({ ...cur, url: v }))}
                placeholder="https://"
                maxLength={500}
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
                error={portalOk ? null : tr('admin.content.https')}
              />
            </View>
          </View>
        </Topic>

        {attachments ? (
          <Topic {...topic('files')} title={tr('admin.defaults.files')} sub={tr('admin.defaults.filesShort', { count: personGb(cfg) })}>
            <View style={{ gap: 12 }}>
              <Hint>{tr('admin.defaults.personGbHelp')}</Hint>
              <View style={{ maxWidth: 280 }}>
                <TextField
                  testID="def-person-gb"
                  errorTestID="def-person-gb-error"
                  label={tr('admin.defaults.personGb')}
                  value={gb.value}
                  onChangeText={gb.set}
                  maxLength={4}
                  keyboardType="number-pad"
                  inputMode="numeric"
                  error={newGb === null ? tr('admin.defaults.personGbInvalid', { min: PERSON_GB.min, max: PERSON_GB.max }) : null}
                />
              </View>
            </View>
          </Topic>
        ) : null}

        {videosOn ? (
          <Topic {...topic('videos')} title={tr('admin.defaults.videos')} sub={tr('admin.defaults.videosShort', { max: videoSeconds(cfg), count: videoParallel(cfg) })}>
            <View style={{ gap: 12 }}>
              <Hint>{tr('admin.defaults.videosHelp')}</Hint>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <NumberField testID="def-video-seconds" label={tr('admin.defaults.videoSeconds')} value={video.value.seconds} onChange={(v) => video.set((cur) => ({ ...cur, seconds: v }))} ok={seconds !== null} range={{ min: VIDEO_SECONDS.min, max: VIDEO_SECONDS.max }} />
                <NumberField testID="def-video-parallel" label={tr('admin.defaults.videoParallel')} value={video.value.parallel} onChange={(v) => video.set((cur) => ({ ...cur, parallel: v }))} ok={parallel !== null} range={{ min: VIDEO_PARALLEL.min, max: VIDEO_PARALLEL.max }} />
              </View>
            </View>
          </Topic>
        ) : null}
      </Group>

      <Section title={tr('nav.notifications')} testID="notify-defaults">
        <View style={{ gap: 12 }}>
          <Hint>{tr('admin.defaults.hint')}</Hint>
          <Group>
            {groups.map((grp) => {
              const mine = rows.filter((r) => r.group === grp);
              const n = off(mine.map((r) => r.key));
              return (
                <Topic key={grp} {...topic(`notify-${grp}`)} title={fmtTerms(tr(`notify.group.${grp}`), g, terms)} sub={n ? deviates(n) : tr('admin.defaults.eventCount', { count: mine.length })}>
                  <View>
                    {wide ? <TableHead cols={[{ label: tr('admin.defaults.event') }, ...CHANNELS.map((ch) => ({ label: chLabel(ch), width: 72 }))]} /> : null}
                    {mine.map((r) => {
                      const label = fmtTerms(tr(`notify.${r.key}`), g, terms);
                      return (
                        <View key={r.key} style={{ flexDirection: 'row', flexWrap: wide ? 'nowrap' : 'wrap', alignItems: 'center', gap: 12, paddingVertical: 8, paddingHorizontal: wide ? 14 : 0, borderTopWidth: 1, borderTopColor: t.divider }}>
                          <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: wide ? 0 : '100%', fontSize: FS.md, color: t.text }}>{label}</Text>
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
                </Topic>
              );
            })}
          </Group>
          {off(Object.keys(rules)) ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="def-notify-reset" kind="ghost" label={tr('admin.defaults.reset')} disabled={a.busy} onPress={() => void a.run('config.unset', { key: 'notify_defaults' }, tr('admin.defaults.resetDone'))} />
            </View>
          ) : null}
        </View>
      </Section>
      {numbers ? (
        <UnsavedBar
          testID={open === 'members' ? 'def-office-save' : open === 'videos' ? 'def-video-save' : 'def-person-gb-save'}
          dirty={gb.dirty || video.dirty || office.dirty}
          invalid={!mailOk || !portalOk || (gb.dirty && newGb === null) || (video.dirty && (seconds === null || parallel === null))}
          busy={a.busy}
          onSave={() => void save()}
          onDiscard={() => (gb.reset(), video.reset(), office.reset())}
        />
      ) : null}
    </AdminPage>
  );
}

function NumberField({ testID, label, value, onChange, ok, range }: { testID: string; label: string; value: string; onChange: (v: string) => void; ok: boolean; range: { min: number; max: number } }) {
  const { t: tr } = useI18n();
  return (
    <View style={{ width: 280, maxWidth: '100%' }}>
      <TextField testID={testID} errorTestID={`${testID}-error`} label={label} value={value} onChangeText={onChange} maxLength={3} keyboardType="number-pad" inputMode="numeric" error={ok ? null : tr('admin.defaults.videoInvalid', range)} />
    </View>
  );
}
