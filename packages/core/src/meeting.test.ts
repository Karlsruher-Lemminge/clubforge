import { describe, expect, it } from 'vitest';

import { meetingAndPlace, meetingIsOn, meetingService, meetingText, placeLabel, readInvitation, validMeetingUrl } from './meeting';

const MEET = `Orgatreffen\nDienstag, 5. Januar, 20:00 bis 21:00\nLink zum Videoanruf: https://meet.google.com/abc-defg-hij\nOder wählen Sie: (DE) +49 30 555 0100 PIN: 555 010 010#\nWeitere Einwahlnummern: https://tel.meet/abc-defg-hij?pin=5550100`;
const TEAMS = `Microsoft Teams Benötigen Sie Hilfe?<https://aka.ms/JoinTeamsMeeting?omkt=de-DE>\nJetzt teilnehmen<https://teams.microsoft.com/l/meetup-join/19%3ameeting_Beispiel%40thread.v2/0?context=%7b%7d>\nBesprechungs-ID: 555 010 010 0\nKenncode: aB3xY9\nFür Organisatoren: Besprechungsoptionen<https://teams.microsoft.com/meetingOptions/?x=1>`;
const ZOOM = `Zoom-Meeting beitreten\nhttps://example.zoom.us/j/5550100100?pwd=Beispiel.1\n\nMeeting-ID: 555 010 0100\nKenncode: 123456\nOrtseinwahl suchen: https://example.zoom.us/u/kBeispiel`;

describe('Videotreffen', () => {
  it('liest Einladungen', () => {
    expect(readInvitation(MEET)).toEqual({ url: 'https://meet.google.com/abc-defg-hij', phone: '+49 30 555 0100', pin: '555 010 010#' });
    expect(readInvitation(TEAMS)).toEqual({ url: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_Beispiel%40thread.v2/0?context=%7b%7d', id: '555 010 010 0', pin: 'aB3xY9' });
    expect(readInvitation(ZOOM)).toEqual({ url: 'https://example.zoom.us/j/5550100100?pwd=Beispiel.1', id: '555 010 0100', pin: '123456' });
    expect(readInvitation('meet.google.com/abc-defg-hij')?.url).toBe('https://meet.google.com/abc-defg-hij');
    expect(readInvitation('Treffen unter https://video.example.org/b/orga.')).toEqual({ url: 'https://video.example.org/b/orga' });
    expect(readInvitation('bis Dienstag')).toBeNull();
    expect(readInvitation('http://meet.example.org/x')).toBeNull();
  });

  it('gibt den Text so zurück, wie er gelesen wird', () => {
    for (const text of [MEET, TEAMS, ZOOM]) {
      const m = readInvitation(text);
      expect(readInvitation(meetingText(m))).toEqual(m);
    }
  });

  it('erkennt den Dienst nur am Host', () => {
    expect(meetingService('https://example.zoom.us/j/1')).toBe('Zoom');
    expect(meetingService('https://zoom.us.example.org/j/1')).toBeNull();
    expect(meetingService('https://example.org/?u=meet.google.com')).toBeNull();
    for (const bad of ['http://meet.google.com/x', 'javascript:alert(1)', 'https://a' + '@meet.google.com/x', 'https://localhost/x', 'https://x.org/a b']) expect(validMeetingUrl(bad), bad).toBe(false);
  });

  it('Link im Feld „Ort“ zählt als Treffen, unbekannte Links bleiben ein Ort', () => {
    expect(meetingAndPlace({ meeting: null, location: 'meet.google.com/abc-defg-hij' })).toEqual({ meeting: { url: 'https://meet.google.com/abc-defg-hij' }, place: null });
    expect(meetingAndPlace({ meeting: '{"url":"https://meet.jit.si/Orga"}', location: 'Vereinsheim' })).toEqual({ meeting: { url: 'https://meet.jit.si/Orga' }, place: 'Vereinsheim' });
    expect(meetingAndPlace({ meeting: '{}', location: 'example.org/anfahrt' })).toEqual({ meeting: null, place: 'example.org/anfahrt' });
    expect(meetingAndPlace({ meeting: '{}', location: 'meet.google.com/abc-defg-hij' })).toEqual({ meeting: null, place: null });
    expect(placeLabel({ meeting: null, location: 'https://example.zoom.us/j/1' }, 'Video')).toBe('Zoom');
    expect(placeLabel({ meeting: '{"url":"https://video.example.org/b"}', location: null }, 'Video')).toBe('Video');
  });

  it('ist ab 15 Minuten vorher bis zum Ende an', () => {
    const o = { start_at: '2027-01-05T19:00:00.000Z', end_at: '2027-01-05T20:00:00.000Z', cancelled_at: null };
    const on = (t: string) => meetingIsOn(o, `2027-01-05T${t}:00.000Z`);
    expect([on('18:44'), on('18:45'), on('19:59'), on('20:00')]).toEqual([false, true, true, false]);
    expect(meetingIsOn({ ...o, cancelled_at: o.start_at }, o.start_at)).toBe(false);
  });
});
