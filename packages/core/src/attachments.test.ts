import { describe, expect, it } from 'vitest';

import {
  attachmentPreview,
  checkUploadSize,
  fmtAscent,
  fmtBytes,
  fmtDistance,
  looksLikeImage,
  mergeOccurrenceAttachments,
  parseLine,
  parseProfile,
  profileShape,
  projectLine,
  routeSummary,
  uploadErrorText,
} from './attachments';

describe('Anhänge: Formate', () => {
  it('formatiert Dateigrößen mit Dezimalkomma', () => {
    expect(fmtBytes(950)).toBe('950 B');
    expect(fmtBytes(12 * 1024)).toBe('12 KB');
    expect(fmtBytes(1_363_149)).toBe('1,3 MB');
    expect(fmtBytes(5 * 1024 * 1024)).toBe('5 MB');
    expect(fmtBytes(25 * 1024 * 1024)).toBe('25 MB');
    expect(fmtBytes(-1)).toBe('');
  });

  it('formatiert Strecken und Höhenmeter', () => {
    expect(fmtDistance(850)).toBe('850 m');
    expect(fmtDistance(1000)).toBe('1 km');
    expect(fmtDistance(12_345)).toBe('12,3 km');
    expect(fmtDistance(84_000)).toBe('84 km');
    expect(fmtDistance(100_400)).toBe('100 km');
    expect(fmtAscent(1150)).toBe('1.150 hm');
  });

  it('fasst die Kennzahlen einer Strecke zusammen', () => {
    expect(routeSummary({ distance_m: 84_000, ascent_m: 1150, is_loop: 1 }, true)).toBe('84 km · 1.150 hm · Rundkurs');
    expect(routeSummary({ distance_m: 84_000, ascent_m: 0, is_loop: 0 }, false)).toBe('84 km · keine Höhendaten');
  });
});

describe('Anhänge: Prüfungen', () => {
  it('erkennt Bilder an Typ oder Endung', () => {
    expect(looksLikeImage('x.JPG')).toBe(true);
    expect(looksLikeImage('x', 'image/webp')).toBe(true);
    expect(looksLikeImage('x.pdf', 'application/pdf')).toBe(false);
  });

  it('prüft die Größen vor dem Upload', () => {
    expect(checkUploadSize('a.pdf', 15 * 1024 * 1024)).toBeNull();
    expect(checkUploadSize('a.pdf', 21 * 1024 * 1024)).toMatch(/zu groß/);
    expect(checkUploadSize('a.png', 11 * 1024 * 1024)).toMatch(/Bild/);
    expect(checkUploadSize('a.png', 0)).toMatch(/leer/);
  });

  it('übersetzt Fehlercodes', () => {
    expect(uploadErrorText('too_large', 413)).toMatch(/20 MB/);
    expect(uploadErrorText('unsupported_type', 415)).toMatch(/nicht unterstützt/);
    expect(uploadErrorText('attachments_off', 503)).toMatch(/ausgeschaltet/);
    expect(uploadErrorText('image_too_large', 422)).toMatch(/25 Megapixel/);
    expect(uploadErrorText('route_too_large', 422)).toMatch(/100.000/);
    expect(uploadErrorText('upload_quota', 429)).toMatch(/später/);
    expect(uploadErrorText(undefined, 0)).toBe('Zum Hochladen brauchst du eine Verbindung.');
    expect(uploadErrorText(undefined, 500)).toMatch(/500/);
  });
});

describe('Anhänge: Strecken-Geometrie', () => {
  it('liest JSON-Spalten tolerant', () => {
    expect(parseLine('[[8.4,49.0],[8.5,49.1]]')).toEqual([[8.4, 49], [8.5, 49.1]]);
    expect(parseLine('kaputt')).toEqual([]);
    expect(parseLine(null)).toEqual([]);
    expect(parseLine('[[1,2],"x",[3]]')).toEqual([[1, 2]]);
    expect(parseProfile('[[0,100],[500,120]]')).toEqual([[0, 100], [500, 120]]);
    expect(parseProfile('[]')).toEqual([]);
  });

  it('passt eine Linie in die Box ein, Norden oben', () => {
    const flat = projectLine([[0, 0], [1, 0]], 100, 50, 10);
    expect(flat.d).toBe('M10 25 L90 25');
    const north = projectLine([[0, 0], [0, 1]], 100, 100, 10);
    expect(north.start?.[1]).toBeGreaterThan(north.end?.[1] ?? 0);
    expect(north.start?.[0]).toBeCloseTo(50, 5);
    expect(projectLine([], 100, 50)).toEqual({ d: '', start: null, end: null });
    // ein einzelner Punkt liegt mittig
    expect(projectLine([[8, 49]], 100, 50, 10).start).toEqual([50, 25]);
  });

  it('staucht Längengrade mit dem Kosinus der Breite', () => {
    const p = projectLine([[0, 60], [1, 61]], 100, 100, 0);
    // Höhe begrenzt (1° Breite = 100), Breite nur cos(60,5°) ≈ 0,49 davon, mittig
    expect(p.start?.[0]).toBeCloseTo(25.4, 0);
    expect(p.end?.[0]).toBeCloseTo(74.6, 0);
    expect(p.start?.[1]).toBeCloseTo(100, 5);
    expect(p.end?.[1]).toBeCloseTo(0, 5);
  });

  it('skaliert das Höhenprofil', () => {
    const s = profileShape([[0, 100], [1000, 200], [2000, 100]], 100, 50, 0);
    expect(s?.d).toBe('M0 50 L50 0 L100 50');
    expect(s?.area).toBe('M0 50 L50 0 L100 50 L100 50 L0 50 Z');
    expect([s?.minEle, s?.maxEle, s?.totalM]).toEqual([100, 200, 2000]);
    expect(profileShape([[0, 5]], 100, 50)).toBeNull();
    // flaches Profil: kein Teilen durch null
    expect(profileShape([[0, 5], [100, 5]], 100, 50, 0)?.d).toBe('M0 50 L100 50');
  });
});

describe('Anhänge: Vorschau ohne Text', () => {
  it('wie der Server: Fotos, Datei, gemischt', () => {
    expect(attachmentPreview([])).toBeNull();
    expect(attachmentPreview(null)).toBeNull();
    expect(attachmentPreview(['image'])).toBe('📷 Foto');
    expect(attachmentPreview('image,image,image')).toBe('📷 3 Fotos');
    expect(attachmentPreview(['gpx'])).toBe('📎 Datei');
    expect(attachmentPreview('image,file')).toBe('📎 2 Anhänge');
  });
});

describe('Anhänge: Termin', () => {
  it('ersetzt Strecken des Events durch die des Termins', () => {
    const rows = [
      { id: 'e1', owner_type: 'event', kind: 'gpx' },
      { id: 'e2', owner_type: 'event', kind: 'file' },
      { id: 'o1', owner_type: 'occurrence', kind: 'gpx' },
    ];
    expect(mergeOccurrenceAttachments(rows).map((r) => r.id)).toEqual(['e2', 'o1']);
    expect(mergeOccurrenceAttachments(rows.slice(0, 2)).map((r) => r.id)).toEqual(['e1', 'e2']);
    const failed = [...rows.slice(0, 2), { id: 'o2', owner_type: 'occurrence', kind: 'gpx', route_status: 'failed' }];
    expect(mergeOccurrenceAttachments(failed).map((r) => r.id)).toEqual(['e1', 'e2', 'o2']);
  });
});
