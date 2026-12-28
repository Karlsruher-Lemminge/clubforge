import { describe, expect, it } from 'vitest';

import { appLink, ownPath, withoutLink } from './own-links';

const HOME = 'https://verein.example.org';
const ID = '0190f8a0-0000-7000-8000-000000000001';

describe('Links auf den eigenen Verein', () => {
  it('kennt nur eigene Seiten', () => {
    expect(ownPath(`${HOME}/events/${ID}`, HOME)).toBe(`/events/${ID}`);
    expect(ownPath('HTTPS://Verein.example.org/calendar', HOME)).toBe('/calendar');
    expect(ownPath(`${HOME}/plugin/liga/start?target=meldung`, HOME)).toBe('/plugin/liga/start?target=meldung');
    for (const url of [
      'https://verein.example.org.boese.example/calendar',
      'https://boese.example/calendar',
      'http://verein.example.org/calendar',
      `${HOME}:444/calendar`,
      `${HOME}/api/v1/me`,
      `${HOME}/plugins/liga/1.0.0/index.html`,
      `${HOME}/join`,
      `${HOME}/events/new`,
      `${HOME}/profile/delete-account`,
      `${HOME}/plugin/liga/start?target=a&x=1`,
      `${HOME}//boese.example`,
      HOME,
    ])
      expect(ownPath(url, HOME)).toBeNull();
    expect(ownPath(`${HOME}/calendar`, null)).toBeNull();
  });

  it('findet den ersten Link auf eine App', () => {
    const url = `${HOME}/plugin/liga/start`;
    expect(appLink(`Tragt euch ein: ${url}.`, HOME)).toEqual({ url, path: '/plugin/liga/start', slug: 'liga', page: 'start' });
    expect(appLink(`${HOME}/events/${ID} und https://boese.example/plugin/liga/start`, HOME)).toBeNull();
    expect(appLink('ohne Link', HOME)).toBeNull();
  });

  it('lässt die Adresse nur am Ende weg', () => {
    const url = `${HOME}/plugin/liga/start`;
    expect(withoutLink(`Bitte melden\n${url}\n`, url)).toBe('Bitte melden');
    expect(withoutLink(url, url)).toBe('');
    for (const body of [`Auf ${url} melden`, `(${url})`, `- ${url}`, `Hallo\n> ${url}`]) expect(withoutLink(body, url)).toBe(body);
  });
});
