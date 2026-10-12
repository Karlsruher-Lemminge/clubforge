/** Termin oder Serie anlegen (F-EVT-03). Online-only: Die Serie berechnet der Server. */
import { uuid7 } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';

import { errorText, runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { EventForm, type EventValues, toFields } from '../../src/ui/event-form';
import { DetailScreen, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

function tomorrow() {
  const d = new Date(Date.now() + 86_400_000);
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(d);
}

export default function EventNew() {
  const t = useTheme();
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
    <DetailScreen testID="event-new" title="Termin anlegen" back="/">
      {error ? <Text testID="ev-error" style={{ color: t.danger, fontSize: 15 }}>{error}</Text> : null}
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
    </DetailScreen>
  );
}
