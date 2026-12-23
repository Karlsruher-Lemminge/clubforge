/** Merker zum verworfenen Fehlerbericht (`apps/mobile/src/lost.ts`). Steht hier, weil apps/mobile keine eigenen Vitest-Läufe hat. */
import { expect, it } from 'vitest';

interface Lost {
  setReportDraft(on: boolean): void;
  noteReportDropped(member: string): void;
  reportDropped(member: string): boolean;
  forgetReportDropped(member: string): void;
}
// Pfad als Wert: Der Typecheck von core soll die App nicht einlesen
const path = new URL('../../../apps/mobile/src/lost.ts', import.meta.url).pathname;

it('den verworfenen Bericht erfährt nur, wer danach angemeldet war, und nur einmal', async () => {
  const lost = (await import(/* @vite-ignore */ path)) as Lost;
  lost.noteReportDropped('B');
  expect(lost.reportDropped('B')).toBe(false); // nichts angefangen

  lost.setReportDraft(true);
  lost.noteReportDropped('B');
  expect(lost.reportDropped('C')).toBe(false);
  lost.forgetReportDropped('C');
  expect(lost.reportDropped('B')).toBe(true);
  lost.forgetReportDropped('B');
  expect(lost.reportDropped('B')).toBe(false);
});
