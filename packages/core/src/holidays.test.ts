import { describe, expect, it } from 'vitest';

import { easterSunday, type Holiday, HOLIDAY_REGIONS, holidayLookup, type HolidayRegion, publicHolidays } from './holidays';

const NATIONWIDE: Holiday[] = ['new_year', 'good_friday', 'easter_monday', 'labour_day', 'ascension', 'whit_monday', 'german_unity', 'christmas', 'boxing_day'];
/** Was 2026 je Land zu den neun bundesweiten Tagen dazukommt */
const EXTRA_2026: Record<HolidayRegion, Partial<Record<Holiday, string>>> = {
  'DE-BW': { epiphany: '2026-01-06', corpus_christi: '2026-06-04', all_saints: '2026-11-01' },
  'DE-BY': { epiphany: '2026-01-06', corpus_christi: '2026-06-04', all_saints: '2026-11-01' },
  'DE-BE': { womens_day: '2026-03-08' },
  'DE-BB': { easter_sunday: '2026-04-05', whit_sunday: '2026-05-24', reformation: '2026-10-31' },
  'DE-HB': { reformation: '2026-10-31' },
  'DE-HH': { reformation: '2026-10-31' },
  'DE-HE': { corpus_christi: '2026-06-04' },
  'DE-MV': { womens_day: '2026-03-08', reformation: '2026-10-31' },
  'DE-NI': { reformation: '2026-10-31' },
  'DE-NW': { corpus_christi: '2026-06-04', all_saints: '2026-11-01' },
  'DE-RP': { corpus_christi: '2026-06-04', all_saints: '2026-11-01' },
  'DE-SL': { corpus_christi: '2026-06-04', assumption: '2026-08-15', all_saints: '2026-11-01' },
  'DE-SN': { reformation: '2026-10-31', repentance: '2026-11-18' },
  'DE-ST': { epiphany: '2026-01-06', reformation: '2026-10-31' },
  'DE-SH': { reformation: '2026-10-31' },
  'DE-TH': { childrens_day: '2026-09-20', reformation: '2026-10-31' },
};

const flat = (year: number, region: HolidayRegion, local?: string[]) => Object.fromEntries([...publicHolidays(year, region, local)].flatMap(([day, keys]) => keys.map((k) => [k, day])));

describe('Feiertage', () => {
  it('Ostersonntag, auch die Grenzfälle 22. März und 25. April', () => {
    const known = ['1818-03-22', '1943-04-25', '2000-04-23', '2008-03-23', '2011-04-24', '2019-04-21', '2024-03-31', '2025-04-20', '2026-04-05', '2027-03-28', '2028-04-16', '2030-04-21', '2038-04-25'];
    expect(known.map((d) => easterSunday(Number(d.slice(0, 4))))).toEqual(known);
  });

  it('bundesweite Tage 2024 bis 2027', () => {
    const days: Record<number, string[]> = {
      2024: ['01-01', '03-29', '04-01', '05-01', '05-09', '05-20', '10-03', '12-25', '12-26'],
      2025: ['01-01', '04-18', '04-21', '05-01', '05-29', '06-09', '10-03', '12-25', '12-26'],
      2026: ['01-01', '04-03', '04-06', '05-01', '05-14', '05-25', '10-03', '12-25', '12-26'],
      2027: ['01-01', '03-26', '03-29', '05-01', '05-06', '05-17', '10-03', '12-25', '12-26'],
    };
    for (const [year, list] of Object.entries(days))
      for (const region of HOLIDAY_REGIONS) {
        const got = flat(Number(year), region);
        expect(NATIONWIDE.map((k) => got[k])).toEqual(list.map((d) => `${year}-${d}`));
      }
  });

  it.each(HOLIDAY_REGIONS)('%s 2026: genau diese Tage', (region) => {
    const { new_year, good_friday, easter_monday, labour_day, ascension, whit_monday, german_unity, christmas, boxing_day, ...extra } = flat(2026, region);
    expect([new_year, good_friday, easter_monday, labour_day, ascension, whit_monday, german_unity, christmas, boxing_day]).not.toContain(undefined);
    expect(extra).toEqual(EXTRA_2026[region]);
  });

  it('Buß- und Bettag in Sachsen: Mittwoch vor dem 23. November', () => {
    const known = ['2022-11-16', '2023-11-22', '2024-11-20', '2025-11-19', '2026-11-18', '2027-11-17', '2028-11-22'];
    expect(known.map((d) => flat(Number(d.slice(0, 4)), 'DE-SN').repentance)).toEqual(known);
  });

  it('Einführung und einmalige Tage', () => {
    expect([2018, 2019].map((y) => flat(y, 'DE-BE').womens_day)).toEqual([undefined, '2019-03-08']);
    expect([2022, 2023].map((y) => flat(y, 'DE-MV').womens_day)).toEqual([undefined, '2023-03-08']);
    expect([2018, 2019].map((y) => flat(y, 'DE-TH').childrens_day)).toEqual([undefined, '2019-09-20']);
    expect([2016, 2017, 2018].map((y) => flat(y, 'DE-NI').reformation)).toEqual([undefined, '2017-10-31', '2018-10-31']);
    expect(HOLIDAY_REGIONS.every((r) => flat(2017, r).reformation === '2017-10-31')).toBe(true);
    expect([2024, 2025, 2026].map((y) => flat(y, 'DE-BE').liberation_day)).toEqual([undefined, '2025-05-08', undefined]);
    expect(flat(2025, 'DE-BB').liberation_day).toBeUndefined();
    expect(flat(2028, 'DE-BE').uprising_1953).toBe('2028-06-17');
  });

  it('nur in Teilen des Landes: erst, wenn der Verein es wählt, und nur dort, wo es das gibt', () => {
    expect(flat(2026, 'DE-BY', ['assumption', 'peace_festival'])).toMatchObject({ assumption: '2026-08-15', peace_festival: '2026-08-08' });
    expect(flat(2026, 'DE-SN', ['corpus_christi']).corpus_christi).toBe('2026-06-04');
    expect(flat(2026, 'DE-TH', ['corpus_christi']).corpus_christi).toBe('2026-06-04');
    expect(flat(2026, 'DE-NI', ['corpus_christi', 'assumption'])).toEqual(flat(2026, 'DE-NI'));
  });

  it('zwei Feiertage an einem Tag', () => {
    expect(publicHolidays(2008, 'DE-NW').get('2008-05-01')).toEqual(['labour_day', 'ascension']);
  });

  it('nachschlagen über den Jahreswechsel, ohne Land nichts', () => {
    const on = holidayLookup('DE-NW');
    expect(['2026-12-25', '2026-12-31', '2027-01-01'].map(on)).toEqual([['christmas'], [], ['new_year']]);
    expect(holidayLookup(null)('2026-12-25')).toEqual([]);
  });
});
