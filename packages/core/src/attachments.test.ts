import { describe, expect, it } from 'vitest';

import {
  ACCEPT_IMAGES,
  attachmentPreview,
  boundsOf,
  checkUploadSize,
  fmtAscent,
  fmtBytes,
  fmtDistance,
  fitWithin,
  haversine,
  isHeic,
  isHeifHeader,
  jpegName,
  lineCumulative,
  looksLikeImage,
  mergeOccurrenceAttachments,
  parseLine,
  parseProfile,
  positionAtDistance,
  profileAt,
  profileShape,
  projectLine,
  routePlanUrl,
  routeSummary,
  uploadErrorText,
} from './attachments';
import { translateMsg } from './i18n';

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
    expect(fmtDistance(12_345, 'en')).toBe('12.3 km');
    expect(fmtBytes(1_363_149, 'en')).toBe('1.3 MB');
    expect(fmtAscent(1150, 'en')).toBe('1,150 m gain');
  });

  it('fasst die Kennzahlen einer Strecke zusammen', () => {
    expect(routeSummary({ distance_m: 84_000, ascent_m: 1150, is_loop: 1 }, true)).toBe('84 km · 1.150 hm · Rundkurs');
    expect(routeSummary({ distance_m: 84_000, ascent_m: 0, is_loop: 0 }, false)).toBe('84 km · keine Höhendaten');
    expect(routeSummary({ distance_m: 84_000, ascent_m: 1150, is_loop: 1 }, true, 'en')).toBe('84 km · 1,150 m gain · loop');
  });
});

describe('Anhänge: Prüfungen', () => {
  it('erkennt Bilder an Typ oder Endung', () => {
    expect(looksLikeImage('x.JPG')).toBe(true);
    expect(looksLikeImage('x', 'image/webp')).toBe(true);
    expect(looksLikeImage('x.pdf', 'application/pdf')).toBe(false);
    expect(looksLikeImage('IMG_0001.HEIC')).toBe(true);
  });

  /** ISO-BMFF-Kopf: 4 Byte Länge, `ftyp`, Hauptmarke, dahinter Version und kompatible Marken. */
  const box = (brand: string, extra = 'mif1heic') => new Uint8Array([0, 0, 0, 0x18, ...new TextEncoder().encode(`ftyp${brand}\0\0\0\0${extra}`)]);
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);

  it('erkennt HEIC/HEIF am Dateikopf', () => {
    for (const brand of ['heic', 'heix', 'hevc', 'heim', 'heis', 'mif1', 'msf1']) expect(isHeifHeader(box(brand)), brand).toBe(true);
    expect(isHeifHeader(box('avif', 'mif1avif'))).toBe(false); // AVIF trägt mif1 nur als kompatible Marke
    expect(isHeifHeader(box('isom', 'mp41'))).toBe(false); // MP4-Video
    expect(isHeifHeader(box('qt  ', ''))).toBe(false); // QuickTime/Live Photo
    expect(isHeifHeader(JPEG)).toBe(false);
    expect(isHeifHeader(box('heic').subarray(0, 11))).toBe(false);
  });

  it('erkennt HEIC an Inhalt, Typ oder Endung; der Inhalt geht vor', () => {
    expect(isHeic('IMG_0001.HEIC', '')).toBe(true);
    expect(isHeic('foto.heif', 'application/octet-stream')).toBe(true);
    expect(isHeic('DSCF0001.HIF')).toBe(true);
    expect(isHeic('foto', 'image/heic')).toBe(true);
    expect(isHeic('foto', 'image/heif-sequence')).toBe(true);
    expect(isHeic('ohne-endung', '', box('heic'))).toBe(true);
    expect(isHeic('getarnt.jpg', 'image/jpeg', box('mif1'))).toBe(true);
    // Mediathek exportiert als JPEG, der Name behält aber manchmal die Endung
    expect(isHeic('IMG_0001.HEIC', 'image/jpeg')).toBe(false);
    expect(isHeic('IMG_0001.HEIC', 'image/heic', JPEG)).toBe(false);
    expect(isHeic('foto.jpg', 'image/jpeg')).toBe(false);
    expect(isHeic('plan.pdf', 'application/pdf')).toBe(false);
  });

  it('lässt HEIC im Dateidialog zu', () => {
    expect(ACCEPT_IMAGES.split(',')).toEqual(expect.arrayContaining(['.heic', '.heif', 'image/heic', 'image/heif']));
  });

  it('verkleinert auf die längste Seite und benennt in JPEG um', () => {
    expect(fitWithin(8064, 6048)).toEqual({ width: 4096, height: 3072 });
    expect(fitWithin(3024, 4032, 2048)).toEqual({ width: 1536, height: 2048 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(jpegName('IMG_0001.HEIC')).toBe('IMG_0001.jpg');
    expect(jpegName('Urlaub 2026.heif')).toBe('Urlaub 2026.jpg');
    expect(jpegName('ohne-endung')).toBe('ohne-endung.jpg');
  });

  it('prüft die Größen vor dem Upload', () => {
    expect(checkUploadSize('a.pdf', 15 * 1024 * 1024)).toBeNull();
    expect(checkUploadSize('a.pdf', 21 * 1024 * 1024)?.key).toBe('attachments.err.fileTooBig');
    expect(checkUploadSize('a.png', 11 * 1024 * 1024)?.key).toBe('attachments.err.imageTooBig');
    expect(checkUploadSize('a.png', 0)?.key).toBe('attachments.err.empty');
  });

  it('übersetzt Fehlercodes', () => {
    const de = (code: string | undefined, status: number) => translateMsg('de', uploadErrorText(code, status));
    expect(de('too_large', 413)).toMatch(/20 MB/);
    expect(de('unsupported_type', 415)).toMatch(/nicht unterstützt/);
    expect(de('attachments_off', 503)).toMatch(/ausgeschaltet/);
    expect(de('image_too_large', 422)).toMatch(/25 Megapixel/);
    expect(de('route_too_large', 422)).toMatch(/100.000/);
    expect(de('upload_quota', 429)).toMatch(/später/);
    expect(de(undefined, 0)).toBe('Zum Hochladen brauchst du eine Verbindung.');
    expect(de(undefined, 500)).toMatch(/500/);
    expect(translateMsg('en', uploadErrorText('too_large', 413))).toMatch(/too large/i);
    expect(translateMsg('de', uploadErrorText('upload_busy', 503))).toMatch(/gleich noch einmal/);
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
    expect(attachmentPreview(['image'], 'en')).toBe('📷 Photo');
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

describe('Anhänge: Karte', () => {
  const line: [number, number][] = [
    [8.4, 49.0],
    [8.41, 49.0],
    [8.41, 49.01],
  ];

  it('berechnet das Rechteck um die Linie', () => {
    expect(boundsOf(line)).toEqual([8.4, 49.0, 8.41, 49.01]);
    expect(boundsOf([[8.4, 49.0]])).toEqual([8.4, 49.0, 8.4, 49.0]);
    expect(boundsOf([])).toBeNull();
  });

  it('misst Abstände wie der Server (Haversine)', () => {
    // 0,01° Breite ≈ 1112 m, 0,01° Länge bei 49° ≈ 730 m
    expect(haversine([8.41, 49.0], [8.41, 49.01])).toBeCloseTo(1112, -1);
    expect(haversine([8.4, 49.0], [8.41, 49.0])).toBeCloseTo(730, -1);
    const cum = lineCumulative(line);
    expect(cum[0]).toBe(0);
    expect(cum[2]).toBeCloseTo(cum[1] + 1112, -1);
    expect(lineCumulative([])).toEqual([]);
  });

  it('koppelt das Profil an die Linie, auch wenn die vereinfachte Linie kürzer ist', () => {
    const cum = lineCumulative(line);
    const total = 2000; // Profil misst die ganze Aufzeichnung, die Linie nur ~1842 m
    expect(positionAtDistance(line, cum, 0, total)).toEqual(line[0]);
    expect(positionAtDistance(line, cum, total, total)).toEqual(line[2]);
    expect(positionAtDistance(line, cum, total + 500, total)).toEqual(line[2]);
    expect(positionAtDistance(line, cum, -5, total)).toEqual(line[0]);
    // Am Knick: Anteil der ersten Kante an der Linie
    const corner = positionAtDistance(line, cum, (cum[1] / cum[2]) * total, total)!;
    expect(corner[0]).toBeCloseTo(8.41, 6);
    expect(corner[1]).toBeCloseTo(49.0, 6);
    // Mitte der ersten Kante
    const mid = positionAtDistance(line, cum, (cum[1] / cum[2]) * total * 0.5, total)!;
    expect(mid[0]).toBeCloseTo(8.405, 6);
    expect(positionAtDistance([], [], 10, total)).toBeNull();
    expect(positionAtDistance([line[0]], [0], 10, total)).toEqual(line[0]);
  });

  it('liest Distanz und Höhe an einer Stelle des Profils', () => {
    const profile: [number, number][] = [
      [0, 100],
      [1000, 200],
      [2000, 150],
    ];
    expect(profileAt(profile, 0)).toEqual({ distance: 0, ele: 100 });
    expect(profileAt(profile, 0.25)).toEqual({ distance: 500, ele: 150 });
    expect(profileAt(profile, 0.75)).toEqual({ distance: 1500, ele: 175 });
    expect(profileAt(profile, 2)).toEqual({ distance: 2000, ele: 150 });
    expect(profileAt([[0, 1]], 0.5)).toBeNull();
    // Profil, das nicht bei 0 beginnt (gekürzter Start): Distanz ab dem ersten Punkt
    expect(profileAt([[300, 10], [1300, 20]], 0.5)).toEqual({ distance: 500, ele: 15 });
  });

  it('baut den Link „Route planen“ für die Kartenapp des Systems', () => {
    expect(routePlanUrl('ios', 49.01, 8.4, 'Hallenbad Nord')).toBe('https://maps.apple.com/?daddr=49.010000,8.400000&q=Hallenbad%20Nord');
    expect(routePlanUrl('android', 49.01, 8.4, 'Hallenbad Nord')).toBe('geo:49.010000,8.400000?q=49.010000,8.400000(Hallenbad%20Nord)');
    expect(routePlanUrl('web', 49.01, 8.4, 'x', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toMatch(/^https:\/\/maps\.apple\.com\//);
    expect(routePlanUrl('web', 49.01, 8.4, 'x', 'Mozilla/5.0 (Linux; Android 15)')).toMatch(/^geo:/);
    expect(routePlanUrl('web', 49.01, 8.4, 'x', 'Mozilla/5.0 (X11; Linux x86_64)')).toBe('https://www.openstreetmap.org/directions?route=%3B49.010000%2C8.400000');
  });
});
