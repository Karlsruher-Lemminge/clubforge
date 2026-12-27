import { describe, expect, it } from 'vitest';

import { canDragReply, isReplyDrag, isChatRowSwipe, muteToggle, REPLY_AT, replyCommits, replyShift, rowOffset, rowStaysOpen, undoMillis } from './chat-gestures';

describe('Chatzeile wischen', () => {
  it('lässt Tippen und Scrollen in Ruhe', () => {
    expect(isChatRowSwipe(-5, 0, false)).toBe(false);
    expect(isChatRowSwipe(-12, 10, false)).toBe(false);
    expect(isChatRowSwipe(-12, 3, false)).toBe(true);
  });

  it('geht nach rechts nur, wenn die Zeile offen ist', () => {
    expect(isChatRowSwipe(20, 0, false)).toBe(false);
    expect(isChatRowSwipe(20, 0, true)).toBe(true);
  });

  it('bleibt zwischen geschlossen und ganz offen', () => {
    expect(rowOffset(0, -50, 176)).toBe(-50);
    expect(rowOffset(0, -500, 176)).toBe(-176);
    expect(rowOffset(-176, 500, 176)).toBe(0);
  });

  it('bleibt offen bei genug Weg oder Schwung nach links', () => {
    expect(rowStaysOpen(0, -80, 0, 176)).toBe(true);
    expect(rowStaysOpen(0, -40, 0, 176)).toBe(false);
    expect(rowStaysOpen(0, -20, -0.8, 176)).toBe(true);
    expect(rowStaysOpen(-176, 20, 0, 176)).toBe(true);
    expect(rowStaysOpen(-176, 20, 0.8, 176)).toBe(false);
  });

  it('schaltet stumm und zurück auf den Standard', () => {
    expect(muteToggle(null)).toBe('muted');
    expect(muteToggle('mentions')).toBe('muted');
    expect(muteToggle('muted')).toBeNull();
  });

  it('lässt „Rückgängig“ mit Screenreader länger stehen', () => {
    expect(undoMillis(false)).toBe(5000);
    expect(undoMillis(true)).toBeGreaterThan(5000);
  });
});

describe('Nachricht zum Antworten ziehen', () => {
  it('beginnt nur deutlich nach rechts', () => {
    expect(isReplyDrag(12, 3)).toBe(true);
    expect(isReplyDrag(12, 10)).toBe(false);
    expect(isReplyDrag(-30, 0)).toBe(false);
    expect(isReplyDrag(6, 0)).toBe(false);
  });

  it('folgt bis zur Schwelle dem Finger, danach zäh und begrenzt', () => {
    expect(replyShift(-10)).toBe(0);
    expect(replyShift(40)).toBe(40);
    expect(replyShift(REPLY_AT + 10)).toBe(REPLY_AT + 3);
    expect(replyShift(1000)).toBe(84);
  });

  it('antwortet ab der Schwelle, nicht nach dem Zurückziehen', () => {
    expect(replyCommits(REPLY_AT, 0)).toBe(true);
    expect(replyCommits(REPLY_AT - 1, 2)).toBe(false);
    expect(replyCommits(80, -0.5)).toBe(false);
  });

  it('nur wo Antworten möglich ist', () => {
    const m = { system_type: null, deleted_at: null, moderation_state: 'visible' };
    expect(canDragReply(m, true)).toBe(true);
    expect(canDragReply(m, false)).toBe(false);
    expect(canDragReply({ ...m, system_type: 'ttl_changed' }, true)).toBe(false);
    expect(canDragReply({ ...m, deleted_at: '2026-01-01T00:00:00.000Z' }, true)).toBe(false);
    for (const moderation_state of ['under_review', 'hidden', 'removed']) expect(canDragReply({ ...m, moderation_state }, true)).toBe(false);
  });
});
