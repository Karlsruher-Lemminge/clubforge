import { describe, expect, it } from 'vitest';

import { parseMarkdown } from './markdown';
import { firstServiceLink, serviceLink, serviceLinkBlock, serviceTitle } from './service-link';

const ID = '1AbCdEfGhIjKlMnOpQrStUvWxYz_-012345';
const DOC = `https://docs.google.com/document/d/${ID}/edit`;

describe('serviceLink', () => {
  it.each([
    [DOC, 'document', ID],
    [`https://docs.google.com/a/verein.example/document/d/${ID}`, 'document', ID],
    [`https://docs.google.com/spreadsheets/u/0/d/${ID}/edit?gid=3#gid=3`, 'spreadsheet', ID],
    [`https://docs.google.com/presentation/d/${ID}/view`, 'presentation', ID],
    [`https://docs.google.com/document/d/e/${ID}/pub`, 'document', undefined],
    [`https://docs.google.com/forms/d/e/${ID}/viewform`, 'form', undefined],
    ['https://forms.gle/Ab12Cd', 'form', undefined],
    [`https://drive.google.com/drive/folders/${ID}?usp=sharing`, 'folder', ID],
    [`https://drive.google.com/drive/u/1/folders/${ID}`, 'folder', ID],
    [`https://drive.google.com/file/d/${ID}/view?usp=drive_link`, 'file', ID],
    [`https://drive.google.com/open?usp=x&id=${ID}`, 'file', ID],
    ['https://meet.google.com/abc-defg-hij?authuser=0', 'meet', undefined],
  ])('%s', (url, kind, fileId) => {
    expect(serviceLink(url)).toEqual({ url, kind, ...(fileId ? { fileId } : {}) });
  });

  it('fremde und nachgeahmte Adressen sind keine', () => {
    for (const u of [
      DOC.replace('https', 'http'),
      `https://docs.google.com.example.org/document/d/${ID}`,
      `https://docs.google.com@example.org/document/d/${ID}`,
      `https://example.org/?u=${DOC}`,
      'https://docs.google.com/document/u/0/',
      'https://drive.google.com/drive/my-drive',
      'https://meet.google.com/landing',
      'https://meet.google.com/',
      'kein Link',
    ])
      expect(serviceLink(u), u).toBeNull();
  });
});

it('nimmt aus einer Nachricht den ersten passenden Link', () => {
  expect(firstServiceLink(`Siehe https://example.org und ${DOC}.`)?.url).toBe(DOC);
  expect(firstServiceLink('Heute https://example.org')).toBeNull();
});

it('Karte nur für einen Absatz, der allein aus dem Link besteht', () => {
  const block = (s: string) => serviceLinkBlock(parseMarkdown(s)[0]);
  expect(block(DOC)).toEqual({ url: DOC, kind: 'document', fileId: ID });
  expect(block(`[Helferliste](${DOC})`)?.title).toBe('Helferliste');
  // eine andere Adresse als Beschriftung täuschte ein falsches Ziel vor
  expect(block(`[https://example.org](${DOC})`)?.title).toBeUndefined();
  expect(block(`Liste: ${DOC}`)).toBeNull();
  expect(block(`- ${DOC}`)).toBeNull();
});

it('Titel ohne den Namen des Dienstes', () => {
  expect(serviceTitle('Helferliste - Google Docs')).toBe('Helferliste');
  expect(serviceTitle('Jahresplan – Google Drive')).toBe('Jahresplan');
  expect(serviceTitle('Google Docs')).toBeNull();
  expect(serviceTitle('Meet')).toBeNull();
  expect(serviceTitle(null)).toBeNull();
});
