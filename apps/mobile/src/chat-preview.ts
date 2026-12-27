/** Letzte Nachricht einer Unterhaltung in einer Zeile, gleich in der Chat-Liste und bei den Gruppen. */
import { attachmentPreview, type Locale, markdownToPlain, systemMessageText } from '@clubforge/core';

import type { useI18n } from './i18n';

export interface LastMessage {
  last_at: string | null;
  last_body: string | null;
  last_system_type: string | null;
  last_deleted_at: string | null;
  last_author_id: string | null;
  last_author: string | null;
  last_blocked: number;
  last_attachment_kinds: string | null;
}

/** `named`: aus, wo der Name schon im Titel steht (Direktnachricht zu zweit); eigene heißen immer „Du: …“. */
export function lastMessageLine(m: LastMessage, me: string, tr: ReturnType<typeof useI18n>['t'], locale: Locale, named = true): string {
  if (!m.last_at) return tr('chat.preview.none');
  const mine = m.last_author_id === me;
  const text = m.last_deleted_at
    ? tr('chat.preview.deleted')
    : m.last_body?.trim()
      ? m.last_system_type
        ? m.last_body
        : markdownToPlain(m.last_body, { chat: true })
      : (attachmentPreview(m.last_attachment_kinds, locale) ?? m.last_body ?? '');
  if (m.last_system_type) return systemMessageText(m.last_system_type, text, mine ? 'Du' : m.last_author, locale);
  if (m.last_blocked && !m.last_deleted_at) return tr('content.blockedMessage');
  return mine ? `${tr('chat.preview.you')}: ${text}` : named ? `${m.last_author ?? ''}: ${text}` : text;
}
