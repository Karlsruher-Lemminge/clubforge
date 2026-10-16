/** Suche über den Server (pg_search, Rechte per RLS; SPEC-v2 § 6). Braucht eine Verbindung. */
import { useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../src/club-config';
import { useSession } from '../src/session';
import { CalendarDays, MessageCircle, Newspaper } from '../src/ui/icons';
import { EmptyState, Group, ListRow, Loading, Screen, ScreenHeader, TextField } from '../src/ui/kit';

interface Hit {
  type: 'event' | 'message' | 'news';
  id: string;
  title: string;
  snippet: string;
}

export default function Search() {
  const { auth } = useSession();
  const terms = useAllTerms();
  const status = useStatus();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      setSearching(false);
      return;
    }
    // Bis die Antwort da ist „Suche läuft“, nicht schon „Nichts gefunden“; veraltete Antworten verwerfen
    let live = true;
    setSearching(true);
    const id = setTimeout(() => {
      auth
        .apiGet<{ hits: Hit[] }>(`/api/v1/search?q=${encodeURIComponent(q)}`)
        .then((r) => {
          if (!live) return;
          setHits(r.hits);
          setError(null);
        })
        .catch(() => live && setError('Die Suche ist gerade nicht erreichbar. Bitte versuche es gleich noch einmal.'))
        .finally(() => live && setSearching(false));
    }, 250);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [q, auth]);

  return (
    <Screen testID="search">
      <ScreenHeader title="Suche" />
      <TextField
        testID="search-input"
        label="Suchbegriff"
        value={q}
        onChangeText={setQ}
        placeholder={`${terms.event.other} und Nachrichten durchsuchen`}
        autoFocus
        help={!status.connected ? 'Die Suche braucht eine Verbindung.' : undefined}
        error={error}
      />
      {q.trim().length >= 2 && searching && !hits.length ? <Loading label="Suche läuft …" /> : null}
      {q.trim().length >= 2 && !searching && hits.length === 0 && !error && status.connected ? <EmptyState>Nichts gefunden. Probier einen anderen Begriff.</EmptyState> : null}
      {hits.length ? (
        <View style={{ maxWidth: 720 }}>
          <Group>
            {hits.map((h) => (
              <ListRow
                key={`${h.type}-${h.id}`}
                testID="search-hit"
                icon={h.type === 'event' ? CalendarDays : h.type === 'news' ? Newspaper : MessageCircle}
                title={h.title}
                subtitle={h.snippet || (h.type === 'event' ? terms.event.one : h.type === 'news' ? 'Neuigkeit' : 'Nachricht')}
                onPress={h.type === 'news' ? () => router.push(`/neuigkeiten/${h.id}`) : undefined}
              />
            ))}
          </Group>
        </View>
      ) : null}
    </Screen>
  );
}
