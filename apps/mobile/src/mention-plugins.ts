import { useEffect, useState } from 'react';
import { useConnected } from './connection';
import { useSession } from './session';

interface Answer {
  id: string;
  name: { de: string; en?: string };
}

/**
 * Plugins, die im Kanal auf `@Name` hören, als Vorschläge beim Tippen. Gefragt wird erst beim ersten `@` und nur mit
 * Verbindung: Ohne Vorschlag erkennt der Server den ausgeschriebenen Namen trotzdem.
 */
export function useMentionPlugins(conversationId: string | null, search: string | null, locale: string) {
  const { auth } = useSession();
  const online = useConnected();
  const [known, setKnown] = useState<{ for: string; list: Answer[] } | null>(null);
  const wanted = search !== null && online && conversationId !== null && known?.for !== conversationId;
  useEffect(() => {
    if (!wanted || !conversationId) return;
    let gone = false;
    auth.apiGet<Answer[]>(`/api/v1/conversations/${encodeURIComponent(conversationId)}/plugins`).then(
      (list) => !gone && setKnown({ for: conversationId, list: Array.isArray(list) ? list : [] }),
      () => {}, // älterer Server oder gerade keine Verbindung: beim nächsten `@` noch einmal
    );
    return () => {
      gone = true;
    };
  }, [auth, wanted, conversationId]);
  if (search === null || known?.for !== conversationId) return [];
  return known.list
    .map((p) => ({ id: p.id, display_name: (locale === 'en' && p.name.en) || p.name.de, avatar_color: null, plugin: true as const }))
    .filter((p) => p.display_name.toLowerCase().startsWith(search.toLowerCase()));
}
