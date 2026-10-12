/** Suche über den Server (pg_search, Rechte per RLS; SPEC-v2 § 6). Braucht eine Verbindung. */
import { useStatus } from '@powersync/react';
import { useEffect, useState } from 'react';
import { TextInput } from 'react-native';

import { useSession } from '../src/session';
import { Body, Card, Muted, Screen, Title } from '../src/ui/kit';
import { useTheme } from '../src/ui/theme';

interface Hit {
  type: 'event' | 'message';
  id: string;
  title: string;
  snippet: string;
}

export default function Search() {
  const t = useTheme();
  const { auth } = useSession();
  const status = useStatus();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (q.trim().length < 2) {
      setHits([]);
      return;
    }
    const id = setTimeout(() => {
      auth
        .apiGet<{ hits: Hit[] }>(`/api/v1/search?q=${encodeURIComponent(q)}`)
        .then((r) => {
          setHits(r.hits);
          setError(null);
        })
        .catch(() => setError('Suche nicht erreichbar.'));
    }, 250);
    return () => clearTimeout(id);
  }, [q, auth]);

  return (
    <Screen testID="search">
      <Title>Suche</Title>
      <TextInput
        testID="search-input"
        value={q}
        onChangeText={setQ}
        placeholder="Termine und Nachrichten durchsuchen"
        placeholderTextColor={t.muted}
        autoFocus
        style={{ borderWidth: 1, borderColor: t.border, borderRadius: 10, padding: 12, fontSize: 16, color: t.text, backgroundColor: t.surface }}
      />
      {!status.connected ? <Muted>Die Suche braucht eine Verbindung.</Muted> : null}
      {error ? <Muted>{error}</Muted> : null}
      {hits.map((h) => (
        <Card key={`${h.type}-${h.id}`} testID="search-hit">
          <Muted style={{ fontSize: 12 }}>{h.type === 'event' ? 'Termin' : 'Nachricht'}</Muted>
          <Body style={{ fontWeight: '700' }}>{h.title}</Body>
          {h.snippet ? <Muted>{h.snippet}</Muted> : null}
        </Card>
      ))}
    </Screen>
  );
}
