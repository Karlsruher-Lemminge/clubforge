import { describe, expect, it } from 'vitest';

import { fmtTerms, groupTerms } from '../terms';
import { catalogLeaves, pickLocale, translate } from './index';

describe('translate', () => {
  it('deutsch und englisch haben dieselben Blätter', () => {
    expect(catalogLeaves('en')).toEqual(catalogLeaves('de'));
  });

  it('setzt Platzhalter ohne Punkt ein und lässt punktierte stehen', () => {
    expect(translate('de', 'nav.sending', { count: 3 })).toBe('sendet 3');
    expect(translate('en', 'errors.capacity_full', { eventNom: 'The event' })).toBe('The event is full.');
    expect(translate('de', 'errors.maybe_not_allowed', { eventAcc: 'diesen Termin' })).toBe(
      '„Vielleicht“ ist für diesen Termin nicht möglich.',
    );
    const kept = translate('de', 'common.save');
    expect(kept).toBe('Speichern');
    expect(translate('en', 'errors.waitlist', { eventNom: 'The event', pos: 2 })).toBe(
      'The event is full – you are on the waitlist (place 2).',
    );
    expect(translate('de', 'errors.capacity_full', { eventNom: 'Der Termin' })).toBe('Der Termin ist leider voll.');
  });

  it('{^name} macht den ersten Buchstaben groß und bleibt ohne Wert für fmtTerms stehen', () => {
    expect(translate('en', 'rudel.compoundAdmins', { compound: 'group' })).toBe('Group admins');
    expect(translate('en', 'calendar.isCancelled', { theNom: 'the event' })).toBe('The event is cancelled');
    expect(translate('en', 'notify.group.group')).toBe('{^one}');
    expect(fmtTerms(translate('en', 'notify.group.group'), groupTerms('group', 'groups', undefined, undefined, 'en'))).toBe('Group');
  });

  it('Mehrzahl über count, ohne count die Mehrzahl', () => {
    expect(translate('de', 'common.items', { count: 1 })).toBe('1 Eintrag');
    expect(translate('en', 'common.items', { count: 2 })).toBe('2 items');
    expect(translate('en', 'common.items')).toBe('{count} items');
  });

  it('fehlender Schlüssel: fallback, sonst die andere Sprache, sonst der Schlüssel', () => {
    expect(translate('en', 'common.nope', undefined, 'Fallback')).toBe('Fallback');
    expect(translate('en', 'common.nope')).toBe('common.nope');
    expect(translate('de', 'nav.calendar')).toBe('Kalender');
    expect(translate('en', 'common.starting')).toBe('Starting …');
  });

  it('pickLocale', () => {
    expect(pickLocale('en-US')).toBe('en');
    expect(pickLocale('de-DE')).toBe('de');
    expect(pickLocale('fr-FR')).toBe('de');
    expect(pickLocale('')).toBe('de');
    expect(pickLocale('*', 'en')).toBe('en');
    expect(pickLocale(null)).toBe('de');
  });
});
