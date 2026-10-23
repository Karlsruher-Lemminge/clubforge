/**
 * „Häufig“ beim neuen Chat: Personen, mit denen ich am meisten direkt schreibe. Gerechnet wird nur lokal über die
 * Direktnachrichten auf dem Gerät (`conversation.kind = 'dm'`, `participant_ids`); gezählt werden in jeder gemeinsamen
 * Unterhaltung nur die Nachrichten von mir und der anderen Person, damit eine große Runde nicht alle gleich hoch hebt.
 * Was außerhalb des Sync-Fensters liegt, zählt nicht mit; für eine Reihenfolge reicht das.
 */
import { useQuery } from '@powersync/react';
import { useMemo } from 'react';

import { useMe } from './session';

/** Eine Zeile je Person und gemeinsamer Direktunterhaltung; ?1 = ich. */
const Q_DM_PEERS = `
  SELECT m.id, m.display_name, m.avatar_color,
         (SELECT count(*) FROM member_block b WHERE b.member_id = ?1 AND b.blocked_member_id = m.id) AS blocked,
         c.id AS conversation_id, c.subject, json_array_length(c.participant_ids) AS people,
         coalesce(c.last_message_at, c.created_at) AS last_at,
         (SELECT count(*) FROM message x WHERE x.conversation_id = c.id AND x.deleted_at IS NULL AND x.system_type IS NULL
            AND x.author_id IN (?1, m.id)) AS msgs
  FROM conversation c, json_each(c.participant_ids) j
  JOIN member m ON m.id = j.value
  WHERE c.kind = 'dm' AND j.value <> ?1 AND m.status = 'active'
    AND EXISTS (SELECT 1 FROM json_each(c.participant_ids) k WHERE k.value = ?1)`;

interface PeerRow {
  id: string;
  display_name: string;
  avatar_color: string | null;
  blocked: number;
  conversation_id: string;
  subject: string | null;
  people: number;
  last_at: string | null;
  msgs: number;
}

export interface FrequentContact {
  id: string;
  display_name: string;
  avatar_color: string | null;
  blocked: boolean;
  /** Nachrichten von mir und der Person in gemeinsamen Direktunterhaltungen */
  messages: number;
  lastAt: string | null;
  /** Es gibt schon die Einzelunterhaltung; „Chat öffnen“ führt in den bisherigen Verlauf. */
  direct: boolean;
  /** Jüngste gemeinsame Unterhaltung mit mehreren: ihr Titel (null = ohne Titel); fehlt, wenn es nur die direkte gibt. */
  via?: { subject: string | null };
}

/** Alle Personen mit gemeinsamer Direktunterhaltung, die häufigsten zuerst (bei Gleichstand die jüngste Aktivität). */
export function useFrequentContacts(): { data: FrequentContact[]; isLoading: boolean } {
  const me = useMe();
  const { data, isLoading } = useQuery<PeerRow>(Q_DM_PEERS, [me]);
  const contacts = useMemo(() => {
    const by = new Map<string, FrequentContact & { viaAt: string }>();
    for (const r of data) {
      const c = by.get(r.id) ?? { id: r.id, display_name: r.display_name, avatar_color: r.avatar_color, blocked: r.blocked > 0, messages: 0, lastAt: null, direct: false, viaAt: '' };
      c.messages += r.msgs;
      if (r.last_at && (!c.lastAt || r.last_at > c.lastAt)) c.lastAt = r.last_at;
      if (r.people === 2) c.direct = true;
      else if ((r.last_at ?? '') >= c.viaAt) {
        c.via = { subject: r.subject };
        c.viaAt = r.last_at ?? '';
      }
      by.set(r.id, c);
    }
    return [...by.values()]
      .map(({ viaAt: _v, ...c }) => c)
      .sort((a, b) => b.messages - a.messages || (b.lastAt ?? '').localeCompare(a.lastAt ?? '') || a.display_name.localeCompare(b.display_name));
  }, [data]);
  return { data: contacts, isLoading };
}
