import { describe, expect, it } from 'vitest';

import { dmId, eventChatId } from './commands';
import { stableId } from './ids';

// Erwartete Werte stammen aus server/clubforge/ids.py (stable) und chats.py (dm_id, event_chat_id): ändert sich eine
// Seite, muss die andere folgen (AGENTS.md, „IDs und Zeit“).
const A = '0a000000-0000-4000-8000-000000000001';
const B = '0b000000-0000-4000-8000-000000000002';

describe('deterministische IDs wie auf dem Server', () => {
  it('Einzelunterhaltung ist unabhängig von der Reihenfolge', () => {
    expect(dmId(A, B)).toBe('5297bb73-8a45-5df1-ab94-564ec14aba2a');
    expect(dmId(B, A)).toBe(dmId(A, B));
  });
  it('Event-Chat', () => expect(eventChatId(A)).toBe('2f8dbdff-6703-53c4-9a44-d38aa3cb3023'));
  it('Lesestand und Blockade', () => {
    expect(stableId('conversation_participant', A, B)).toBe('c7e9f13c-c902-55e6-a176-c6c8be3d2d6c');
    expect(stableId('member_block', A, B)).toBe('f2c5166f-80e6-58e8-8451-32c1bf63b8a8');
  });
});
