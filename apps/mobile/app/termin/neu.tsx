/** Termin oder Serie anlegen (F-EVT-03). Online-only: Die Serie berechnet der Server. */
import { uuid7 } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { errorText, runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { EventForm, type EventValues, toFields } from '../../src/ui/event-form';
import { Muted, Screen, Title } from '../../src/ui/kit';

function tomorrow() {
  const d = new Date(Date.now() + 86_400_000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(d);
}

export default function EventNew() {
  const { auth } = useSession();
  const { rudel } = useLocalSearchParams<{ rudel?: string }>();
  const [error, setError] = useState<string | null>(null);
  const initial: EventValues = {
    title: '',
    description: '',
    location: '',
    date: tomorrow(),
    time: '18:00',
    duration_min: 90,
    repeat: { kind: 'none', interval: 1, days: [], nth: '1', end: 'never', until: '', count: 10 },
    visibility: 'rudel',
    rudel_ids: rudel ? [rudel] : [],
    invitee_ids: [],
    responsible_ids: [],
    capacity: '',
    min_participants: '',
    waitlist: true,
    allow_maybe: true,
    participants_visibility: 'all',
  };
  return (
    <Screen testID="event-new">
      <Title>Termin anlegen</Title>
      {error ? <Muted testID="ev-error">{error}</Muted> : null}
      <EventForm
        initial={initial}
        submitLabel="Anlegen"
        onCancel={() => router.replace('/')}
        onSubmit={(v) =>
          runOnline(auth, 'event.create', { id: uuid7(), ...toFields(v) })
            .then(() => router.replace('/'))
            .catch((e) => setError(errorText(e)))
        }
      />
    </Screen>
  );
}
