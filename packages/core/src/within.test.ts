import { describe, expect, it } from 'vitest';

import { within } from './within';

describe('within', () => {
  it('gibt die Antwort weiter, auch einen Fehler', async () => {
    expect(await within(Promise.resolve('da'), 1000, 'zu spät')).toBe('da');
    await expect(within(Promise.reject(new Error('kaputt')), 1000, null)).rejects.toThrow('kaputt');
  });

  it('wartet höchstens die Frist', async () => {
    expect(await within(new Promise<string>(() => undefined), 10, 'zu spät')).toBe('zu spät');
  });
});
