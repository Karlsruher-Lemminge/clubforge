/** Termin oder Serie anlegen (F-EVT-03). Online-only: Die Serie berechnet der Server. Aus einer Terminfindung
 *  (F-POLL-02 AK4) vorbelegt; dann legt `poll.create_event` den Termin an und merkt auf Wunsch alle mit „Ja“ vor. */
import { dateLocale, eventDefaultsOf, fmtWhen, hasMeetingField, suggestedStart } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useClubs } from '../../src/clubs/context';
import { useEventDraft } from '../../src/event-draft';
import { useErrorText, useI18n } from '../../src/i18n';
import { runOnline, useIntent } from '../../src/online';
import { useSession } from '../../src/session';
import { EventForm, type EventValues, toFields } from '../../src/ui/event-form';
import { Button, Card, DetailScreen, Loading, Muted, SwitchRow } from '../../src/ui/kit';

export default function EventNew() {
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const p = useLocalSearchParams<{ rudel?: string; poll?: string; option?: string; title?: string; date?: string; time?: string; duration?: string }>();
  const { rudel, poll } = p;
  const [error, setError] = useState<string | null>(null);
  const [commitYes, setCommitYes] = useState(true);
  const intent = useIntent();
  const defaults = eventDefaultsOf(useClubConfig());
  const E = useAllTerms().event;
  const server = useClubs().active?.manifest?.server_version;
  // ohne Vorgabe (Terminfindung, Kalendertag): zur nächsten vollen Stunde, spätabends der nächste Abend
  const [soon] = useState(() => suggestedStart());
  const initial: EventValues = {
    title: p.title ?? '',
    description: '',
    location: '',
    video: hasMeetingField(server) ? '' : undefined,
    place_id: null,
    date: p.date ?? soon.date,
    time: p.time ?? (p.date && p.date !== soon.date ? '18:00' : soon.time),
    duration_min: Number(p.duration) || 90,
    all_day: false,
    repeat: { kind: 'none', interval: 1, days: [], nth: '1', end: 'never', until: '', count: 10 },
    visibility: 'rudel',
    rudel_ids: rudel ? [rudel] : [],
    invitee_ids: [],
    responsible_ids: [],
    capacity: '',
    min_participants: '',
    waitlist: defaults.waitlist,
    allow_maybe: true,
    participants_visibility: 'all',
    allow_guests: defaults.allow_guests,
    rsvp_deadline_min: defaults.rsvp_deadline_min,
  };
  // Eine ID und ein Key je Formular: Eine Wiederholung nach unklarem Ausgang legt den Termin nicht doppelt an
  const { ready, found, eventId, keeper, restart } = useEventDraft(initial, !poll);
  // Tag und Gruppe, die jemand gerade angetippt hat, gehen vor dem Entwurf
  const resume = found ? { ...found.values, ...(p.date ? { date: p.date } : {}), ...(rudel ? { visibility: 'rudel' as const, rudel_ids: [rudel] } : {}) } : undefined;
  const create = (v: EventValues) => {
    setError(null);
    const event = { id: eventId, ...toFields(v) };
    const run = poll
      ? runOnline<{ occurrence_id: string }>(auth, 'poll.create_event', { poll_id: poll, option_id: p.option, commit_yes: commitYes, event }, intent).then((r) =>
          router.replace(`/events/${r.occurrence_id}` as never),
        )
      : runOnline(auth, 'event.create', event, intent).then(() => {
          keeper.drop();
          router.replace('/calendar');
        });
    run.catch((e) => setError(errorText(e)));
  };
  return (
    <DetailScreen testID="event-new" title={E.new} back="/calendar">
      {poll ? (
        <Card>
          <SwitchRow
            testID="ev-commit-yes"
            label={tr('calendar.commitYes')}
            help={tr('calendar.commitYesHelp')}
            value={commitYes}
            onChange={setCommitYes}
          />
        </Card>
      ) : null}
      {found ? (
        <Card testID="ev-draft">
          <Muted>{tr('calendar.form.draftBack', { when: fmtWhen(found.savedAt, dateLocale(locale)) })}</Muted>
          <Button testID="ev-draft-restart" kind="secondary" label={tr('calendar.form.draftRestart')} onPress={restart} />
        </Card>
      ) : null}
      {ready ? <EventForm
        key={eventId}
        initial={initial}
        resume={resume}
        draft={poll ? undefined : keeper}
        submitLabel={tr('calendar.createOne', { one: E.one })}
        onSubmit={create}
        error={error}
        templates
        datePinned={!!p.date}
        intro={tr('calendar.form.defaultsNote')}
      /> : <Loading />}
    </DetailScreen>
  );
}
