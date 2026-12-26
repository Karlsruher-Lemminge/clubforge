/**
 * Umfrage anlegen (F-POLL-01/02, F-CHAT-03 AK9): Abstimmung oder Terminfindung, aus dem Eingabefeld einer Unterhaltung.
 * Offline möglich: Die Umfrage erscheint sofort als Nachricht, verbindlich prüft der Server die Rechte.
 */
import {
  berlinIso,
  createPoll,
  dateLocale,
  fmtDay,
  fmtTerms,
  fmtTime,
  isDateValue,
  todayValue,
  type PollInput,
  type PollKind,
  POLL_MAX_OPTIONS,
  POLL_QUESTION_MAX,
  type PollResultsVisibility,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useConversation } from '../../src/data';
import { useCalm } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { ChoiceLine } from '../../src/ui/select-line';
import { useMe } from '../../src/session';
import { conversationTitle } from '../../src/ui/chat';
import { DateField, TimeField } from '../../src/ui/date-field';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Plus, X } from '../../src/ui/icons';
import { Button, IconButton, NavyHeader, Screen, SwitchRow, Text, TextField, TextInput } from '../../src/ui/kit';
import { CARD_RADIUS, focusRing, INPUT_RADIUS, markInk, type Theme, useChoiceLook, useTheme } from '../../src/ui/theme';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const VISIBILITIES: PollResultsVisibility[] = ['immediate', 'after_vote', 'after_close'];

interface DateOption {
  date: string;
  time: string;
  end: string;
}

/** Frist wie im Entwurf: keine, zwei Vorschläge oder eine eigene mit Datum und Uhrzeit. */
type DeadlineMode = 'none' | 'today' | 'two' | 'custom';
const TODAY_AT = '22:00';
const TWO_DAYS_AT = '20:00';

function tomorrow(days = 1) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date(Date.now() + days * 86_400_000));
}

/** Datum, Datum mit Zeit oder Zeitspanne (F-POLL-02 AK1); null = ungültig. */
function toOption(o: DateOption) {
  if (!isDateValue(o.date) || (o.time && !TIME.test(o.time)) || (o.end && (!o.time || !TIME.test(o.end) || o.end <= o.time))) return null;
  return { label: '', starts_at: berlinIso(o.date, o.time || '00:00'), ends_at: o.end ? berlinIso(o.date, o.end) : null, all_day: !o.time };
}

export default function PollNew() {
  const t = useTheme();
  const choice = useChoiceLook();
  // „Minimalistisch“: Sichtbarkeit und Frist als Wörter mit Unterstrich
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const dl = dateLocale(locale);
  const { conv, occ, ride } = useLocalSearchParams<{ conv: string; occ?: string; ride?: string }>();
  const { conversation } = useConversation(conv ?? '');
  const [kind, setKind] = useState<PollKind>('choice');
  const [question, setQuestion] = useState('');
  const [choices, setChoices] = useState(['', '']);
  const [dates, setDates] = useState<DateOption[]>([
    { date: tomorrow(1), time: '', end: '' },
    { date: tomorrow(2), time: '', end: '' },
  ]);
  const [multi, setMulti] = useState(false);
  const [allowAdd, setAllowAdd] = useState(false);
  const [anonymous, setAnonymous] = useState(false);
  const [secretOn, setSecret] = useState(false);
  const [visibility, setVisibility] = useState<PollResultsVisibility>('immediate');
  const [deadlineMode, setDeadlineMode] = useState<DeadlineMode>('none');
  const [deadlineDate, setDeadlineDate] = useState('');
  const [deadlineTime, setDeadlineTime] = useState('18:00');
  const [remind, setRemind] = useState(false);

  const scheduling = kind === 'scheduling';
  const secret = secretOn && !scheduling;
  const today = todayValue();
  const labels = choices.map((c) => c.trim()).filter(Boolean);
  const parsed = dates.map(toOption);
  const nowIso = new Date().toISOString();
  const todayIso = berlinIso(today, TODAY_AT);
  // „Heute, 22:00“ nur, solange bis dahin noch Zeit zum Abstimmen bleibt
  const todayOffered = todayIso > new Date(Date.now() + 3_600_000).toISOString();
  const twoIso = berlinIso(tomorrow(2), TWO_DAYS_AT);
  const deadlineOptions: [DeadlineMode, string][] = [
    ['none', tr('polls.noDeadline')],
    ...(todayOffered ? ([['today', tr('polls.deadlineToday', { time: fmtTime(todayIso, dl) })]] as [DeadlineMode, string][]) : []),
    ['two', `${fmtDay(twoIso, dl)}, ${fmtTime(twoIso, dl)}`],
    ['custom', tr('polls.deadlineCustom')],
  ];
  const deadline =
    deadlineMode === 'today'
      ? todayIso
      : deadlineMode === 'two'
        ? twoIso
        : deadlineMode === 'custom' && deadlineDate && isDateValue(deadlineDate) && TIME.test(deadlineTime)
          ? berlinIso(deadlineDate, deadlineTime)
          : null;
  const problems = [
    !question.trim() ? tr('polls.problem.question') : null,
    !scheduling && labels.length < 2 ? tr('polls.problem.minOptions') : null,
    !scheduling && new Set(labels.map((l) => l.toLowerCase())).size !== labels.length ? tr('polls.problem.duplicate') : null,
    scheduling && (parsed.some((p) => p === null) || parsed.length < 2) ? tr('polls.problem.dates') : null,
    deadlineMode === 'custom' && deadlineDate && !deadline ? tr('polls.problem.deadline') : null,
    deadline && deadline <= nowIso ? tr('polls.problem.past') : null,
  ].filter(Boolean);
  const count = scheduling ? dates.length : choices.length;
  const back = () => (router.canGoBack() ? router.back() : router.replace(`/chats/${conv}` as never));

  const submit = () => {
    if (problems.length) return;
    const input: PollInput = {
      kind,
      question: question.trim(),
      options: scheduling ? (parsed as NonNullable<(typeof parsed)[number]>[]) : labels.map((label) => ({ label, starts_at: null, ends_at: null, all_day: false })),
      multi: !scheduling && !secret && multi,
      allow_add_options: !secret && allowAdd,
      anonymous: secret || (!scheduling && anonymous),
      results_visibility: secret ? 'after_close' : visibility,
      deadline,
      remind_before_deadline: !!deadline && remind,
      ...(secret ? { secret } : {}),
    };
    void createPoll(db, me, conv, input, { occurrenceId: occ, rideId: ride }).then(back);
  };

  const pickDeadline = (m: DeadlineMode) => {
    setDeadlineMode(m);
    if (m === 'custom' && !deadlineDate) setDeadlineDate(tomorrow(1));
  };
  const where = conversation ? conversationTitle(conversation, tr, terms, locale) : null;
  const addLabel = count >= POLL_MAX_OPTIONS ? tr('polls.maxOptions', { count: POLL_MAX_OPTIONS }) : scheduling ? tr('polls.addDate') : tr('polls.addOption');

  return (
    <View testID="poll-new" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader title={tr('polls.title')} subtitle={where ? tr('polls.in', { name: where }) : undefined} onBack={back} />
      <Screen>
        <View style={{ gap: 16, width: '100%', maxWidth: 720, alignSelf: 'center' }}>
          <View accessibilityRole="tablist" style={styles.grid}>
            {(
              [
                ['choice', tr('polls.choice'), tr('polls.choiceHelp')],
                ['scheduling', tr('polls.scheduling'), tr('polls.schedulingHelp')],
              ] as const
            ).map(([k, label, help]) => (
              <Choice key={k} t={t} testID={`poll-kind-${k}`} role="tab" on={kind === k} onPress={() => setKind(k)} style={styles.kind}>
                <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: choice(kind === k).ink }}>{label}</Text>
                <Text style={{ fontSize: FS.sm - 1, fontWeight: '500', color: choice(kind === k, t.muted).ink }}>{help}</Text>
              </Choice>
            ))}
          </View>

          <TextField
            testID="poll-new-question"
            label={tr('polls.question')}
            value={question}
            onChangeText={setQuestion}
            maxLength={POLL_QUESTION_MAX}
            placeholder={scheduling ? tr('polls.questionScheduling') : tr('polls.questionChoice')}
            help={`${question.length}/${POLL_QUESTION_MAX}`}
            style={{ minHeight: 52, fontSize: FS.lg, fontWeight: '700' }}
          />

          <View style={{ gap: 8 }}>
            <Head t={t}>{scheduling ? tr('polls.suggestions') : tr('polls.options')}</Head>
            {scheduling
              ? dates.map((d, i) => (
                  <View key={i} style={[styles.dateCard, { backgroundColor: t.surface }]}>
                    <DateBlock t={t} date={d.date} dl={dl} />
                    <View style={{ flex: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-start' }}>
                      <View style={{ flex: 2, minWidth: 170 }}>
                        <DateField testID={`poll-new-date-${i}`} label={tr('polls.dateLabel', { n: i + 1 })} min={today} value={d.date} onChange={(x) => setDates(dates.map((o, j) => (j === i ? { ...o, date: x } : o)))} />
                      </View>
                      <View style={{ flex: 1, minWidth: 120 }}>
                        <TimeField testID={`poll-new-time-${i}`} label={tr('polls.start')} emptyText={tr('polls.allDay')} help={tr('polls.optional')} clearLabel={tr('polls.allDay')} value={d.time} onChange={(x) => setDates(dates.map((o, j) => (j === i ? { ...o, time: x, end: x ? o.end : '' } : o)))} />
                      </View>
                      {d.time ? (
                        <View style={{ flex: 1, minWidth: 120 }}>
                          <TimeField testID={`poll-new-end-${i}`} label={tr('polls.end')} emptyText={tr('polls.noEnd')} help={tr('polls.optional')} clearLabel={tr('polls.noEnd')} value={d.end} onChange={(x) => setDates(dates.map((o, j) => (j === i ? { ...o, end: x } : o)))} error={d.end && d.end <= d.time ? tr('polls.afterStart') : null} />
                        </View>
                      ) : null}
                    </View>
                    {dates.length > 2 ? <IconButton icon={X} label={tr('polls.removeDate', { n: i + 1 })} onPress={() => setDates(dates.filter((_, j) => j !== i))} /> : null}
                  </View>
                ))
              : choices.map((c, i) => (
                  <OptionInput
                    key={i}
                    t={t}
                    n={i + 1}
                    testID={`poll-new-option-${i}`}
                    label={tr('polls.optionLabel', { n: i + 1 })}
                    value={c}
                    onChange={(x) => setChoices(choices.map((o, j) => (j === i ? x : o)))}
                    remove={choices.length > 2 ? { label: tr('polls.removeOption', { n: i + 1 }), onPress: () => setChoices(choices.filter((_, j) => j !== i)) } : undefined}
                  />
                ))}
            <AddButton
              t={t}
              testID="poll-new-add"
              label={addLabel}
              disabled={count >= POLL_MAX_OPTIONS}
              onPress={() => (scheduling ? setDates([...dates, { date: tomorrow(dates.length + 1), time: '', end: '' }]) : setChoices([...choices, '']))}
            />
            {scheduling ? <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{fmtTerms(tr('polls.schedulingNote'), g, terms)}</Text> : null}
          </View>

          <View accessibilityLabel={tr('polls.settings')} style={{ gap: 8 }}>
            <Head t={t}>{tr('polls.settings')}</Head>
            {!scheduling ? (
              <Setting t={t}>
                <SwitchRow testID="poll-new-secret" label={tr('polls.secret')} help={tr('polls.secretHelp')} value={secret} onChange={setSecret} />
              </Setting>
            ) : null}
            {!scheduling && !secret ? (
              <Setting t={t}>
                <SwitchRow testID="poll-new-multi" label={tr('polls.multi')} help={tr('polls.multiHelp')} value={multi} onChange={setMulti} />
              </Setting>
            ) : null}
            {!secret ? (
            <Setting t={t}>
              <SwitchRow
                testID="poll-new-allow-add"
                label={scheduling ? tr('polls.allowAddDates') : tr('polls.allowAdd')}
                help={scheduling ? tr('polls.allowAddDatesHelp') : tr('polls.allowAddHelp')}
                value={allowAdd}
                onChange={setAllowAdd}
              />
            </Setting>
            ) : null}
            {!scheduling && !secret ? (
              <Setting t={t}>
                <SwitchRow testID="poll-new-anonymous" label={tr('polls.anonymous')} help={tr('polls.anonymousHelp')} value={anonymous} onChange={setAnonymous} />
              </Setting>
            ) : null}

            {!secret ? <Head t={t}>{tr('polls.resultsVisible')}</Head> : null}
            {secret ? null : calm ? (
              <ChoiceLine value={visibility} onChange={setVisibility} options={VISIBILITIES.map((k) => ({ key: k, label: tr(`polls.visibility.${k}`), testID: `poll-new-vis-${k}` }))} />
            ) : (
              <View accessibilityRole="radiogroup" style={styles.grid}>
                {VISIBILITIES.map((k) => (
                  <Choice key={k} t={t} testID={`poll-new-vis-${k}`} on={visibility === k} onPress={() => setVisibility(k)} style={styles.third}>
                    <ChoiceLabel t={t} on={visibility === k}>
                      {tr(`polls.visibility.${k}`)}
                    </ChoiceLabel>
                  </Choice>
                ))}
              </View>
            )}

            <Head t={t}>{tr('polls.deadlineHead')}</Head>
            {calm ? (
              <ChoiceLine value={deadlineMode} onChange={pickDeadline} options={deadlineOptions.map(([k, label]) => ({ key: k, label, testID: `poll-new-deadline-${k}` }))} />
            ) : (
            <View accessibilityRole="radiogroup" style={styles.grid}>
              {deadlineOptions.map(([k, label]) => (
                <Choice key={k} t={t} testID={`poll-new-deadline-${k}`} on={deadlineMode === k} onPress={() => pickDeadline(k)} style={styles.half}>
                  <ChoiceLabel t={t} on={deadlineMode === k}>
                    {label}
                  </ChoiceLabel>
                </Choice>
              ))}
            </View>
            )}
            {deadlineMode === 'custom' ? (
              <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <View style={{ flex: 2, minWidth: 170 }}>
                  <DateField testID="poll-new-deadline" label={tr('polls.deadline')} min={today} clearLabel={tr('polls.noDeadline')} value={deadlineDate} onChange={setDeadlineDate} />
                </View>
                {deadlineDate ? (
                  <View style={{ flex: 1, minWidth: 120 }}>
                    <TimeField testID="poll-new-deadline-time" label={tr('polls.time')} value={deadlineTime} onChange={setDeadlineTime} />
                  </View>
                ) : null}
              </View>
            ) : null}
            {deadline ? (
              <Setting t={t}>
                <SwitchRow testID="poll-new-remind" label={tr('polls.remind')} help={tr('polls.remindHelp')} value={remind} onChange={setRemind} />
              </Setting>
            ) : null}
          </View>
        </View>
      </Screen>
      <View style={[styles.footer, { borderTopColor: t.divider, backgroundColor: t.bg }]}>
        <View style={styles.band}>
          {problems.length ? (
            <Text testID="poll-new-problems" accessibilityLiveRegion="polite" style={{ color: t.muted, fontSize: FS.md - 1 }}>
              {problems.join(' · ')}
            </Text>
          ) : null}
          <Button testID="poll-new-submit" label={tr('polls.submit')} disabled={problems.length > 0} onPress={submit} style={{ minHeight: 52, alignSelf: 'stretch' }} />
        </View>
      </View>
    </View>
  );
}

function Head({ t, children }: { t: Theme; children: ReactNode }) {
  return (
    <Text accessibilityRole="header" style={{ marginTop: 4, fontSize: FS.md - 1, fontWeight: '500', color: t.muted }}>
      {children}
    </Text>
  );
}

/** Wahlknopf des Entwurfs: gewählt gefüllt in der Primärfarbe (in „Minimalistisch“ hell mit dunklem Rahmen), sonst mit Rahmen. */
function Choice({ t, on, onPress, testID, role = 'radio', style, children }: { t: Theme; on: boolean; onPress: () => void; testID: string; role?: 'radio' | 'tab'; style?: object; children: ReactNode }) {
  const look = useChoiceLook()(on);
  return (
    <Pressable
      testID={testID}
      accessibilityRole={role}
      accessibilityState={role === 'tab' ? { selected: on } : { checked: on }}
      onPress={onPress}
      style={({ pressed, ...st }) => [
        styles.choice,
        look.box,
        style,
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.8 },
      ]}
    >
      {children}
    </Pressable>
  );
}

function ChoiceLabel({ on, children }: { t: Theme; on: boolean; children: ReactNode }) {
  const look = useChoiceLook()(on);
  return <Text style={{ fontSize: FS.sm, lineHeight: 17, fontWeight: look.weight === '400' ? '700' : look.weight, textAlign: 'center', color: look.ink }}>{children}</Text>;
}

function Setting({ t, children }: { t: Theme; children: ReactNode }) {
  return <View style={{ backgroundColor: t.surface, borderRadius: CARD_RADIUS, borderWidth: t.dark ? 0 : 1, borderColor: t.divider }}>{children}</View>;
}

function OptionInput({
  t,
  n,
  testID,
  label,
  value,
  onChange,
  remove,
}: {
  t: Theme;
  n: number;
  testID: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  remove?: { label: string; onPress: () => void };
}) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Text accessibilityElementsHidden importantForAccessibility="no" style={{ width: 28, textAlign: 'center', fontFamily: FAMILY.display, fontSize: 20, color: t.muted }}>
        {n}
      </Text>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        placeholder={label}
        placeholderTextColor={t.faint}
        value={value}
        maxLength={100}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[
          styles.input,
          { color: t.text, backgroundColor: t.surface, borderColor: focused ? markInk(t) : t.border },
          focused && focusRing(t),
          Platform.OS === 'web' && ({ outlineStyle: focused ? 'solid' : 'none' } as object),
        ]}
      />
      {remove ? <IconButton icon={X} label={remove.label} onPress={remove.onPress} size={18} /> : <View style={{ width: 44 }} />}
    </View>
  );
}

function AddButton({ t, testID, label, disabled, onPress }: { t: Theme; testID: string; label: string; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, ...st }) => [
        styles.add,
        disabled ? { borderColor: t.divider, borderStyle: 'solid' } : { borderColor: t.border, borderStyle: 'dashed' },
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.8 },
      ]}
    >
      {!disabled ? <Plus size={16} color={t.text} strokeWidth={2.4} /> : null}
      <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: disabled ? t.faint : t.text }}>{label}</Text>
    </Pressable>
  );
}

/** Wochentag und Tag groß wie im Entwurf; ohne gültiges Datum ein Strich. */
function DateBlock({ t, date, dl }: { t: Theme; date: string; dl: string }) {
  const ok = isDateValue(date);
  const wd = ok ? new Intl.DateTimeFormat(dl, { weekday: 'short', timeZone: 'Europe/Berlin' }).format(new Date(berlinIso(date, '12:00'))) : '';
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 48, alignItems: 'center', paddingTop: 18 }}>
      <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{wd}</Text>
      <Text style={{ fontFamily: FAMILY.display, fontSize: 28, lineHeight: 30, color: t.text, fontVariant: ['tabular-nums'] }}>{ok ? String(Number(date.slice(8, 10))) : '–'}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  band: { width: '100%', maxWidth: 720, alignSelf: 'center', gap: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  choice: { minHeight: 44, borderRadius: INPUT_RADIUS, borderWidth: 1, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center' },
  kind: { flexBasis: '45%', flexGrow: 1, minHeight: 56, alignItems: 'flex-start', paddingHorizontal: 12, paddingVertical: 6 },
  third: { flexBasis: '30%', flexGrow: 1 },
  half: { flexBasis: '45%', flexGrow: 1 },
  dateCard: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 12, borderRadius: CARD_RADIUS },
  input: { flex: 1, minHeight: 48, borderRadius: INPUT_RADIUS, borderWidth: 1, paddingHorizontal: 12, fontSize: FS.md + 1 },
  add: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, borderRadius: INPUT_RADIUS, borderWidth: 1 },
  footer: { borderTopWidth: 1, paddingTop: 12, paddingBottom: 16, paddingHorizontal: 16 },
});
