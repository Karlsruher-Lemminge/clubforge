/** Termin oder Serie anlegen (F-EVT-03). Online-only: Die Serie berechnet der Server. Aus einer Terminfindung
 *  (F-POLL-02 AK4) vorbelegt; dann legt `poll.create_event` den Termin an und merkt auf Wunsch alle mit „Ja“ vor. */
import { eventDefaultsOf, hasMeetingField, suggestedStart, uuid7 } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useClubs } from '../../src/clubs/context';
import { useErrorText, useI18n } from '../../src/i18n';
import { runOnline, useIntent } from '../../src/online';
import { useSession } from '../../src/session';
import { EventForm, type EventValues, toFields } from '../../src/ui/event-form';
import { Card, DetailScreen, SwitchRow, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

export default function EventNew() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const p = useLocalSearchParams<{ rudel?: string; poll?: string; option?: string; title?: string; date?: string; time?: string; duration?: string }>();
  const { rudel, poll } = p;
  const [error, setError] = useState<string | null>(null);
  const [commitYes, setCommitYes] = useState(true);
  // Eine ID und ein Key je Formular: Eine Wiederholung nach unklarem Ausgang legt den Termin nicht doppelt an
  const [eventId] = useState(uuid7);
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
  const create = (v: EventValues) => {
    const event = { id: eventId, ...toFields(v) };
    const run = poll
      ? runOnline<{ occurrence_id: string }>(auth, 'poll.create_event', { poll_id: poll, option_id: p.option, commit_yes: commitYes, event }, intent).then((r) =>
          router.replace(`/termin/${r.occurrence_id}` as never),
        )
      : runOnline(auth, 'event.create', event, intent).then(() => router.replace('/kalender'));
    run.catch((e) => setError(errorText(e)));
  };
  return (
    <DetailScreen testID="event-new" title={E.new} back="/kalender">
      {error ? <Text testID="ev-error" style={{ color: t.danger, fontSize: 15 }}>{error}</Text> : null}
      {poll ? (
        <Card style={{ maxWidth: 720 }}>
          <SwitchRow
            testID="ev-commit-yes"
            label={tr('calendar.commitYes')}
            help={tr('calendar.commitYesHelp')}
            value={commitYes}
            onChange={setCommitYes}
          />
        </Card>
      ) : null}
      <EventForm
        initial={initial}
        submitLabel={tr('calendar.create')}
        onCancel={() => router.replace('/kalender')}
        onSubmit={create}
        templates
        datePinned={!!p.date}
        intro={tr('calendar.form.defaultsNote')}
      />
    </DetailScreen>
  );
}
