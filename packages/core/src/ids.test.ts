import { describe, expect, it } from 'vitest';

import { attendanceId, dmId, eventChatId, guestId, ridePassengerId } from './commands';
import { rideChatId } from './rides';
import { stableId } from './ids';

// Erwartete Werte stammen aus server/clubforge/ids.py (stable) und chats.py (dm_id, event_chat_id, ride_chat_id), siehe
// test_chats.py und test_rides.py: ändert sich eine
// Seite, muss die andere folgen (AGENTS.md, „IDs und Zeit“).
const A = '0a000000-0000-4000-8000-000000000001';
const B = '0b000000-0000-4000-8000-000000000002';

describe('deterministische IDs wie auf dem Server', () => {
  it('Einzelunterhaltung ist unabhängig von der Reihenfolge', () => {
    expect(dmId(A, B)).toBe('5297bb73-8a45-5df1-ab94-564ec14aba2a');
    expect(dmId(B, A)).toBe(dmId(A, B));
  });
  it('Event-Chat', () => expect(eventChatId(A)).toBe('2f8dbdff-6703-53c4-9a44-d38aa3cb3023'));
  it('Fahrt-Chat und Mitfahrende', () => {
    expect(rideChatId(A)).toBe('7178c206-0968-5060-bb58-dbd70b6fda67');
    expect(ridePassengerId(A, B)).toBe('51fe6835-d073-5016-8562-418e4d4e6b6a');
  });
  it('Gast einer Zusage (test_guests.py)', () => expect(guestId(A, B, 1)).toBe('97022995-5657-5c88-9e8e-0e1a8f7a464d'));
  it('Anwesenheit (test_attendance.py)', () => expect(attendanceId(A, B)).toBe('69e33baf-df65-51dd-9afb-5bef3c5a5366'));
  it('Lesestand und Blockade', () => {
    expect(stableId('conversation_participant', A, B)).toBe('c7e9f13c-c902-55e6-a176-c6c8be3d2d6c');
    expect(stableId('member_block', A, B)).toBe('f2c5166f-80e6-58e8-8451-32c1bf63b8a8');
  });
});
