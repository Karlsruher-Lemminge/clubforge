/** QR-Codes: erzeugen, mit einem fremden Leser wieder lesen, Adressen erkennen */
import jsQR from 'jsqr';
import { describe, expect, it } from 'vitest';

import { clubUrl, qrImage, qrPage, QUIET, scannedClub } from './qr';

function read(text: string, px = 3): string | null {
  const q = qrImage(text)!;
  const n = (q.size + 2 * QUIET) * px;
  const data = new Uint8ClampedArray(n * n * 4).fill(255);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const [r, c] = [Math.floor(y / px) - QUIET, Math.floor(x / px) - QUIET];
      if (r >= 0 && c >= 0 && r < q.size && c < q.size && q.dark(r, c)) data.fill(0, (y * n + x) * 4, (y * n + x) * 4 + 3);
    }
  return jsQR(data, n, n)?.data ?? null;
}

describe('QR-Codes', () => {
  it('Adresse eines Vereins: nur https und nur der ganze Inhalt', () => {
    const url = clubUrl('verein.example.org');
    expect(url).toBe('https://verein.example.org/');
    expect(scannedClub(read(url)!)).toBe('verein.example.org');
    expect(scannedClub('https://Verein.Example.org:8443/login?x=1')).toBe('verein.example.org:8443');
    for (const x of ['', 'verein.example.org', 'http://verein.example.org', 'javascript:alert(1)', 'https://a@b.example.org', 'https://localhost', 'siehe https://verein.example.org', 'org.clubforge.app://join?host=x', 'WIFI:S:x;;']) expect(scannedClub(x), x).toBeNull();
  });

  it('zu lange Inhalte passen in keinen Code', () => expect(qrImage('x'.repeat(3000))).toBeNull());

  it('Druckseite: lädt nichts nach und maskiert Namen', () => {
    const url = clubUrl('verein.example.org');
    const html = qrPage({ lang: 'de', title: 'Admin-Blatt', purpose: 'Zweck', facts: ['<img src=x onerror=1>', '1. Januar 2027'], notes: ['Hinweis'], text: url, code: url, textLabel: 'Code' });
    expect(html).toContain(`>${url}</p>`);
    expect(html).toContain('<path d="M0 0h7');
    expect(html).not.toMatch(/<img|<script|<link|url\(/);
  });
});
