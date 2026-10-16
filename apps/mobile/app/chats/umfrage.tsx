/**
 * Umfrage anlegen (F-POLL-01/02, F-CHAT-03 AK9): Abstimmung oder Terminfindung, aus dem Eingabefeld einer Unterhaltung.
 * Offline möglich: Die Umfrage erscheint sofort als Nachricht, verbindlich prüft der Server die Rechte.
 */
import { berlinIso, createPoll, isDateValue, todayValue, type PollInput, type PollKind, POLL_MAX_OPTIONS, POLL_QUESTION_MAX, type PollResultsVisibility, RESULTS_VISIBILITY_LABEL } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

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
    !question.trim() ? 'Frage fehlt' : null,
    !scheduling && labels.length < 2 ? 'Mindestens zwei Optionen' : null,
    !scheduling && new Set(labels.map((l) => l.toLowerCase())).size !== labels.length ? 'Optionen doppelt' : null,
    scheduling && (parsed.some((p) => p === null) || parsed.length < 2) ? 'Terminvorschläge prüfen: jeder mit Tag, ein Ende nur mit Beginn und danach' : null,
    deadlineDate && !deadline ? 'Frist prüfen' : null,
    deadline && deadline <= new Date().toISOString() ? 'Die Frist liegt in der Vergangenheit' : null,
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
    <DetailScreen testID="poll-new" title="Umfrage" back={`/chats/${conv}`}>
      <View style={{ gap: 20, maxWidth: 720 }}>
        <Segmented
          value={kind}
          onChange={setKind}
          options={[
            { key: 'choice', label: 'Abstimmung', testID: 'poll-kind-choice' },
            { key: 'scheduling', label: 'Terminfindung', testID: 'poll-kind-scheduling' },
          ]}
        />
        <TextField testID="poll-new-question" label="Frage" value={question} onChangeText={setQuestion} maxLength={POLL_QUESTION_MAX} help={`${question.length}/${POLL_QUESTION_MAX}`} />
        <Section title={scheduling ? 'Terminvorschläge' : 'Optionen'}>
          {scheduling
            ? dates.map((d, i) => (
                <Row key={i} style={{ gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <View style={{ flex: 2, minWidth: 170 }}>
                    <DateField testID={`poll-new-date-${i}`} label={`Termin ${i + 1}`} min={today} value={d.date} onChange={(x) => setDates(dates.map((o, j) => (j === i ? { ...o, date: x } : o)))} />
                  </View>
                  <View style={{ flex: 1, minWidth: 120 }}>
                    <TimeField testID={`poll-new-time-${i}`} label="Beginn" emptyText="Ganztägig" help="optional" clearLabel="Ganztägig" value={d.time} onChange={(x) => setDates(dates.map((o, j) => (j === i ? { ...o, time: x, end: x ? o.end : '' } : o)))} />
                  </View>
                  {d.time ? (
                    <View style={{ flex: 1, minWidth: 120 }}>
                      <TimeField testID={`poll-new-end-${i}`} label="Ende" emptyText="Ohne Ende" help="optional" clearLabel="Ohne Ende" value={d.end} onChange={(x) => setDates(dates.map((o, j) => (j === i ? { ...o, end: x } : o)))} error={d.end && d.end <= d.time ? 'Nach dem Beginn' : null} />
                    </View>
                  ) : null}
                  {dates.length > 2 ? <IconButton icon={X} label={`Termin ${i + 1} entfernen`} onPress={() => setDates(dates.filter((_, j) => j !== i))} /> : null}
                </Row>
              ))
            : choices.map((c, i) => (
                <Row key={i} style={{ gap: 8, alignItems: 'flex-end' }}>
                  <View style={{ flex: 1 }}>
                    <TextField testID={`poll-new-option-${i}`} label={`Option ${i + 1}`} value={c} maxLength={100} onChangeText={(x) => setChoices(choices.map((o, j) => (j === i ? x : o)))} />
                  </View>
                  {choices.length > 2 ? <IconButton icon={X} label={`Option ${i + 1} entfernen`} onPress={() => setChoices(choices.filter((_, j) => j !== i))} /> : null}
                </Row>
              ))}
          {count < POLL_MAX_OPTIONS ? (
            <Button
              testID="poll-new-add"
              kind="secondary"
              label={scheduling ? 'Termin hinzufügen' : 'Option hinzufügen'}
              onPress={() => (scheduling ? setDates([...dates, { date: tomorrow(dates.length + 1), time: '', end: '' }]) : setChoices([...choices, '']))}
            />
          ) : (
            <Muted>Höchstens {POLL_MAX_OPTIONS} Optionen.</Muted>
          )}
        </Section>
        <Section title="Einstellungen">
          <Card>
            {!scheduling ? <SwitchRow testID="poll-new-multi" label="Mehrfachauswahl" value={multi} onChange={setMulti} /> : null}
            <SwitchRow testID="poll-new-allow-add" label="Mitglieder dürfen Optionen ergänzen" value={allowAdd} onChange={setAllowAdd} />
            {!scheduling ? <SwitchRow testID="poll-new-anonymous" label="Anonym" help="Niemand sieht, wer wie abgestimmt hat, nur die Zahlen." value={anonymous} onChange={setAnonymous} /> : null}
          </Card>
          <Text style={{ color: t.text, fontWeight: '700' }}>Ergebnisse sichtbar</Text>
          <Segmented
            value={visibility}
            onChange={setVisibility}
            options={(['immediate', 'after_vote', 'after_close'] as PollResultsVisibility[]).map((k) => ({ key: k, label: RESULTS_VISIBILITY_LABEL[k], testID: `poll-new-vis-${k}` }))}
          />
          <Row style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
            <View style={{ flex: 2, minWidth: 170 }}>
              <DateField testID="poll-new-deadline" label="Frist (optional)" min={today} clearLabel="Keine Frist" value={deadlineDate} onChange={setDeadlineDate} />
            </View>
            {deadlineDate ? (
              <View style={{ flex: 1, minWidth: 120 }}>
                <TimeField testID="poll-new-deadline-time" label="Uhrzeit" value={deadlineTime} onChange={setDeadlineTime} />
              </View>
            ) : null}
          </Row>
          {deadline ? (
            <Card>
              <SwitchRow testID="poll-new-remind" label="Erinnerung 24 Stunden vor der Frist" help="An alle, die noch nicht abgestimmt haben." value={remind} onChange={setRemind} />
            </Card>
          ) : null}
        </Section>
        {problems.length ? <Muted testID="poll-new-problems">{problems.join(' · ')}</Muted> : null}
        <Row style={{ gap: 8 }}>
          <Button testID="poll-new-submit" label="Umfrage senden" disabled={problems.length > 0} onPress={submit} />
          <Button kind="secondary" label="Abbrechen" onPress={() => (router.canGoBack() ? router.back() : router.replace(`/chats/${conv}` as never))} />
        </Row>
      </View>
    </DetailScreen>
  );
}
