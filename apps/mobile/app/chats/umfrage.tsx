/**
 * Umfrage anlegen (F-POLL-01/02, F-CHAT-03 AK9): Abstimmung oder Terminfindung, aus dem Eingabefeld einer Unterhaltung.
 * Offline möglich: Die Umfrage erscheint sofort als Nachricht, verbindlich prüft der Server die Rechte.
 */
import { berlinIso, createPoll, isDateValue, todayValue, type PollInput, type PollKind, POLL_MAX_OPTIONS, POLL_QUESTION_MAX, type PollResultsVisibility } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { DateField, TimeField } from '../../src/ui/date-field';
import { X } from '../../src/ui/icons';
import { Button, Card, DetailScreen, IconButton, Muted, Row, Section, Segmented, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

interface DateOption {
  date: string;
  time: string;
  end: string;
}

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
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { conv, occ, ride } = useLocalSearchParams<{ conv: string; occ?: string; ride?: string }>();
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
  const [visibility, setVisibility] = useState<PollResultsVisibility>('immediate');
  const [deadlineDate, setDeadlineDate] = useState('');
  const [deadlineTime, setDeadlineTime] = useState('18:00');
  const [remind, setRemind] = useState(false);

  const scheduling = kind === 'scheduling';
  const today = todayValue();
  const labels = choices.map((c) => c.trim()).filter(Boolean);
  const parsed = dates.map(toOption);
  const deadline = deadlineDate && isDateValue(deadlineDate) && TIME.test(deadlineTime) ? berlinIso(deadlineDate, deadlineTime) : null;
  const problems = [
    !question.trim() ? tr('polls.problem.question') : null,
    !scheduling && labels.length < 2 ? tr('polls.problem.minOptions') : null,
    !scheduling && new Set(labels.map((l) => l.toLowerCase())).size !== labels.length ? tr('polls.problem.duplicate') : null,
    scheduling && (parsed.some((p) => p === null) || parsed.length < 2) ? tr('polls.problem.dates') : null,
    deadlineDate && !deadline ? tr('polls.problem.deadline') : null,
    deadline && deadline <= new Date().toISOString() ? tr('polls.problem.past') : null,
  ].filter(Boolean);
  const count = scheduling ? dates.length : choices.length;

  const submit = () => {
    if (problems.length) return;
    const input: PollInput = {
      kind,
      question: question.trim(),
      options: scheduling ? (parsed as NonNullable<(typeof parsed)[number]>[]) : labels.map((label) => ({ label, starts_at: null, ends_at: null, all_day: false })),
      multi: !scheduling && multi,
      allow_add_options: allowAdd,
      anonymous: !scheduling && anonymous,
      results_visibility: visibility,
      deadline,
      remind_before_deadline: !!deadline && remind,
    };
    void createPoll(db, me, conv, input, { occurrenceId: occ, rideId: ride }).then(() => (router.canGoBack() ? router.back() : router.replace(`/chats/${conv}` as never)));
  };

  return (
    <DetailScreen testID="poll-new" title={tr('polls.title')} back={`/chats/${conv}`}>
      <View style={{ gap: 20, maxWidth: 720 }}>
        <Segmented
          value={kind}
          onChange={setKind}
          options={[
            { key: 'choice', label: tr('polls.choice'), testID: 'poll-kind-choice' },
            { key: 'scheduling', label: tr('polls.scheduling'), testID: 'poll-kind-scheduling' },
          ]}
        />
        <TextField testID="poll-new-question" label={tr('polls.question')} value={question} onChangeText={setQuestion} maxLength={POLL_QUESTION_MAX} help={`${question.length}/${POLL_QUESTION_MAX}`} />
        <Section title={scheduling ? tr('polls.suggestions') : tr('polls.options')}>
          {scheduling
            ? dates.map((d, i) => (
                <Row key={i} style={{ gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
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
                  {dates.length > 2 ? <IconButton icon={X} label={tr('polls.removeDate', { n: i + 1 })} onPress={() => setDates(dates.filter((_, j) => j !== i))} /> : null}
                </Row>
              ))
            : choices.map((c, i) => (
                <Row key={i} style={{ gap: 8, alignItems: 'flex-end' }}>
                  <View style={{ flex: 1 }}>
                    <TextField testID={`poll-new-option-${i}`} label={tr('polls.optionLabel', { n: i + 1 })} value={c} maxLength={100} onChangeText={(x) => setChoices(choices.map((o, j) => (j === i ? x : o)))} />
                  </View>
                  {choices.length > 2 ? <IconButton icon={X} label={tr('polls.removeOption', { n: i + 1 })} onPress={() => setChoices(choices.filter((_, j) => j !== i))} /> : null}
                </Row>
              ))}
          {count < POLL_MAX_OPTIONS ? (
            <Button
              testID="poll-new-add"
              kind="secondary"
              label={scheduling ? tr('polls.addDate') : tr('polls.addOption')}
              onPress={() => (scheduling ? setDates([...dates, { date: tomorrow(dates.length + 1), time: '', end: '' }]) : setChoices([...choices, '']))}
            />
          ) : (
            <Muted>{tr('polls.maxOptions', { count: POLL_MAX_OPTIONS })}</Muted>
          )}
        </Section>
        <Section title={tr('polls.settings')}>
          <Card>
            {!scheduling ? <SwitchRow testID="poll-new-multi" label={tr('polls.multi')} value={multi} onChange={setMulti} /> : null}
            <SwitchRow testID="poll-new-allow-add" label={tr('polls.allowAdd')} value={allowAdd} onChange={setAllowAdd} />
            {!scheduling ? <SwitchRow testID="poll-new-anonymous" label={tr('polls.anonymous')} help={tr('polls.anonymousHelp')} value={anonymous} onChange={setAnonymous} /> : null}
          </Card>
          <Text style={{ color: t.text, fontWeight: '700' }}>{tr('polls.resultsVisible')}</Text>
          <Segmented
            value={visibility}
            onChange={setVisibility}
            options={(['immediate', 'after_vote', 'after_close'] as PollResultsVisibility[]).map((k) => ({ key: k, label: tr(`polls.visibility.${k}`), testID: `poll-new-vis-${k}` }))}
          />
          <Row style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <View style={{ flex: 2, minWidth: 170 }}>
              <DateField testID="poll-new-deadline" label={tr('polls.deadline')} min={today} clearLabel={tr('polls.noDeadline')} value={deadlineDate} onChange={setDeadlineDate} />
            </View>
            {deadlineDate ? (
              <View style={{ flex: 1, minWidth: 120 }}>
                <TimeField testID="poll-new-deadline-time" label={tr('polls.time')} value={deadlineTime} onChange={setDeadlineTime} />
              </View>
            ) : null}
          </Row>
          {deadline ? (
            <Card>
              <SwitchRow testID="poll-new-remind" label={tr('polls.remind')} help={tr('polls.remindHelp')} value={remind} onChange={setRemind} />
            </Card>
          ) : null}
        </Section>
        {problems.length ? <Muted testID="poll-new-problems">{problems.join(' · ')}</Muted> : null}
        <Row style={{ gap: 8 }}>
          <Button testID="poll-new-submit" label={tr('polls.submit')} disabled={problems.length > 0} onPress={submit} />
          <Button kind="secondary" label={tr('common.cancel')} onPress={() => (router.canGoBack() ? router.back() : router.replace(`/chats/${conv}` as never))} />
        </Row>
      </View>
    </DetailScreen>
  );
}
