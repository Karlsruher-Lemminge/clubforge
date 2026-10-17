import { describe, expect, it } from 'vitest';

import { avatarColor, formatBirthday, mergeFields, validateField } from './profile';

describe('Profilfelder zusammenführen', () => {
  it('Felder für alle Mitglieder plus die aus jedem gemeinsamen Rudel', () => {
    const merged = mergeFields('{"phone":"+49 170 5550101"}', ['{"strava":"https://www.strava.com/athletes/1"}', '{"strava":"https://www.strava.com/athletes/1"}', null]);
    expect(merged).toEqual({ phone: '+49 170 5550101', strava: 'https://www.strava.com/athletes/1' });
  });
  it('ohne Daten oder bei kaputtem JSON leer', () => {
    expect(mergeFields(null, [])).toEqual({});
    expect(mergeFields('{kaputt', ['[1]'])).toEqual({});
  });
});

describe('Prüfung wie auf dem Server', () => {
  it('Telefon', () => {
    expect(validateField('phone', '+49 170 5550101')).toBeNull();
    expect(validateField('phone', 'abc')?.key).toBe('profile.fieldError.phone');
    expect(validateField('about', 'x'.repeat(501))).toEqual({ key: 'profile.fieldError.about', vars: { max: 500 } });
    expect(validateField('phone', '12')).not.toBeNull();
  });
  it('E-Mail, Strava, Instagram', () => {
    expect(validateField('contact_email', 'a@example.org')).toBeNull();
    expect(validateField('contact_email', 'a@b')).not.toBeNull();
    expect(validateField('strava', 'strava.com/athletes/42')).toBeNull();
    expect(validateField('strava', 'https://example.org/athletes/42')).not.toBeNull();
    expect(validateField('instagram', '@lemming.fiktiv')).toBeNull();
    expect(validateField('instagram', 'https://www.instagram.com/lemming.fiktiv/?hl=de')).toBeNull();
    expect(validateField('instagram', 'zwei worte')).not.toBeNull();
  });
  it('Über mich höchstens 500 Zeichen', () => {
    expect(validateField('about', 'x'.repeat(500))).toBeNull();
    expect(validateField('about', 'x'.repeat(501))).not.toBeNull();
  });
  it('Geburtstag: Schalttag nur ohne Jahr oder in Schaltjahren', () => {
    expect(validateField('birthday', { day: 29, month: 2, day_month_only: true })).toBeNull();
    expect(validateField('birthday', { day: 29, month: 2, year: 2001, day_month_only: false })).not.toBeNull();
    expect(validateField('birthday', { day: 31, month: 4, day_month_only: true })).not.toBeNull();
  });
  it('Disziplinen nur aus der Liste', () => {
    const club = [
      { id: 'rad', label: 'Radsport' },
      { id: 'laufen', label: 'Laufen' },
    ];
    expect(validateField('disciplines', ['rad', 'laufen'], club)).toBeNull();
    expect(validateField('disciplines', ['quidditch'], club)).not.toBeNull();
    expect(validateField('disciplines', [], club)).not.toBeNull();
    expect(validateField('disciplines', ['rad'])).not.toBeNull(); // ohne Sportarten des Vereins
  });
});

describe('Anzeige', () => {
  it('Geburtstag zeigt das Jahr nur, wenn es freigegeben ist', () => {
    expect(formatBirthday({ day: 3, month: 4, day_month_only: true })).toBe('3.4.');
    expect(formatBirthday({ day: 3, month: 4, year: 1990, day_month_only: false })).toBe('3.4.1990');
  });
  it('Farbe aus der ID ist stabil und stammt aus der Palette', () => {
    const id = '0a000000-0000-4000-8000-000000000001';
    expect(avatarColor(id)).toBe(avatarColor(id));
    expect(avatarColor(id, '#123456')).toBe('#123456');
    expect(avatarColor(null)).toMatch(/^#[0-9a-f]{6}$/);
  });
});
