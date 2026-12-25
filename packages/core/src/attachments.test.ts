import { describe, expect, it } from 'vitest';

import {
  ACCEPT_IMAGES,
  attachmentPreview,
  boundsOf,
  boundsWithPlace,
  checkUploadSize,
  checkUploadType,
  checkVideo,
  conversationImages,
  fmtAscent,
  fmtBytes,
  fmtDistance,
  fmtClock,
  fitWithin,
  foldedAs,
  haversine,
  isHeic,
  isHeifHeader,
  imageSize,
  jpegName,
  limiter,
  lineCumulative,
  looksLikeImage,
  looksLikeVideo,
  needsShrink,
  offersOriginal,
  originalProblem,
  pastedName,
  pasteAsFiles,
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
  videoDuration,
  videoMaxBytes,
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
    expect(de('upload_busy', 503)).toMatch(/gleich noch einmal/);
    expect(de(undefined, 0)).toBe('Zum Hochladen brauchst du eine Verbindung.');
    expect(de(undefined, 500)).toMatch(/500/);
    expect(translateMsg('en', uploadErrorText('too_large', 413))).toMatch(/too large/i);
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

  it('nimmt den Treffpunkt in den Ausschnitt der Strecke, wenn er in der Nähe liegt', () => {
    expect(boundsWithPlace(line, [8.39, 49.02])).toEqual([8.39, 49.0, 8.41, 49.02]);
    expect(boundsWithPlace(line, [8.405, 49.005])).toEqual(boundsOf(line));
    // Rund 110 km entfernt: zwei eigene Karten
    expect(boundsWithPlace(line, [8.4, 50.0])).toBeNull();
    expect(boundsWithPlace([], [8.4, 49.0])).toBeNull();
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

describe('Anhänge: Verkleinern und Einfügen', () => {
  const bytes = (...parts: (string | number[])[]) => new Uint8Array(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)));

  it('liest Breite und Höhe aus dem Dateikopf', () => {
    expect(imageSize(bytes([0x89], 'PNG\r\n\x1a\n', [0, 0, 0, 13], 'IHDR', [0, 0, 0x0f, 0xc0], [0, 0, 0x0b, 0xd0]))).toEqual({ width: 4032, height: 3024 });
    expect(imageSize(bytes('GIF89a', [0x40, 0x01, 0xf0, 0x00]))).toEqual({ width: 320, height: 240 });
    const webp = (kind: string, rest: number[]) => bytes('RIFF', [0, 0, 0, 0], 'WEBP', kind, [0, 0, 0, 0], rest, new Array(16).fill(0));
    expect(imageSize(webp('VP8X', [0, 0, 0, 0, 0xff, 0x0f, 0, 0xff, 0x07, 0]))).toEqual({ width: 4096, height: 2048 });
    expect(imageSize(webp('VP8 ', [0, 0, 0, 0x9d, 0x01, 0x2a, 0x00, 0x08, 0x00, 0x06]))).toEqual({ width: 2048, height: 1536 });
    // VP8L: 14 Bit Breite - 1, 14 Bit Höhe - 1 → 640 × 480
    const bits = 639 | (479 << 14);
    expect(imageSize(webp('VP8L', [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >> 24) & 255]))).toEqual({ width: 640, height: 480 });
  });

  it('findet das Maß eines JPEG hinter EXIF und Farbprofil, nicht im eingebetteten Vorschaubild', () => {
    const exif = [0xff, 0xe1, 0x01, 0x00, ...new Array(200).fill(0), 0xff, 0xc0, 0, 17, 8, 0, 120, 0, 160, ...new Array(45).fill(0)];
    const table = [0xff, 0xc4, 0, 4, 1, 2];
    const sof = [0xff, 0xc2, 0, 17, 8, 0x0b, 0xd0, 0x0f, 0xc0, 3, 1, 0x22];
    expect(imageSize(bytes([0xff, 0xd8], exif, table, [0xff], sof))).toEqual({ width: 4032, height: 3024 });
    expect(imageSize(bytes([0xff, 0xd8], exif))).toBeNull(); // Kopf zu kurz gelesen
    expect(imageSize(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0], new Array(20).fill(0)))).toBeNull(); // kaputte Länge: kein Hängen
    expect(imageSize(bytes('%PDF-1.7'))).toBeNull();
    expect(imageSize(new Uint8Array())).toBeNull();
  });

  it('verkleinert große Bilder und lässt kleine, wie sie sind', () => {
    expect(needsShrink(300_000, { width: 1200, height: 800 })).toBe(false);
    expect(needsShrink(300_000, { width: 2560, height: 1440 })).toBe(true);
    expect(needsShrink(3_000_000, { width: 1200, height: 800 })).toBe(true);
    expect(needsShrink(300_000, null)).toBe(false);
  });

  it('bietet die Originalgröße für JPEG, PNG und WebP an und nennt, warum es nicht geht', () => {
    for (const [n, m] of [['a.JPG', ''], ['a.jpeg', 'image/jpeg'], ['image.png', 'image/png'], ['a.webp', '']]) expect(offersOriginal(n, m), n).toBe(true);
    for (const [n, m] of [['IMG_1.HEIC', ''], ['a', 'image/heic'], ['a.gif', ''], ['a', 'image/gif'], ['a.pdf', 'application/pdf'], ['lauf.gpx', '']]) expect(offersOriginal(n, m), n).toBe(false);
    const png = (w: number, h: number) => bytes([0x89], 'PNG\r\n\x1a\n', [0, 0, 0, 13], 'IHDR', [0, 0, w >> 8, w & 255], [0, 0, h >> 8, h & 255]);
    const mb = 1024 * 1024;
    expect(originalProblem(10 * mb, png(5712, 4284))).toBeNull(); // 24 Megapixel, wie viele Handys
    expect(originalProblem(mb, png(6000, 5000))?.key).toBe('attachments.err.originalTooBig');
    expect(originalProblem(10 * mb + 1, png(100, 100))?.key).toBe('attachments.err.originalTooBig');
    expect(originalProblem(mb, bytes([0, 0, 0, 24], 'ftypheic', [0, 0, 0, 0]))?.key).toBe('attachments.err.originalFormat'); // HEIC unter falschem Namen
    expect(originalProblem(mb, bytes('unbekannt'))).toBeNull(); // dann entscheidet der Server
    expect(originalProblem(mb)).toBeNull();
  });

  it('lehnt Videos, Audio und Text schon vor dem Hochladen ab', () => {
    expect(checkUploadType('IMG_1.MOV', '')?.key).toBe('attachments.err.video');
    expect(checkUploadType('clip', 'video/mp4')?.key).toBe('attachments.err.video');
    expect(checkUploadType('a.mp3', 'audio/mpeg')?.key).toBe('attachments.err.type');
    expect(checkUploadType('a.csv', 'text/csv')?.key).toBe('attachments.err.type');
    expect(checkUploadType('a.svg', 'image/svg+xml')?.key).toBe('attachments.err.type');
    for (const [n, m] of [['a.pdf', 'application/pdf'], ['a.gpx', 'text/xml'], ['a.gpx', ''], ['a.heic', ''], ['a.png', 'image/png'], ['ohne', ''], ['a.docx', 'application/octet-stream']])
      expect(checkUploadType(n, m), n).toBeNull();
  });

  it('nennt die Grenze, die gerade gilt', () => {
    expect(translateMsg('de', checkUploadSize('a.png', 11 * 1024 * 1024)!)).toContain('10 MB');
    expect(checkUploadSize('a.png', 24 * 1024 * 1024, 'image/png', 100 * 1024 * 1024)).toBeNull();
    expect(checkUploadSize('a.pdf', 24 * 1024 * 1024, 'application/pdf', 100 * 1024 * 1024)?.key).toBe('attachments.err.fileTooBig');
  });

  it('entscheidet beim Einfügen zwischen Datei und Text', () => {
    const shot = [{ name: 'image.png' }];
    expect(pasteAsFiles([], 'Hallo')).toBe(false);
    expect(pasteAsFiles(shot, '')).toBe(true); // Bildschirmfoto
    expect(pasteAsFiles(shot, 'Name\tZeit\nMia\t12:30')).toBe(false); // Excel, Word
    expect(pasteAsFiles(shot, 'https://example.org/bild.png')).toBe(true); // „Bild kopieren“
    expect(pasteAsFiles([{ name: 'plan.pdf' }], 'plan.pdf')).toBe(true); // Finder
    expect(pasteAsFiles([{ name: 'image.png' }], 'image.png')).toBe(true);
    expect(pasteAsFiles([{ name: 'plan.pdf' }, { name: 'foto.jpg' }], '/home/x/plan.pdf\n/home/x/foto.jpg')).toBe(true);
  });

  it('benennt namenlose Bilder nach der Zeit', () => {
    const now = new Date(2026, 11, 22, 9, 5, 3);
    expect(pastedName('image.png', 'Bild', now)).toBe('Bild-2026-12-22-090503.png');
    expect(pastedName('', 'Bild', now)).toBe('Bild-2026-12-22-090503');
    expect(pastedName('plan.pdf', 'Bild', now)).toBe('plan.pdf');
  });

  it('lässt höchstens zwei Aufgaben gleichzeitig laufen, auch nach Fehlern', async () => {
    const run = limiter(2);
    let now = 0;
    let most = 0;
    const order: number[] = [];
    const job = (i: number) => async () => {
      most = Math.max(most, ++now);
      order.push(i);
      await new Promise((r) => setTimeout(r, 5));
      now--;
      if (i === 1) throw new Error('kaputt');
      return i;
    };
    const all = await Promise.allSettled([0, 1, 2, 3, 4].map((i) => run(job(i))));
    expect(most).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4]);
    expect(all.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'fulfilled']);
  });
});

describe('Videos', () => {
  const box = (type: string, ...parts: (number[] | Uint8Array)[]): Uint8Array => {
    const body = parts.flatMap((p) => [...p]);
    const n = body.length + 8;
    return Uint8Array.from([n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255, ...[...type].map((c) => c.charCodeAt(0)), ...body]);
  };
  const u32 = (n: number) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  const zeros = (n: number) => new Array<number>(n).fill(0);
  const mvhd = (scale: number, units: number) => box('mvhd', zeros(12), u32(scale), u32(units), zeros(80));
  const mvhdLong = (scale: number, units: number) => box('mvhd', [1, 0, 0, 0], zeros(16), u32(scale), u32(0), u32(units), zeros(80));
  const file = (...boxes: Uint8Array[]) => Uint8Array.from(boxes.flatMap((b) => [...b]));
  const duration = async (data: Uint8Array) => {
    let read = 0;
    const ms = await videoDuration(data.length, async (from, to) => {
      read += to - from;
      return data.slice(from, to);
    });
    expect(read).toBeLessThan(500); // nie die ganze Datei
    return ms;
  };

  it('liest die Dauer aus dem Kopf, vorne oder am Ende', async () => {
    const ftyp = box('ftyp', zeros(16));
    const mdat = box('mdat', zeros(5000));
    expect(await duration(file(ftyp, box('moov', mvhd(600, 18_240)), mdat))).toBe(30_400);
    expect(await duration(file(ftyp, mdat, box('moov', box('udta', zeros(40)), mvhd(1000, 28_000))))).toBe(28_000);
    expect(await duration(file(ftyp, box('moov', mvhdLong(1000, 5000))))).toBe(5000);
    // Länge in 64 Bit, wie bei Dateien über 4 GB
    const big = Uint8Array.from([...u32(1), ...[...'mdat'].map((c) => c.charCodeAt(0)), ...u32(0), ...u32(116), ...zeros(100)]);
    expect(await duration(file(ftyp, big, box('moov', mvhd(1, 7))))).toBe(7000);
  });

  it('kennt die Dauer nicht: andere Formate, Stream, beschädigt', async () => {
    expect(await duration(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, ...zeros(60)]))).toBeNull();
    expect(await duration(file(box('ftyp', zeros(16)), box('moov', mvhd(1000, 0))))).toBeNull();
    expect(await duration(file(box('ftyp', zeros(16)), box('moov', mvhd(0, 500))))).toBeNull();
    expect(await duration(Uint8Array.from([0, 0, 0, 4, ...zeros(60)]))).toBeNull();
    expect(await duration(new Uint8Array(0))).toBeNull();
  });

  it('prüft Dauer und Größe vor dem Hochladen', () => {
    const mb = 1024 * 1024;
    expect(checkVideo(50 * mb, 30_900, 30)).toBeNull(); // „30 Sekunden“ am Handy
    const long = checkVideo(50 * mb, 95_000, 30);
    expect(translateMsg('de', long!)).toBe('Das Video ist zu lang (1:35, erlaubt sind 0:30). Kürze es und versuche es noch einmal.');
    expect(translateMsg('de', checkVideo(601 * mb, null, 30)!)).toBe('Das Video ist zu groß (höchstens 600 MB).');
    expect(checkVideo(601 * mb, 50_000, 60)).toBeNull();
    expect([10, 30, 300].map((s) => videoMaxBytes(s) / mb)).toEqual([200, 600, 1024]);
  });

  it('erkennt Videos, zeigt Dauer, Vorschau und Fehler', () => {
    expect(looksLikeVideo('IMG_0001.MOV') && looksLikeVideo('x', 'video/mp4')).toBe(true);
    expect(looksLikeVideo('plan.pdf', 'application/pdf')).toBe(false);
    expect([28_400, 0, 245_000, 59_700].map(fmtClock)).toEqual(['0:28', '0:00', '4:05', '1:00']);
    expect(attachmentPreview(['video'])).toBe('🎬 Video');
    expect(attachmentPreview('video,video', 'en')).toBe('🎬 2 videos');
    expect(attachmentPreview('video,image')).toBe('📎 2 Anhänge');
    expect(uploadErrorText('unsupported_type', 415, true).key).toBe('attachments.err.videoType');
    expect(uploadErrorText('unsupported_type', 415).key).toBe('attachments.err.type');
    expect(uploadErrorText('upload_quota', 429, true).key).toBe('attachments.err.quota');
  });
});

describe('Blättern durch die Bilder einer Unterhaltung', () => {
  const m = (id: string, min: number, more: object = {}) => ({ id, author_id: 'tom', display_name: 'Tom', created_at: `2026-05-01T10:${String(min).padStart(2, '0')}:00.000000Z`, deleted_at: null, moderation_state: 'none', expires_at: null, ...more });
  const img = (id: string, kind = 'image', more: { review_state?: string; created_by?: string } = {}) => ({ id, kind, review_state: 'ok', created_by: 'tom', ...more });
  const view = { me: 'ich', now: '2026-05-02T00:00:00.000Z', blocked: new Set<string>(), reported: new Set<string>(), reportedImages: new Set<string>(), revealed: {} as Record<string, boolean> };
  const atts: Record<string, ReturnType<typeof img>[]> = { a: [img('a1'), img('a2'), img('ap', 'file')], b: [img('b1')], c: [img('c1')] };
  const ids = (messages: ReturnType<typeof m>[], v: Partial<typeof view> = {}) => conversationImages(messages, (x) => atts[x.id], { ...view, ...v }).map((x) => x.image.id);

  it('älteste zuerst, in der Nachricht wie in der Galerie, Doppeltes einmal, nur Bilder', () => {
    expect(ids([m('b', 5), m('c', 9), m('a', 1), m('b', 5)])).toEqual(['a1', 'a2', 'b1', 'c1']);
    expect(ids([m('c', 1), m('b', 1), m('x', 0)])).toEqual(['b1', 'c1']); // gleiche Zeit: nach ID; ohne Anhänge nichts
  });

  it('nur, was der Chat auch zeigt', () => {
    const three = [m('a', 1), m('b', 2), m('c', 3)];
    expect(ids([m('a', 1, { deleted_at: 'x' }), m('b', 2, { moderation_state: 'removed' }), m('c', 3)])).toEqual(['c1']);
    expect(ids([m('a', 1, { expires_at: '2026-05-01T23:00:00.000Z' }), m('b', 2, { expires_at: '2026-05-03T00:00:00.000Z' })])).toEqual(['b1']);
    expect(ids(three, { blocked: new Set(['tom']) })).toEqual([]);
    expect(ids(three, { blocked: new Set(['tom']), revealed: { b: true } })).toEqual(['b1']);
    expect(ids(three, { reported: new Set(['a']), reportedImages: new Set(['c1']) })).toEqual(['b1']);
    expect(ids([m('a', 1, { moderation_state: 'under_review' }), m('b', 2, { moderation_state: 'under_review', author_id: 'ich' })])).toEqual(['b1']);
  });

  it('ohne ausgeblendete Bilder anderer; das eigene bleibt, damit die hochladende Person nichts merkt', () => {
    const held = [img('ok'), img('gemeldet', 'image', { review_state: 'reported' }), img('wartet', 'image', { review_state: 'pending' })];
    const shown = (me: string) => conversationImages([m('a', 1)], () => held, { ...view, me }).map((x) => x.image.id);
    expect(shown('ich')).toEqual(['ok']);
    expect(shown('tom')).toEqual(['ok', 'gemeldet', 'wartet']);
  });

  it('nennt den Grund, warum eine Nachricht zugeklappt ist', () => {
    const is = { mine: false, blocked: false, reported: false, revealed: false };
    const x = { deleted_at: null, moderation_state: 'under_review' };
    expect(foldedAs(x, is)).toBe('review');
    expect(foldedAs(x, { ...is, reported: true })).toBe('reported');
    expect(foldedAs(x, { ...is, reported: true, blocked: true })).toBe('blocked');
    expect(foldedAs(x, { ...is, blocked: true, revealed: true })).toBeNull();
    expect(foldedAs({ ...x, deleted_at: 'x' }, { ...is, reported: true })).toBeNull();
  });
});
