/**
 * Umfragen und Terminfindung (F-POLL): die Umfrage in der Nachricht, die Ergebnis-Matrix und der Abschnitt
 * „Offene Umfragen“ der Startseite. Abstimmen ist optimistisch und offline möglich; beenden, wieder öffnen und
 * „Termin anlegen“ brauchen eine Verbindung. „Ergebnis nach eigener Stimme“ setzt nur die App durch (AGENTS.md).
 * Bei einer geheimen Wahl liegt die Auswahl nur in diesem Bildschirm, bis sie abgeschickt ist; danach kennt sie niemand mehr.
 */
import {
  addPollOption,
  type AllTerms,
  berlinIso,
  bestOption,
  cap,
  CHATS_POLLS,
  dateLocale,
  fmtDay,
  fmtTime,
  isDateValue,
  localDate,
  optionLabel,
  parseCounts,
  POLL_MAX_OPTIONS,
  type PollAnswer,
  type PollCounts,
  type PollPhase,
  pollPhase,
  resultsShown,
  SECRET_MIN_VOTES,
  todayValue,
  votePoll,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ApiError } from '../auth/types';
import { useAllTerms } from '../club-config';
import { saveCsv } from '../csv';
import { type OpenPollRow, type PollListRow, type PollOptionRow, type PollRow, type PollVoteRow, useOpenPolls, usePoll, usePollOptions, usePolls, usePollVotes } from '../data';
import { useErrorText, useI18n } from '../i18n';
import { runOnline, useIntent } from '../online';
import { useMe, useSession } from '../session';
import { DateField, TimeField } from './date-field';
import { FAMILY, FS } from './fonts';
import { Check, ChevronDown, ChevronUp, ListChecks } from './icons';
import { Avatar, Button, EmptyState, Group, ListRow, Loading, Muted, readableOn, Row, Section, Tag, Text, TextInput, useTextScale } from './kit';
import { useKeepReplyDragOff } from './reply-drag';
import { accentText, CARD_RADIUS, focusRing, INPUT_RADIUS, RAIL_RADIUS, statusColor, statusDot, type Theme, useTheme } from './theme';

const ANSWERS: PollAnswer[] = ['yes', 'maybe', 'no'];
const ANSWER_STATUS: Record<PollAnswer, 'going' | 'maybe' | 'declined'> = { yes: 'going', maybe: 'maybe', no: 'declined' };
const MATRIX_MARK: Record<PollAnswer, string> = { yes: '✓', maybe: '(✓)', no: '✗' };

/** Zahlen aus den Stimmen auf dem Gerät, falls `poll_result` (noch) fehlt; nur bei nicht anonymen Umfragen vollständig. */
function countVotes(votes: PollVoteRow[]): PollCounts {
  const out: PollCounts = {};
  for (const v of votes) (out[v.option_id] ??= { yes: 0, maybe: 0, no: 0 })[v.answer] += 1;
  return out;
}

/** `readOnly`: Abstimmen nicht (mehr) möglich, z. B. nach dem Aussteigen aus der Fahrt (der Server entscheidet). */
export function PollCard({ pollId, readOnly = false }: { pollId: string; readOnly?: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const db = usePowerSync();
  const me = useMe();
  const { auth } = useSession();
  const { poll } = usePoll(pollId);
  const { data: options } = usePollOptions(pollId);
  const { data: votes } = usePollVotes(pollId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [matrix, setMatrix] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [cast, setCast] = useState(false);
  const intent = useIntent();

  const mine = useMemo(() => Object.fromEntries(votes.filter((v) => v.member_id === me).map((v) => [v.option_id, v.answer])) as Record<string, PollAnswer>, [votes, me]);
  if (!poll) return <Muted>{tr('polls.loading')}</Muted>;

  const phase = pollPhase(poll, new Date().toISOString());
  const closed = phase !== 'open';
  const secret = !!poll.secret;
  const voted = secret ? cast || poll.my_ballot > 0 : Object.keys(mine).length > 0;
  const frozen = closed || readOnly || (secret && voted);
  // Frist vorbei, Worker hat noch nicht beendet: „nach Ende“ ist noch nicht freigegeben, auf dem Gerät läge nur die
  // eigene Stimme (die wäre kein Ergebnis)
  const evaluating = phase === 'closing' && poll.results_visibility === 'after_close';
  const tooFew = secret && phase === 'closed' && poll.voters !== null && poll.voters < SECRET_MIN_VOTES;
  const shown = !evaluating && !tooFew && resultsShown(poll.results_visibility, voted, closed);
  const counts = poll.counts !== null ? parseCounts(poll.counts) : countVotes(votes);
  const voters = poll.voters ?? new Set(votes.map((v) => v.member_id)).size;
  const creator = poll.created_by === me;
  const scheduling = poll.kind === 'scheduling';
  const best = scheduling && shown ? bestOption(options.map((o) => o.id), counts) : null;

  const vote = (next: Record<string, PollAnswer>) => {
    if (frozen) return;
    setError(null);
    void votePoll(db, me, poll.id, Object.entries(next).map(([option_id, answer]) => ({ option_id, answer })));
  };
  const pick = (optionId: string) => {
    if (secret) {
      // Andere Wahl, anderer Schlüssel: Sonst meldete der Server für die neue Wahl den Erfolg der ersten
      if (optionId !== draft) intent.key = null;
      setDraft(optionId);
    } else if (poll.multi) {
      const next = { ...mine };
      if (next[optionId]) delete next[optionId];
      else next[optionId] = 'yes';
      vote(next);
    } else {
      vote(mine[optionId] ? {} : { [optionId]: 'yes' });
    }
  };
  const answer = (optionId: string, a: PollAnswer) => {
    const next = { ...mine };
    if (next[optionId] === a) delete next[optionId];
    else next[optionId] = a;
    vote(next);
  };
  const castBallot = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    try {
      await runOnline(auth, 'poll.ballot', { poll_id: poll.id, option_id: draft }, intent);
      setCast(true);
      setDraft(null);
    } catch (e) {
      // Die Antwort des ersten Versuchs kam nicht an, oder die Stimme kam von einem anderen Gerät
      if (e instanceof ApiError && e.code === 'already_voted') setCast(true);
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const toggleClosed = async () => {
    setBusy(true);
    setError(null);
    try {
      await runOnline(auth, phase === 'closed' ? 'poll.reopen' : 'poll.close', { poll_id: poll.id });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const dl = dateLocale(locale);
  const kindLabel = secret ? tr('polls.secret') : scheduling ? tr('polls.scheduling') : poll.multi ? tr('polls.multi') : tr('polls.title');
  let until = '';
  if (closed) until = tr('polls.ended');
  else if (poll.deadline) until = tr('polls.endsAt', { day: fmtDay(poll.deadline, dl), time: fmtTime(poll.deadline, dl) });
  const meta = [kindLabel, poll.anonymous && !secret ? tr('polls.anon') : '', until].filter(Boolean);
  let hidden: string | null = null;
  if (evaluating) hidden = tr('polls.evaluating');
  else if (tooFew) hidden = tr('polls.tooFew', { count: SECRET_MIN_VOTES });
  else if (!shown) hidden = poll.results_visibility === 'after_vote' ? tr('polls.afterYourVote') : tr('polls.afterEnd');

  return (
    <View testID="poll" style={[styles.card, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
      <Row style={{ gap: 6 }}>
        <ListChecks size={14} color={t.muted} strokeWidth={2.2} />
        <Text style={{ flex: 1, color: t.muted, fontSize: FS.sm - 1 }}>{meta.join(' · ')}</Text>
      </Row>
      <Text testID="poll-question" style={{ color: t.text, fontSize: FS.md, lineHeight: 21, fontWeight: '700' }}>
        {poll.question}
      </Text>
      <View style={{ gap: 8 }}>
        {options.map((o, i) =>
          scheduling ? (
            <SchedulingOption key={o.id} o={o} i={i} t={t} mine={mine[o.id]} counts={counts} shown={shown} best={best === o.id} closed={frozen} onAnswer={answer} poll={poll} creator={creator} />
          ) : (
            <ChoiceOption
              key={o.id}
              o={o}
              i={i}
              t={t}
              multi={!!poll.multi}
              selected={secret ? draft === o.id : !!mine[o.id]}
              count={counts[o.id]?.yes ?? 0}
              voters={voters}
              shown={shown}
              closed={frozen}
              who={poll.anonymous ? [] : votes.filter((v) => v.option_id === o.id)}
              onPick={pick}
            />
          ),
        )}
      </View>
      {secret && !frozen ? (
        <View style={{ gap: 6 }}>
          <Muted>{tr('polls.secretFinal')}</Muted>
          <Button testID="poll-cast" label={tr('polls.cast')} disabled={!draft || busy} onPress={() => void castBallot()} />
        </View>
      ) : null}
      {secret && voted ? <Muted testID="poll-cast-done">{tr('polls.castDone')}</Muted> : null}
      {scheduling && shown && voters > 0 ? (
        <Button testID="poll-matrix-toggle" kind="ghost" label={matrix ? tr('polls.hideMatrix') : tr('polls.showMatrix')} onPress={() => setMatrix(!matrix)} />
      ) : null}
      {matrix && shown ? <Matrix options={options} votes={votes} best={best} t={t} /> : null}
      {!frozen && !secret && (creator || poll.allow_add_options) && poll.option_count < POLL_MAX_OPTIONS ? <AddOption pollId={poll.id} scheduling={scheduling} /> : null}
      <Row style={{ flexWrap: 'wrap', gap: 8 }}>
        <Muted testID="poll-voters" style={{ flex: 1 }}>
          {shown ? tr('polls.votes', { count: voters }) : hidden}
          {poll.pending > 0 ? tr('polls.sending') : ''}
        </Muted>
        {/* „Wieder öffnen“ erst, wenn der Server beendet hat (closed_at) */}
        {creator && phase !== 'closing' && !(secret && closed) ? (
          <Button testID={phase === 'closed' ? 'poll-reopen' : 'poll-close'} kind="secondary" label={phase === 'closed' ? tr('polls.reopen') : tr('polls.close')} disabled={busy} onPress={() => void toggleClosed()} />
        ) : null}
      </Row>
      {creator ? <PollOwner poll={poll} phase={phase} voted={voted} /> : null}
      {error ? <Muted testID="poll-error" style={{ color: t.danger }}>{error}</Muted> : null}
    </View>
  );
}

/** So viele Namen stehen unter „Wer fehlt noch?“, bevor man alle aufklappt */
const NAMES_FIRST = 10;

interface Missing {
  /** `null`: anonym oder geheim, dann nur Zahlen */
  names: { id: string; name: string }[] | null;
  voted: number | null;
  readers: number | null;
  /** Ergebnis noch nicht freigegeben */
  pending: boolean;
}

/**
 * Nur für die anlegende Person (F-POLL-04), online vom Server: wer noch fehlt und das Ergebnis als CSV. Bei anonymen
 * Umfragen und geheimen Wahlen nennt schon der Server niemanden.
 */
function PollOwner({ poll, phase, voted }: { poll: PollRow; phase: PollPhase; voted: boolean }) {
  const { t: tr } = useI18n();
  const t = useTheme();
  const errorText = useErrorText();
  const me = useMe();
  const { auth } = useSession();
  const [missing, setMissing] = useState<Missing | null>(null);
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameless = !!(poll.anonymous || poll.secret);
  const revealed = phase === 'closed' || (!poll.secret && poll.results_visibility !== 'after_close');
  if (!revealed) return null;
  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const path = `/api/v1/polls/${encodeURIComponent(poll.id)}`;
  // Man selbst zuerst: sonst stünde der eigene Name bei vielen erst hinter „Alle anzeigen“
  const names = missing?.names
    ? [...missing.names.filter((n) => n.id === me).map((n) => tr('polls.owner.you', { name: n.name })), ...missing.names.filter((n) => n.id !== me).map((n) => n.name)]
    : undefined;
  return (
    <View testID="poll-owner" style={{ gap: 4 }}>
      <Row style={{ flexWrap: 'wrap', columnGap: 16 }}>
        <Button
          testID="poll-missing"
          kind="ghost"
          label={missing ? tr('polls.owner.hide') : nameless ? tr('polls.owner.turnout') : tr('polls.owner.missing')}
          disabled={busy}
          onPress={() => (missing ? (setMissing(null), setAll(false)) : void run(async () => setMissing(await auth.apiGet<Missing>(`${path}/missing`))))}
        />
        {resultsShown(poll.results_visibility, voted, phase === 'closed') && !(poll.secret && (poll.voters ?? 0) < SECRET_MIN_VOTES) ? (
          <Button testID="poll-export" kind="ghost" label={tr('polls.owner.export')} disabled={busy} onPress={() => void run(() => saveCsv(auth, `${path}/results.csv`, 'umfrage.csv'))} />
        ) : null}
      </Row>
      {missing ? (
        <View testID="poll-missing-list" style={{ gap: 2 }}>
          {names?.length ? <Text style={{ color: t.text, fontSize: FS.md, lineHeight: 21 }}>{(all ? names : names.slice(0, NAMES_FIRST)).join(', ')}</Text> : null}
          {names && names.length > NAMES_FIRST && !all ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="poll-missing-all" kind="ghost" label={tr('polls.owner.all', { count: names.length })} onPress={() => setAll(true)} />
            </View>
          ) : null}
          <Muted>
            {missing.pending
              ? tr('polls.afterEnd')
              : names && !names.length
                ? tr('polls.owner.complete')
                : tr('polls.owner.progress', { voted: missing.voted ?? 0, readers: missing.readers ?? 0 })}
          </Muted>
        </View>
      ) : null}
      {error ? <Muted testID="poll-owner-error" style={{ color: t.danger }}>{error}</Muted> : null}
    </View>
  );
}

function ChoiceOption({
  o,
  i,
  t,
  multi,
  selected,
  count,
  voters,
  shown,
  closed,
  who,
  onPick,
}: {
  o: PollOptionRow;
  i: number;
  t: Theme;
  multi: boolean;
  selected: boolean;
  count: number;
  voters: number;
  shown: boolean;
  closed: boolean;
  who: PollVoteRow[];
  onPick: (id: string) => void;
}) {
  const { t: tr, locale } = useI18n();
  const pct = shown && voters > 0 ? Math.round((100 * count) / voters) : 0;
  const votesLabel = shown ? tr('polls.optionVotes', { label: optionLabel(o, locale), count }) : optionLabel(o, locale);
  return (
    <Pressable
      testID={`poll-option-${i}`}
      accessibilityRole={multi ? 'checkbox' : 'radio'}
      accessibilityState={{ checked: selected, disabled: closed }}
      accessibilityLabel={votesLabel}
      disabled={closed}
      onPress={() => onPick(o.id)}
      style={({ pressed, ...st }) => [
        styles.option,
        { borderColor: selected ? ring(t) : t.border, backgroundColor: selected ? t.surface2 : 'transparent' },
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.8 },
      ]}
    >
      <Row style={{ gap: 8 }}>
        <View style={[multi ? styles.box : styles.radio, { borderColor: selected ? ring(t) : t.faint, backgroundColor: selected ? ring(t) : 'transparent' }]}>
          {selected ? <Check size={12} color={readableOn(ring(t), t)} strokeWidth={3} /> : null}
        </View>
        <Text style={{ flex: 1, color: t.text, fontSize: FS.md - 1, fontWeight: selected ? '700' : undefined }}>{optionLabel(o, locale)}</Text>
        {shown ? (
          <Text testID={`poll-count-${i}`} style={{ color: t.text, fontWeight: '700', fontSize: FS.md - 1, fontVariant: ['tabular-nums'] }}>
            {count}
          </Text>
        ) : null}
      </Row>
      {/* Balken wie im Entwurf: eigene Wahl im Akzent, die übrigen gedämpft */}
      {shown ? (
        <View style={[styles.track, { backgroundColor: t.divider }]}>
          <View style={[styles.fill, { width: `${pct}%`, backgroundColor: selected ? ring(t) : t.muted }]} />
        </View>
      ) : null}
      {shown && who.length ? (
        <Row style={{ gap: 2 }}>
          {who.slice(0, 6).map((v) => (
            <Avatar vivid key={v.id} name={v.display_name} color={v.avatar_color} size={20} id={v.member_id} />
          ))}
          {who.length > 6 ? <Muted>+{who.length - 6}</Muted> : null}
        </Row>
      ) : null}
    </Pressable>
  );
}

/** Ring, Haken und eigener Balken in Textfarbe: Auswahl, keine Aktion. */
const ring = (t: Theme) => t.text;

function SchedulingOption({
  o,
  i,
  t,
  mine,
  counts,
  shown,
  best,
  closed,
  onAnswer,
  poll,
  creator,
}: {
  o: PollOptionRow;
  i: number;
  t: Theme;
  mine: PollAnswer | undefined;
  counts: PollCounts;
  shown: boolean;
  best: boolean;
  closed: boolean;
  onAnswer: (id: string, a: PollAnswer) => void;
  poll: PollRow;
  creator: boolean;
}) {
  const c = counts[o.id] ?? { yes: 0, maybe: 0, no: 0 };
  const { t: tr, locale } = useI18n();
  const E = useAllTerms().event;
  // Große Schrift: drei Antworten nebeneinander wären abgeschnitten
  const stack = useTextScale() >= 1.5;
  const bestTag = best ? <Tag testID="poll-best" label={tr('polls.best')} tone="chip" /> : null;
  const createEvent = () => {
    // Formular vorbelegen (F-POLL-02 AK4): Titel, Datum und Zeit der Option, Rudel der Unterhaltung
    const start = o.starts_at ?? new Date().toISOString();
    const duration = o.ends_at ? Math.round((Date.parse(o.ends_at) - Date.parse(start)) / 60_000) : 90;
    const q = new URLSearchParams({
      poll: poll.id,
      option: o.id,
      title: poll.question,
      date: localDate(start),
      // Formular erwartet HH:MM; die Anzeige-Sprache würde daraus „6:00 PM“ machen
      time: o.all_day ? '18:00' : fmtTime(start),
      duration: String(duration),
      ...(poll.rudel_id && poll.conv_kind !== 'dm' ? { rudel: poll.rudel_id } : {}),
    });
    router.push(`/events/new?${q.toString()}` as never);
  };
  return (
    <View testID={`poll-date-${i}`} style={[styles.option, { borderColor: best ? ring(t) : t.border, borderWidth: best ? 2 : 1 }]}>
      <Row style={{ gap: 10 }}>
        {o.starts_at ? (
          // Tag groß in der Titel-Schrift wie die Terminvorschläge im Entwurf
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: 40, alignItems: 'center' }}>
            <Text style={{ color: t.muted, fontSize: FS.xs }}>{new Intl.DateTimeFormat(dateLocale(locale), { weekday: 'short', timeZone: 'Europe/Berlin' }).format(new Date(o.starts_at))}</Text>
            <Text style={{ fontFamily: FAMILY.display, color: t.text, fontSize: 24, lineHeight: 26, fontVariant: ['tabular-nums'] }}>
              {new Intl.DateTimeFormat(dateLocale(locale), { day: 'numeric', timeZone: 'Europe/Berlin' }).format(new Date(o.starts_at))}
            </Text>
          </View>
        ) : null}
        <Text style={{ flex: 1, color: t.text, fontSize: FS.md - 1, fontWeight: '700' }}>{optionLabel(o, locale)}</Text>
        {stack ? null : bestTag}
      </Row>
      {stack && bestTag ? <View style={{ alignSelf: 'flex-start' }}>{bestTag}</View> : null}
      {/* Gleiche Form wie die Antwort am Termin (`AnswerBar`) */}
      <View style={{ flexDirection: stack ? 'column' : 'row', gap: 2, padding: 4, borderRadius: RAIL_RADIUS, backgroundColor: t.rail }}>
        {ANSWERS.map((a) => {
          const on = mine === a;
          const color = statusColor(t, ANSWER_STATUS[a]);
          return (
            <Pressable
              key={a}
              testID={`poll-answer-${i}-${a}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: on, disabled: closed }}
              disabled={closed}
              onPress={() => onAnswer(o.id, a)}
              style={({ pressed, ...st }) => [
                styles.answer,
                !stack && { flex: 1 },
                { borderColor: 'transparent', borderRadius: RAIL_RADIUS - 3, backgroundColor: t.thumb },
                on && { borderColor: color, backgroundColor: color },
                (st as { focused?: boolean }).focused && focusRing(t),
                pressed && { opacity: 0.8 },
                closed && { opacity: 0.5 },
              ]}
            >
              {on ? <Check size={14} color={t.onStatus} strokeWidth={3} /> : <View style={[styles.answerDot, { backgroundColor: statusDot(t, ANSWER_STATUS[a]) }]} />}
              <Text numberOfLines={1} style={{ color: on ? t.onStatus : t.text, fontWeight: '700', fontSize: FS.sm }}>
                {tr(`polls.answer.${a}`)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      {shown ? (
        <Muted testID={`poll-tally-${i}`}>
          {tr('polls.tally', { yes: c.yes, maybe: c.maybe, no: c.no })}
        </Muted>
      ) : null}
      {creator && shown ? <Button testID={`poll-event-${i}`} kind="secondary" label={tr('polls.createEvent', { event: E.one })} onPress={createEvent} /> : null}
    </View>
  );
}

/** Ergebnis-Matrix (F-POLL-02 AK3): Personen × Optionen, die beste Option hervorgehoben. */
function Matrix({ options, votes, best, t }: { options: PollOptionRow[]; votes: PollVoteRow[]; best: string | null; t: Theme }) {
  const { t: tr, locale } = useI18n();
  const people = useMemo(() => {
    const map = new Map<string, { name: string; answers: Record<string, PollAnswer> }>();
    const unknown = tr('polls.unknown');
    for (const v of votes) {
      const p = map.get(v.member_id) ?? { name: v.display_name ?? unknown, answers: {} };
      p.answers[v.option_id] = v.answer;
      map.set(v.member_id, p);
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, locale === 'en' ? 'en' : 'de'));
  }, [votes, tr, locale]);
  const keepOff = useKeepReplyDragOff();
  const cell = (id: string) => [styles.cell, id === best && { backgroundColor: t.surface2 }];
  return (
    <ScrollView horizontal testID="poll-matrix" onTouchStart={keepOff}>
      <View>
        <View style={styles.matrixRow}>
          <Text style={[styles.nameCell, { color: t.muted, fontSize: FS.xs }]} />
          {options.map((o) => (
            <Text key={o.id} style={[cell(o.id), { color: t.text, fontSize: FS.xs, fontWeight: '700' }]}>
              {optionLabel(o, locale)}
            </Text>
          ))}
        </View>
        {people.map((p) => (
          <View key={p.name} style={styles.matrixRow}>
            <Text numberOfLines={1} style={[styles.nameCell, { color: t.text, fontSize: FS.sm }]}>
              {p.name}
            </Text>
            {options.map((o) => {
              const a = p.answers[o.id];
              return (
                <Text key={o.id} accessibilityLabel={a ? tr(`polls.answer.${a}`) : tr('polls.noAnswer')} style={[cell(o.id), { color: a ? statusColor(t, ANSWER_STATUS[a]) : t.muted, fontSize: FS.sm, fontWeight: '700' }]}>
                  {a ? MATRIX_MARK[a] : '–'}
                </Text>
              );
            })}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

/** Option ergänzen (F-POLL-01 AK1): Text bzw. Tag mit optionaler Uhrzeit. */
function AddOption({ pollId, scheduling }: { pollId: string; scheduling: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState('');
  const [time, setTime] = useState('');
  const stack = useTextScale() >= 1.5;
  if (!open) return <Button testID="poll-add-option" kind="ghost" label={tr('polls.addOption')} onPress={() => setOpen(true)} />;
  const validDate = isDateValue(label);
  const validTime = time === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
  const valid = scheduling ? validDate && validTime : label.trim().length > 0 && label.trim().length <= 100;
  const add = () => {
    if (!valid) return;
    void addPollOption(
      db,
      me,
      pollId,
      scheduling
        ? { label: '', starts_at: berlinIso(label, time || '00:00'), ends_at: null, all_day: time === '' }
        : { label: label.trim(), starts_at: null, ends_at: null, all_day: false },
    );
    setLabel('');
    setTime('');
    setOpen(false);
  };
  const input = [styles.input, { color: t.text, borderColor: t.border, backgroundColor: t.bg }];
  return (
    scheduling ? (
      <View style={{ gap: 8 }}>
        <Row style={{ gap: 8, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <View style={{ flexGrow: 2, flexBasis: stack ? '100%' : 170 }}>
            <DateField testID="poll-add-input" label={tr('polls.newDate')} min={todayValue()} value={label} onChange={setLabel} />
          </View>
          <View style={{ flexGrow: 1, flexBasis: stack ? '100%' : 120 }}>
            <TimeField testID="poll-add-time" label={tr('polls.time')} emptyText={tr('polls.allDay')} help={tr('polls.optional')} clearLabel={tr('polls.allDay')} value={time} onChange={setTime} />
          </View>
        </Row>
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="poll-add-submit" label={tr('polls.add')} disabled={!valid} onPress={add} />
        </View>
      </View>
    ) : (
      <Row style={{ gap: 6, flexWrap: 'wrap' }}>
        <TextInput testID="poll-add-input" value={label} onChangeText={setLabel} placeholder={tr('polls.newOption')} placeholderTextColor={t.muted} style={[input, { flex: 1, minWidth: 140 }]} />
        <Button testID="poll-add-submit" label={tr('polls.add')} disabled={!valid} onPress={add} />
      </Row>
    )
  );
}

function where(p: OpenPollRow, tr: ReturnType<typeof useI18n>['t'], terms: AllTerms): string {
  const event = p.event_title ?? terms.event.one;
  switch (p.conv_kind) {
    case 'news':
      return tr('chat.kind.news');
    case 'channel':
      return p.rudel_name ?? cap(terms.channel.one);
    case 'topic':
      return p.subject ?? cap(terms.topic.one);
    case 'event':
      return p.event_title ?? cap(event);
    case 'ride':
      return tr('chat.kind.rideTitle', { event });
    default:
      return p.subject || p.dm_names || tr('chat.kind.dm');
  }
}

/** Startseite (F-HOME AK5): offene Umfragen, bei denen ich noch nicht abgestimmt habe. Ohne solche bleibt der Abschnitt weg. */
export function OpenPolls({ line }: { line?: boolean }) {
  const t = useTheme();
  const { data } = useOpenPolls();
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const [open, setOpen] = useState(false);
  if (!data.length) return null;
  const dl = dateLocale(locale);
  const rows = (
    <Group>
      {data.map((p) => (
        <ListRow
          key={p.id}
          testID={`open-poll-${p.id}`}
          title={p.question}
          subtitle={[p.kind === 'scheduling' ? tr('polls.scheduling') : null, where(p, tr, terms), p.deadline ? tr('polls.until', { day: fmtDay(p.deadline, dl), time: fmtTime(p.deadline, dl) }) : null].filter(Boolean).join(' · ')}
          onPress={() => router.push(`/chats/${p.conversation_id}` as never)}
        />
      ))}
    </Group>
  );
  if (line)
    return (
      <View testID="open-polls" style={{ maxWidth: 720, gap: 8, borderTopWidth: 1, borderBottomWidth: 1, borderColor: t.divider, paddingBottom: open ? 12 : 0 }}>
        <Pressable
          testID="open-polls-toggle"
          accessibilityRole="button"
          accessibilityState={{ expanded: open }} aria-expanded={open}
          onPress={() => setOpen((o) => !o)}
          style={(s) => [styles.lineToggle, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
        >
          <Text style={{ flex: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('polls.openCount', { count: data.length })}</Text>
          {open ? <ChevronUp size={18} color={t.muted} strokeWidth={2} /> : <ChevronDown size={18} color={t.muted} strokeWidth={2} />}
        </Pressable>
        {open ? rows : null}
      </View>
    );
  return (
    <Section title={tr('polls.open')} testID="open-polls" action={<Button testID="open-polls-all" kind="ghost" label={tr('polls.all')} onPress={() => router.push(CHATS_POLLS)} />}>
      {rows}
    </Section>
  );
}

/** Übersicht (F-POLL-04): alle Umfragen auf dem Gerät, offen und beendet; ein Tipp führt zur Umfrage im Chat. */
export function PollList() {
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const t = useTheme();
  const { data, isLoading } = usePolls();
  const dl = dateLocale(locale);
  if (isLoading) return <Loading label={tr('common.loading')} />;
  if (!data.length) return <EmptyState testID="polls-empty" icon={ListChecks} title={tr('polls.list.empty')}>{tr('polls.list.emptyHelp')}</EmptyState>;
  const row = (p: PollListRow) => {
    const kind = p.secret ? tr('polls.secret') : p.kind === 'scheduling' ? tr('polls.scheduling') : null;
    const when = p.open
      ? p.deadline && tr('polls.until', { day: fmtDay(p.deadline, dl), time: fmtTime(p.deadline, dl) })
      : p.ended_at && tr('polls.list.endedOn', { day: fmtDay(p.ended_at, dl) });
    return (
      <ListRow
        key={p.id}
        testID={`poll-row-${p.id}`}
        title={p.question}
        subtitle={
          <Text style={{ fontSize: FS.sm, color: t.muted }}>
            {[kind, where(p, tr, terms), when, p.open && p.voted ? tr('polls.list.voted') : null].filter(Boolean).join(' · ')}
            {p.open && !p.voted ? <Text style={{ fontWeight: '700', color: accentText(t) }}>{` · ${tr('polls.list.yours')}`}</Text> : null}
          </Text>
        }
        onPress={() => router.push(`/chats/${p.conversation_id}?m=${p.id}` as never)}
      />
    );
  };
  const open = data.filter((p) => p.open);
  const ended = data.filter((p) => !p.open);
  return (
    <View style={{ maxWidth: 720, gap: 20 }}>
      {open.length ? (
        <Section title={tr('polls.list.open')} testID="polls-open">
          <Group>{open.map(row)}</Group>
        </Section>
      ) : null}
      {ended.length ? (
        <Section title={tr('polls.list.ended')} testID="polls-ended">
          <Group>{ended.map(row)}</Group>
        </Section>
      ) : null}
      <Muted>{tr('polls.list.range')}</Muted>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: CARD_RADIUS, paddingVertical: 10, paddingHorizontal: 12, gap: 8, width: 340, maxWidth: '100%' },
  option: { borderWidth: 1, borderRadius: INPUT_RADIUS, paddingVertical: 8, paddingHorizontal: 10, gap: 6, minHeight: 44, justifyContent: 'center' },
  track: { height: 6, borderRadius: 1, overflow: 'hidden' },
  fill: { height: 6, borderRadius: 1 },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  box: { width: 18, height: 18, borderRadius: 4, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  answer: { minHeight: 44, borderWidth: 1, borderRadius: INPUT_RADIUS, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
  answerDot: { width: 8, height: 8, borderRadius: 2 },
  matrixRow: { flexDirection: 'row', alignItems: 'center' },
  nameCell: { width: 110, paddingVertical: 4, paddingRight: 6 },
  cell: { width: 92, paddingVertical: 4, paddingHorizontal: 4, textAlign: 'center' },
  lineToggle: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10 },
  input: { minHeight: 44, borderWidth: 1, borderRadius: INPUT_RADIUS, paddingHorizontal: 10, fontSize: FS.md },
});
