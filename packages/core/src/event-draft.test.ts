import { describe, expect, it } from 'vitest';

import { clearEventDraft, EVENT_DRAFT_DAYS, loadEventDraft, saveEventDraft } from './event-draft';
import { testDb } from './test-db';

const INITIAL = { title: '', date: '2027-01-10', waitlist: true, video: '' as string | undefined };
const TODAY = '2027-01-08';

describe('Entwurf eines neuen Termins', () => {
  it('kommt mit derselben ID wieder und ist nach dem Löschen weg', async () => {
    const { db } = testDb();
    expect(await loadEventDraft(db, INITIAL, TODAY)).toBeNull();
    await saveEventDraft(db, 'e1', { title: 'Lauf', date: '2027-01-12' });
    await saveEventDraft(db, 'e1', { title: 'Lauftreff', date: '2027-01-12' });
    expect(await loadEventDraft(db, INITIAL, TODAY)).toMatchObject({ id: 'e1', values: { title: 'Lauftreff', date: '2027-01-12', waitlist: true } });
    await clearEventDraft(db);
    expect(await loadEventDraft(db, INITIAL, TODAY)).toBeNull();
  });

  it('nimmt statt eines vergangenen Tages die Vorgabe und lässt das Video ohne Server-Unterstützung weg', async () => {
    const { db } = testDb();
    await saveEventDraft(db, 'e1', { title: 'Lauf', date: '2027-01-07', video: 'https://meet.example.org/a' });
    const got = await loadEventDraft(db, { ...INITIAL, video: undefined }, TODAY);
    expect(got?.values.date).toBe('2027-01-10');
    expect(got?.values).not.toHaveProperty('video');
  });

  it('löscht abgelaufene und unlesbare Entwürfe', async () => {
    const { db, all } = testDb();
    await saveEventDraft(db, 'e1', { title: 'Lauf' });
    expect(await loadEventDraft(db, INITIAL, TODAY, Date.now() + (EVENT_DRAFT_DAYS + 1) * 86_400_000)).toBeNull();
    expect(all('SELECT id FROM draft')).toEqual([]);
    await db.writeTransaction((w) => w.execute("INSERT INTO draft (id, body, updated_at) VALUES ('event-new', 'kaputt', ?)", [new Date().toISOString()]));
    expect(await loadEventDraft(db, INITIAL, TODAY)).toBeNull();
    expect(all('SELECT id FROM draft')).toEqual([]);
  });
});
