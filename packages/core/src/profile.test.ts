import { describe, expect, it } from 'vitest';

import { profileValue } from './commands';
import { avatarColor, DEFAULT_PROFILE_FIELDS, formatAddress, formatBirthday, isOwn, mergeFields, type OwnField, ownKey, ownText, validateField, validateOwn } from './profile';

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
    expect(validateField('instagram', '@mia.fiktiv')).toBeNull();
    expect(validateField('instagram', 'https://www.instagram.com/mia.fiktiv/?hl=de')).toBeNull();
    expect(validateField('instagram', 'zwei worte')).not.toBeNull();
  });
  it('Adresse: Straße, PLZ und Ort sind Pflicht, das Land nicht', () => {
    const home = { street: ' Musterweg 1 ', zip: '12345', city: 'Musterstadt', country: ' ' };
    expect(validateField('address', home)).toBeNull();
    expect(validateField('address', { ...home, zip: ' ' })?.key).toBe('profile.fieldError.address');
    expect(validateField('address', '')?.key).toBe('profile.fieldError.address');
    expect(validateField('address', { ...home, city: 'x'.repeat(101) })?.key).toBe('profile.fieldError.addressLong');
    const saved = { street: 'Musterweg 1', zip: '12345', city: 'Musterstadt' };
    expect(profileValue('address', home)).toEqual(saved);
    expect(formatAddress({ ...saved, country: 'Österreich' })).toBe('Musterweg 1\n12345 Musterstadt\nÖsterreich');
    expect(formatAddress(saved, ', ')).toBe('Musterweg 1, 12345 Musterstadt');
    expect(formatAddress(undefined)).toBe('');
    expect(DEFAULT_PROFILE_FIELDS).not.toContain('address');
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
    expect(formatBirthday({ day: 3, month: 4, day_month_only: true })).toBe('3. April');
    expect(formatBirthday({ day: 29, month: 2, day_month_only: true })).toBe('29. Februar');
    expect(formatBirthday({ day: 3, month: 4, year: 1990, day_month_only: false })).toBe('3. April 1990');
  });
  it('Farbe aus der ID ist stabil und stammt aus der Palette', () => {
    const id = '0a000000-0000-4000-8000-000000000001';
    expect(avatarColor(id)).toBe(avatarColor(id));
    expect(avatarColor(id, '#123456')).toBe('#123456');
    expect(avatarColor(null)).toMatch(/^#[0-9a-f]{6}$/);
  });
});

describe('Eigene Felder des Vereins', () => {
  const own = (more: Partial<OwnField>): OwnField => ({ id: 'a', label: 'A', kind: 'text', ...more });
  it('prüft nach Art', () => {
    expect(validateOwn(own({}), ' x ')).toBeNull();
    expect(validateOwn(own({}), ' ')?.key).toBe('profile.fieldError.own');
    expect(validateOwn(own({}), 'x'.repeat(201))?.key).toBe('profile.fieldError.own');
    expect(validateOwn(own({ kind: 'select', options: ['Silber'] }), 'Silber')).toBeNull();
    expect(validateOwn(own({ kind: 'select', options: ['Silber'] }), 'Gold')?.key).toBe('profile.fieldError.choose');
    expect(validateOwn(own({ kind: 'date' }), '')?.key).toBe('profile.fieldError.date');
  });
  it('zeigt auch, was nicht mehr zur Definition passt', () => {
    const fmt = (d: string) => `am ${d}`;
    expect(ownText(own({ kind: 'date' }), '2027-06-30', fmt)).toBe('am 2027-06-30');
    expect(ownText(own({ kind: 'date' }), 'früher Text', fmt)).toBe('früher Text');
    expect(ownText(own({ kind: 'select', options: [] }), 'Bronze', fmt)).toBe('Bronze');
    expect(ownText(own({}), ['x'], fmt)).toBe('');
    expect(isOwn('phone')).toBe(false);
    expect(isOwn(ownKey({ id: 'a' }))).toBe(true);
  });
});
