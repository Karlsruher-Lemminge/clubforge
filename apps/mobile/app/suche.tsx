/** Suche über den Server (pg_search, Rechte per RLS; SPEC-v2 § 6). Braucht eine Verbindung. */
import { useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../src/club-config';
import { useI18n } from '../src/i18n';
import { useSession } from '../src/session';
import { CalendarDays, MessageCircle, Newspaper } from '../src/ui/icons';
import { EmptyState, Group, ListRow, Loading, Screen, ScreenHeader, TextField } from '../src/ui/kit';

interface Hit {
  type: 'event' | 'message' | 'news';
  id: string;
  title: string;
  snippet: string;
}

function hitKind(h: Hit, news: string, message: string, event: string): string {
  if (h.snippet) return h.snippet;
  if (h.type === 'event') return event;
  if (h.type === 'news') return news;
  return message;
}

export default function Search() {
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const terms = useAllTerms();
  const status = useStatus();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [failed, setFailed] = useState(false);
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
          setFailed(false);
        })
        .catch(() => live && setFailed(true))
        .finally(() => live && setSearching(false));
    }, 250);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [q, auth]);

  return (
    <Screen testID="search">
      <ScreenHeader title={tr('nav.search')} />
      <TextField
        testID="search-input"
        label={tr('search.term')}
        value={q}
        onChangeText={setQ}
        placeholder={tr('search.placeholder', { events: terms.event.other })}
        autoFocus
        help={!status.connected ? tr('search.needsConnection') : undefined}
        error={failed ? tr('search.unavailable') : undefined}
      />
      {q.trim().length >= 2 && searching && !hits.length ? <Loading label={tr('search.running')} /> : null}
      {q.trim().length >= 2 && !searching && hits.length === 0 && !failed && status.connected ? <EmptyState>{tr('search.empty')}</EmptyState> : null}
      {hits.length ? (
        <View style={{ maxWidth: 720 }}>
          <Group>
            {hits.map((h) => (
              <ListRow
                key={`${h.type}-${h.id}`}
                testID="search-hit"
                icon={h.type === 'event' ? CalendarDays : h.type === 'news' ? Newspaper : MessageCircle}
                title={h.title}
                subtitle={hitKind(h, tr('search.news'), tr('search.message'), terms.event.one)}
                onPress={h.type === 'news' ? () => router.push(`/neuigkeiten/${h.id}`) : undefined}
              />
            ))}
          </Group>
        </View>
      ) : null}
    </Screen>
  );
}
