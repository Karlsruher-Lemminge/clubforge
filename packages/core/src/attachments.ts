/**
 * Anhänge, Bilder und Strecken (F-CHAT-03 AK7, F-EVT-10/11, F-NEWS-01 AK1, F-MEM-04): reine Hilfen ohne Netz und
 * Datenbank. Das Hochladen selbst ist online-only (REST), das Anhängen ein Command (`attachment.add`).
 */
import { type Locale, type Msg, msg, translate } from './i18n';

export type AttachmentOwner = 'event' | 'occurrence' | 'message' | 'news_post' | 'member' | 'rudel';
export type AttachmentKind = 'image' | 'file' | 'gpx' | 'video';
/** Stand eines Videos: Der Server wandelt es nach dem Senden um, vorher lässt es sich nicht abrufen. */
export type VideoStatus = 'pending' | 'ok' | 'failed' | 'too_long';
/** Bild: `preview` (≤ 512 px) und `full` (≤ 2048 px, beim Herunterladen das Original, falls behalten); Profilbild: `128` und `512`; Datei/GPX: `full`. */
/** Für andere ausgeblendet: gemeldet oder noch nicht freigegeben (nur Bilder und Videos, Migrationen 0061 und 0063). */
export const isHeld = (a: { review_state: string | null }): boolean => !!a.review_state && a.review_state !== 'ok';

/** Fehlt es für mich? Das eigene sehe ich weiter. */
export const isHeldFor = (a: { review_state: string | null; created_by: string }, me: string): boolean => isHeld(a) && a.created_by !== me;

/**
 * Was die hochladende Person erfährt: nur das Warten auf Freigabe. Eine Meldung nie, denn in einer Direktnachricht oder
 * nach einer Blockade verriete sie, wer gemeldet hat (F-CHAT-08 AK3).
 */
export const isWaiting = (a: { review_state: string | null }): boolean => a.review_state === 'pending';

export type FileVariant = 'full' | 'preview' | '512' | '128';

/** Antwort von `POST /api/v1/files` und `POST /api/v1/files/videos` */
export interface UploadResult {
  file_id: string;
  kind: AttachmentKind;
  mime: string;
  size: number;
  name: string;
  width: number | null;
  height: number | null;
  has_preview: boolean;
  /** Größe des behaltenen Originals (`original=1`); null oder fehlend: Der Server hat nur das verkleinerte Bild. */
  original_size?: number | null;
  /** Die GPX-Datei enthielt Zeitstempel (aufgezeichnete Aktivität); der Server hat sie entfernt (F-EVT-11 AK5). */
  had_timestamps: boolean;
  route: null | {
    status: 'ok' | 'failed';
    name: string;
    distance_m: number;
    ascent_m: number;
    descent_m: number;
    is_loop: boolean;
    point_count: number;
  };
}

/** Grenzen, die der Server durchsetzt; die App prüft vorab nur, um unnötige Uploads zu sparen. */
export const ATTACH_LIMITS = {
  fileBytes: 20 * 1024 * 1024,
  imageBytes: 10 * 1024 * 1024,
  imagePixels: 25_000_000,
  message: 10,
  occurrence: 10,
  occurrenceGpx: 5,
  newsImages: 10,
  newsFiles: 10,
} as const;

/**
 * Endungen für `<input type="file" accept>`; der Server prüft den Inhalt. HEIC/HEIF steht dabei, damit iPhone-Fotos
 * aus der Dateien-App wählbar sind; die App wandelt sie vor dem Hochladen in JPEG um (`isHeic`).
 */
export const ACCEPT_IMAGES = '.jpg,.jpeg,.png,.webp,.gif,.heic,.heif,image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif';
export const ACCEPT_FILES = '.pdf,.zip,.docx,.xlsx,.pptx,.odt,.ods,.doc,.xls,.gpx';
export const ACCEPT_ALL = `${ACCEPT_IMAGES},${ACCEPT_FILES}`;
export const ACCEPT_VIDEOS = '.mp4,.m4v,.mov,.webm,.mkv,.3gp,video/mp4,video/quicktime,video/webm,video/x-matroska,video/3gpp';

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|heic|heif|hif)$/i;
export const looksLikeImage = (name: string, mime?: string | null): boolean =>
  /^image\/(jpeg|png|webp|gif|heic|heif)$/.test(mime ?? '') || IMAGE_EXT.test(name);

// ------------------------------------------------------------------------------------------------- HEIC

/**
 * Marken im `ftyp`-Kasten von HEIF-Dateien (ISO/IEC 23008-12): Einzelbild und Serie, HEVC und allgemein (`mif1`/`msf1`).
 * AVIF (`avif`) gehört nicht dazu.
 */
const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);
const HEIC_MIME = /^image\/hei[cf](-sequence)?$/i;
const HEIC_EXT = /\.(heic|heif|hif)$/i;
const SERVER_IMAGE_MIME = /^image\/(jpeg|png|webp|gif)$/i;

/** Die ersten 12 Byte einer HEIF-Datei: Länge, `ftyp`, Marke. */
export function isHeifHeader(head: Uint8Array): boolean {
  if (head.length < 12) return false;
  const ascii = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  return ascii(4, 8) === 'ftyp' && HEIF_BRANDS.has(ascii(8, 12));
}

/**
 * HEIC/HEIF (iPhone-Fotos, meist aus der Dateien-App): Der Server nimmt sie nicht an (kein HEIF-Decoder auf dem Server),
 * die App wandelt sie vor dem Hochladen in JPEG um. Wie auf dem Server zählt der Inhalt, wenn die ersten Bytes
 * vorliegen; sonst Typ und Endung (ein Typ, den der Server kennt, geht vor einer `.heic`-Endung).
 */
export function isHeic(name: string, mime?: string | null, head?: Uint8Array | null): boolean {
  if (head && head.length >= 12) return isHeifHeader(head);
  if (HEIC_MIME.test(mime ?? '')) return true;
  if (SERVER_IMAGE_MIME.test(mime ?? '')) return false;
  return HEIC_EXT.test(name);
}

/** Längste Seite des umgewandelten Bildes: doppelt so groß wie die größte Variante des Servers (2048 px). */
export const HEIC_MAX_SIDE = 4096;

/** Maße, mit denen die längste Seite höchstens `max` misst (Seitenverhältnis bleibt, nie vergrößert). */
export function fitWithin(width: number, height: number, max = HEIC_MAX_SIDE): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height, 1));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** `IMG_0001.HEIC` → `IMG_0001.jpg`, für andere Formate mit `ext` */
export function jpegName(name: string, ext = 'jpg'): string {
  const stem = name.replace(/\.[^./\\]*$/, '');
  return `${stem || 'image'}.${ext}`;
}

// ------------------------------------------------------------------------------------------------- Verkleinern (Web)

/**
 * Bilder vor dem Hochladen verkleinern: Der Server speichert ohnehin höchstens `side` Pixel. `sourcePixels` und
 * `sourceBytes` begrenzen, was die App überhaupt dekodiert (4 Byte je Pixel, sonst stürzt der Browser auf Handys ab);
 * bis `keepBytes` bleibt ein passendes Bild unverändert, das schont Text in Bildschirmfotos.
 */
export const SHRINK = { side: 2048, sourcePixels: 64_000_000, sourceBytes: 100 * 1024 * 1024, keepBytes: 1024 * 1024 } as const;

/**
 * Breite und Höhe aus dem Dateikopf (PNG, GIF, WebP, JPEG), ohne zu dekodieren; null = unbekannt. Bei JPEG steht das
 * Maß hinter EXIF und Farbprofil, dafür braucht es die ersten paar Hundert KB.
 */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  const be = (i: number) => (b[i] << 8) | b[i + 1];
  const le = (i: number) => b[i] | (b[i + 1] << 8);
  const dims = (width: number, height: number) => (width > 0 && height > 0 ? { width, height } : null);
  if (b.length >= 24 && b[0] === 0x89 && ascii(1, 4) === 'PNG') return dims(be(16) * 65536 + be(18), be(20) * 65536 + be(22));
  if (b.length >= 10 && ascii(0, 4) === 'GIF8') return dims(le(6), le(8));
  if (b.length >= 30 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    const kind = ascii(12, 16);
    if (kind === 'VP8X') return dims(1 + le(24) + (b[26] << 16), 1 + le(27) + (b[29] << 16));
    if (kind === 'VP8 ') return dims(le(26) & 0x3fff, le(28) & 0x3fff);
    if (kind === 'VP8L') return dims(1 + (le(21) & 0x3fff), 1 + ((le(22) >> 6) | ((b[24] & 0x0f) << 10)));
    return null;
  }
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length; ) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) i++; // Füllbyte
    else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return dims(be(i + 7), be(i + 5));
    else i += 2 + Math.max(2, be(i + 2));
  }
  return null;
}

/** Muss das Bild vor dem Hochladen verkleinert oder neu kodiert werden? Unbekanntes Maß: nur nach der Dateigröße. */
export const needsShrink = (bytes: number, size: { width: number; height: number } | null): boolean =>
  bytes > SHRINK.keepBytes || (!!size && Math.max(size.width, size.height) > SHRINK.side);

// ------------------------------------------------------------------------------------------------- Originalgröße

/** Gibt es für dieses Bild den Schalter „Originalgröße“? HEIC nimmt der Server nicht an, ein GIF behält er nicht. */
export const offersOriginal = (name: string, mime?: string | null): boolean =>
  looksLikeImage(name, mime) && !isHeic(name, mime) && mime !== 'image/gif' && !/\.gif$/i.test(name);

/**
 * Warum das Bild nicht in Originalgröße geht (dann bleibt es beim verkleinerten); null = in Ordnung. `head` sind die
 * ersten Bytes wie bei `imageSize`; ohne sie prüft die Pixel nur der Server.
 */
export function originalProblem(bytes: number, head?: Uint8Array | null): Msg | null {
  if (head && isHeifHeader(head)) return msg('attachments.err.originalFormat');
  const size = head ? imageSize(head) : null;
  if (bytes > ATTACH_LIMITS.imageBytes || (size && size.width * size.height > ATTACH_LIMITS.imagePixels)) return msg('attachments.err.originalTooBig');
  return null;
}

// ------------------------------------------------------------------------------------------------- Prüfen vorab

const VIDEO_EXT = /\.(mp4|m4v|mov|webm|avi|mkv|3gp)$/i;

export const looksLikeVideo = (name: string, mime?: string | null): boolean => /^video\//.test(mime ?? '') || VIDEO_EXT.test(name);

/** Dateiarten, die der Server sicher abweist; bei Unklarem entscheidet er (er prüft den Inhalt, nicht den Namen). */
export function checkUploadType(name: string, mime?: string | null): Msg | null {
  if (looksLikeVideo(name, mime)) return msg('attachments.err.video');
  if (looksLikeImage(name, mime) || /\.gpx$/i.test(name) || /^text\/xml/.test(mime ?? '')) return null;
  return /^(audio|image|text)\//.test(mime ?? '') ? msg('attachments.err.type') : null;
}

/**
 * Hinweis zu einer Datei, die der Server sicher abweisen würde; null = in Ordnung. `imageMax` ist größer, solange das
 * Bild noch verkleinert wird.
 */
export function checkUploadSize(name: string, size: number, mime?: string | null, imageMax: number = ATTACH_LIMITS.imageBytes): Msg | null {
  if (size <= 0) return msg('attachments.err.empty');
  if (looksLikeImage(name, mime)) return size > imageMax ? msg('attachments.err.imageTooBig', { max: Math.round(imageMax / 1024 / 1024) }) : null;
  if (size > ATTACH_LIMITS.fileBytes) return msg('attachments.err.fileTooBig');
  return null;
}

// ------------------------------------------------------------------------------------------------- Videos

/** „0:28“, „4:05“ */
export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Größte Quelle zur erlaubten Dauer, wie `videos.max_bytes` auf dem Server. */
export const videoMaxBytes = (seconds: number): number => Math.min(1024, Math.max(200, seconds * 20)) * 1024 * 1024;

/** Hinweis zu einem Video, das der Server sicher abweisen würde; `ms` null = Dauer unbekannt, dann entscheidet er. */
export function checkVideo(size: number, ms: number | null, maxSeconds: number): Msg | null {
  // eine Sekunde Spielraum wie beim Umwandeln: „30 Sekunden“ am Handy sind oft 30,4
  if (ms !== null && ms > (maxSeconds + 1) * 1000) return msg('attachments.err.videoTooLong', { duration: fmtClock(ms), max: fmtClock(maxSeconds * 1000) });
  if (size > videoMaxBytes(maxSeconds)) return msg('attachments.err.videoTooBig', { max: Math.round(videoMaxBytes(maxSeconds) / 1024 / 1024) });
  return null;
}

/**
 * Dauer in Millisekunden aus dem Kopf einer MP4- oder MOV-Datei (`moov`/`mvhd`), ohne sie zu dekodieren: Das kann nicht
 * jeder Browser, und bei Handys steht der Kopf oft am Ende der Datei. null = unbekannt (WebM, beschädigt).
 */
export async function videoDuration(size: number, read: (from: number, to: number) => Promise<Uint8Array>): Promise<number | null> {
  let at = 0;
  let end = size;
  for (let boxes = 0; boxes < 500 && at + 8 <= end; boxes++) {
    const b = await read(at, Math.min(at + 40, end));
    if (b.length < 8) return null;
    const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const u64 = (i: number) => v.getUint32(i) * 2 ** 32 + v.getUint32(i + 4);
    const type = String.fromCharCode(...b.subarray(4, 8));
    let length = v.getUint32(0);
    let header = 8;
    if (length === 1 && b.length >= 16) {
      length = u64(8);
      header = 16;
    } else if (length === 0) length = end - at; // reicht bis zum Ende
    if (length < header) return null;
    if (type === 'moov') {
      end = Math.min(end, at + length);
      at += header;
    } else if (type === 'mvhd') {
      const long = b[header] === 1;
      const pos = header + (long ? 20 : 12);
      if (b.length < pos + (long ? 12 : 8)) return null;
      const scale = v.getUint32(pos);
      const ms = scale ? ((long ? u64(pos + 4) : v.getUint32(pos + 4)) / scale) * 1000 : 0;
      return ms > 0 && ms < 1e9 ? ms : null;
    } else at += length;
  }
  return null;
}

// ------------------------------------------------------------------------------------------------- Einfügen

/** So nennen Browser ein Bild aus der Zwischenablage, das keine Datei war (Bildschirmfoto, „Bild kopieren“). */
const NAMELESS_IMAGE = /^image\.(png|jpe?g|webp|gif|bmp|tiff?)$/i;

/**
 * Dateien oder Text einfügen? Word, Excel und Notizen legen zum Text ein Bild davon dazu, dann zählt der Text. Beim
 * Kopieren einer Datei steht dagegen oft ihr Name als Text dabei, bei „Bild kopieren“ manchmal die Adresse.
 */
export function pasteAsFiles(files: readonly { name: string }[], text: string): boolean {
  if (!files.length) return false;
  const s = text.trim();
  return !s || !files.every((f) => NAMELESS_IMAGE.test(f.name)) || files.some((f) => f.name === s) || /^https?:\/\/\S+$/i.test(s);
}

/** `image.png` → „Bild-2026-12-22-143005.png“ (Ortszeit), damit mehrere eingefügte Bilder unterscheidbar bleiben. */
export function pastedName(name: string, label: string, now: Date): string {
  if (name && !NAMELESS_IMAGE.test(name)) return name;
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
  return `${label}-${stamp}${/\.[^.]+$/.exec(name)?.[0].toLowerCase() ?? ''}`;
}

/** Höchstens `max` Aufgaben gleichzeitig, der Rest wartet in der Reihenfolge. */
export function limiter(max: number): <T>(job: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (job) => {
    if (running >= max) await new Promise<void>((go) => waiting.push(go));
    else running++;
    try {
      return await job();
    } finally {
      const next = waiting.shift(); // der Platz geht direkt weiter
      if (next) next();
      else running--;
    }
  };
}

/**
 * Vorschau einer Nachricht ohne Text (Chat-Liste, Antwort-Zitat), wie `attachment_preview` auf dem Server:
 * „📷 Foto“, „📷 3 Fotos“, „🎬 Video“, „📎 Datei“, „📎 3 Anhänge“. `kinds` kommt als Liste oder als `group_concat` (Komma).
 */
export function attachmentPreview(kinds: readonly string[] | string | null | undefined, locale: Locale = 'de'): string | null {
  const list = (typeof kinds === 'string' ? kinds.split(',') : (kinds ?? [])).filter(Boolean);
  if (!list.length) return null;
  const all = (kind: string) => list.every((k) => k === kind);
  const key = all('image') ? 'chat.preview.photo' : all('video') ? 'chat.preview.video' : 'chat.preview.file';
  return translate(locale, key, { count: list.length });
}

const UPLOAD_ERROR: Record<string, string> = {
  attachments_off: 'attachments.err.off',
  too_large: 'attachments.err.tooLarge',
  unsupported_type: 'attachments.err.type',
  invalid_file: 'attachments.err.invalid',
  image_too_large: 'attachments.err.pixels',
  route_too_large: 'attachments.err.points',
  upload_quota: 'attachments.err.quota',
  upload_busy: 'attachments.err.busy',
  module_disabled: 'attachments.err.off',
};
/** Dieselben Codes, wenn es um ein Video geht */
const VIDEO_ERROR: Record<string, string> = { unsupported_type: 'attachments.err.videoType', module_disabled: 'attachments.err.videoOff', video_too_large: 'attachments.err.videoTooBigNow' };

/** Hinweis zu einem Fehlercode des Upload-Endpunkts (Problem-JSON `code`). */
export function uploadErrorText(code: string | undefined, status: number, video = false): Msg {
  const key = code ? ((video ? VIDEO_ERROR[code] : undefined) ?? UPLOAD_ERROR[code]) : undefined;
  if (key) return msg(key);
  return status === 0 ? msg('attachments.err.offline') : msg('attachments.err.uploadFailed', { status });
}

const nf = (locale: Locale, digits = 0) => new Intl.NumberFormat(locale === 'en' ? 'en' : 'de-DE', { maximumFractionDigits: digits });

/** „950 B“, „12 KB“, „1,3 MB“ (1024er-Schritte, Dezimalzeichen der Sprache). */
export function fmtBytes(n: number, locale: Locale = 'de'): string {
  if (!Number.isFinite(n) || n < 0) return '';
  if (n < 1024) return `${nf(locale).format(n)} B`;
  if (n < 1024 * 1024) return `${nf(locale).format(Math.round(n / 1024))} KB`;
  const mb = n / (1024 * 1024);
  return `${nf(locale, mb < 10 ? 1 : 0).format(mb)} MB`;
}

/** „850 m“, „12,3 km“, „84 km“: ab 100 km ohne Nachkommastelle. */
export function fmtDistance(m: number, locale: Locale = 'de'): string {
  if (!Number.isFinite(m) || m < 0) return '';
  if (m < 1000) return `${nf(locale).format(Math.round(m))} m`;
  const km = m / 1000;
  return `${nf(locale, km >= 100 ? 0 : 1).format(km)} km`;
}

/** Höhenmeter: „1.150 hm“, englisch „1,150 m gain“ */
export const fmtAscent = (m: number, locale: Locale = 'de'): string => translate(locale, 'attachments.ascent', { n: nf(locale).format(Math.round(m)) });

export interface RouteStats {
  distance_m: number;
  ascent_m: number;
  is_loop: number | boolean | null;
}

/** Kennzahlen in einer Zeile: „84 km · 1.150 hm · Rundkurs“; ohne Höhendaten „keine Höhendaten“. */
export function routeSummary(r: RouteStats, hasElevation: boolean, locale: Locale = 'de'): string {
  const elevation = hasElevation ? fmtAscent(r.ascent_m, locale) : translate(locale, 'attachments.noElevation');
  const loop = r.is_loop ? translate(locale, 'attachments.loop') : null;
  return [fmtDistance(r.distance_m, locale), elevation, loop].filter(Boolean).join(' · ');
}

// ------------------------------------------------------------------------------------------------- Geometrie

export type LonLat = [number, number];
export type ProfilePoint = [number, number];

function parseJsonArray(raw: string | null | undefined): unknown[] {
  try {
    const v: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const isPair = (p: unknown): p is [number, number] =>
  Array.isArray(p) && p.length >= 2 && typeof p[0] === 'number' && typeof p[1] === 'number' && Number.isFinite(p[0]) && Number.isFinite(p[1]);

/** `[[lon, lat], …]` aus der Spalte `route.line`; ungültige Einträge entfallen. */
export const parseLine = (raw: string | null | undefined): LonLat[] => parseJsonArray(raw).filter(isPair).map((p) => [p[0], p[1]]);

/** `[[distanz_m, höhe_m], …]` aus der Spalte `route.profile`; leer heißt „keine Höhendaten“. */
export const parseProfile = (raw: string | null | undefined): ProfilePoint[] => parseJsonArray(raw).filter(isPair).map((p) => [p[0], p[1]]);

const r1 = (n: number) => Math.round(n * 10) / 10;
const path = (pts: [number, number][]) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${r1(x)} ${r1(y)}`).join(' ');

export interface ProjectedLine {
  /** SVG-Pfad `M x y L …` */
  d: string;
  start: [number, number] | null;
  end: [number, number] | null;
}

/**
 * Linie ohne Hintergrundkarte in eine Box einpassen: x = lon · cos(mittlere lat), y = lat (nach oben = Norden),
 * Seitenverhältnis bleibt erhalten, die Linie liegt mittig mit `pad` Rand.
 */
export function projectLine(line: LonLat[], width: number, height: number, pad = 8): ProjectedLine {
  if (line.length === 0) return { d: '', start: null, end: null };
  const meanLat = line.reduce((s, p) => s + p[1], 0) / line.length;
  const k = Math.cos((meanLat * Math.PI) / 180);
  const xs = line.map((p) => p[0] * k);
  const ys = line.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const spanX = Math.max(...xs) - minX;
  const spanY = Math.max(...ys) - minY;
  const availW = Math.max(width - 2 * pad, 1);
  const availH = Math.max(height - 2 * pad, 1);
  // Ein einzelner Punkt oder eine senkrechte/waagerechte Linie hat auf einer Achse keine Ausdehnung
  const scale = Math.min(spanX > 0 ? availW / spanX : Infinity, spanY > 0 ? availH / spanY : Infinity);
  const s = Number.isFinite(scale) ? scale : 1;
  const offX = pad + (availW - spanX * s) / 2;
  const offY = pad + (availH - spanY * s) / 2;
  const pts = line.map((_, i): [number, number] => [offX + (xs[i] - minX) * s, offY + (spanY - (ys[i] - minY)) * s]);
  return { d: path(pts), start: pts[0], end: pts[pts.length - 1] };
}

export interface ProfileShape {
  /** Linie der Höhe */
  d: string;
  /** Geschlossene Fläche unter der Linie */
  area: string;
  minEle: number;
  maxEle: number;
  totalM: number;
}

/** Höhenprofil in eine Box einpassen; flache Profile bekommen einen sichtbaren Höhenbereich. */
export function profileShape(profile: ProfilePoint[], width: number, height: number, pad = 6): ProfileShape | null {
  if (profile.length < 2) return null;
  const totalM = profile[profile.length - 1][0] - profile[0][0];
  const eles = profile.map((p) => p[1]);
  const minEle = Math.min(...eles);
  const maxEle = Math.max(...eles);
  const range = Math.max(maxEle - minEle, 10);
  const w = Math.max(width - 2 * pad, 1);
  const h = Math.max(height - 2 * pad, 1);
  const pts = profile.map((p): [number, number] => [pad + (totalM > 0 ? ((p[0] - profile[0][0]) / totalM) * w : 0), pad + h - ((p[1] - minEle) / range) * h]);
  const d = path(pts);
  const last = pts[pts.length - 1];
  return { d, area: `${d} L${r1(last[0])} ${r1(pad + h)} L${r1(pts[0][0])} ${r1(pad + h)} Z`, minEle, maxEle, totalM };
}

// ------------------------------------------------------------------------------------------------- Karte

/** `[west, süd, ost, nord]` wie MapLibre `fitBounds`. */
export type Bounds = [number, number, number, number];

/** Rechteck um die Linie; leer = null. */
export function boundsOf(line: LonLat[]): Bounds | null {
  if (line.length === 0) return null;
  let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lon, lat] of line) {
    w = Math.min(w, lon);
    e = Math.max(e, lon);
    s = Math.min(s, lat);
    n = Math.max(n, lat);
  }
  return [w, s, e, n];
}

/** Weiter darf der Treffpunkt von der Strecke nicht weg sein, sonst wäre auf der gemeinsamen Karte keines von beiden zu erkennen. */
const SHARED_MAP_M = 10_000;

/** Ausschnitt für Strecke und Treffpunkt in einer Karte; null, wenn beide besser eigene Karten haben. */
export function boundsWithPlace(line: LonLat[], place: LonLat): Bounds | null {
  if (!line.length || Math.min(...line.map((p) => haversine(p, place))) > SHARED_MAP_M) return null;
  return boundsOf([...line, place]);
}

const EARTH_M = 6371008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Abstand zweier Punkte in Metern (Haversine, wie `gpx._dist` auf dem Server). */
export function haversine(a: LonLat, b: LonLat): number {
  const dLat = rad(b[1] - a[1]);
  const dLon = rad(b[0] - a[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Zurückgelegte Meter bis zu jedem Punkt der Linie; `[0, …, gesamt]`. */
export function lineCumulative(line: LonLat[]): number[] {
  const cum: number[] = [];
  let d = 0;
  line.forEach((p, i) => {
    if (i > 0) d += haversine(line[i - 1], p);
    cum.push(d);
  });
  return cum;
}

/**
 * Punkt auf der Linie zu einer Distanz im Höhenprofil (Kopplung Profil ↔ Karte). Das Profil misst entlang der ganzen
 * Aufzeichnung, die Linie ist vereinfacht und damit kürzer: Die Distanz wird auf die Länge der Linie skaliert, damit
 * das Ende des Profils auf dem Ende der Linie landet.
 */
export function positionAtDistance(line: LonLat[], cum: number[], d: number, totalM: number): LonLat | null {
  if (line.length === 0 || cum.length !== line.length) return null;
  const lineM = cum[cum.length - 1];
  if (line.length === 1 || lineM <= 0 || totalM <= 0) return line[0];
  const target = Math.min(Math.max(d, 0), totalM) * (lineM / totalM);
  let hi = cum.findIndex((c) => c >= target);
  if (hi <= 0) return hi === 0 ? line[0] : line[line.length - 1];
  const lo = hi - 1;
  const span = cum[hi] - cum[lo];
  const f = span > 0 ? (target - cum[lo]) / span : 0;
  return [line[lo][0] + (line[hi][0] - line[lo][0]) * f, line[lo][1] + (line[hi][1] - line[lo][1]) * f];
}

/** Distanz und Höhe an einer Stelle des Profils; `fraction` 0 = Start, 1 = Ziel (Position des Fingers/Zeigers). */
export function profileAt(profile: ProfilePoint[], fraction: number): { distance: number; ele: number } | null {
  if (profile.length < 2) return null;
  const start = profile[0][0];
  const distance = start + Math.min(Math.max(fraction, 0), 1) * (profile[profile.length - 1][0] - start);
  const hi = Math.max(1, profile.findIndex((p) => p[0] >= distance));
  const [d0, e0] = profile[hi - 1];
  const [d1, e1] = profile[hi];
  const ele = d1 > d0 ? e0 + ((e1 - e0) * (distance - d0)) / (d1 - d0) : e1;
  return { distance: distance - start, ele };
}

export type MapPlatform = 'ios' | 'android' | 'web';

/**
 * Link „Route planen“ zu einem Ort: öffnet die Kartenapp des Systems (iOS Apple Karten, Android `geo:`). Im Browser
 * entscheidet das Gerät; am Desktop die Routenplanung von OpenStreetMap. Es wird nichts eingebettet.
 */
export function routePlanUrl(platform: MapPlatform, lat: number, lon: number, label: string, userAgent = ''): string {
  const at = `${lat.toFixed(6)},${lon.toFixed(6)}`;
  const apple = `https://maps.apple.com/?daddr=${at}&q=${encodeURIComponent(label)}`;
  const geo = `geo:${at}?q=${at}(${encodeURIComponent(label)})`;
  if (platform === 'ios') return apple;
  if (platform === 'android') return geo;
  if (/iPhone|iPad|iPod|Macintosh/.test(userAgent)) return apple;
  if (/Android/.test(userAgent)) return geo;
  return `https://www.openstreetmap.org/directions?route=%3B${encodeURIComponent(at)}`;
}

// ------------------------------------------------------------------------------------------------- Auswahl

export interface OwnedAttachment {
  id: string;
  owner_type: string;
  kind: string;
  sort?: number | null;
  route_status?: string | null;
}

/**
 * Anhänge eines Termins (F-EVT-10): Die des Events gelten für alle Termine; hat der Termin eigene Strecken (GPX),
 * ersetzen sie die Strecken des Events. Andere Dateien beider Ebenen bleiben. Eine unlesbare GPX-Datei (`failed`) ist
 * keine Strecke (wie die Benachrichtigung „Strecke geändert“ auf dem Server).
 */
export function mergeOccurrenceAttachments<T extends OwnedAttachment>(rows: T[]): T[] {
  const ownRoutes = rows.some((r) => r.owner_type === 'occurrence' && r.kind === 'gpx' && r.route_status !== 'failed');
  return rows.filter((r) => !(ownRoutes && r.owner_type === 'event' && r.kind === 'gpx'));
}

// ------------------------------------------------------------------------------------------------- Blättern

/** Was der Chat von einer Nachricht wissen muss, um ihre Bilder zu zeigen */
export interface ImageMessage {
  id: string;
  author_id: string | null;
  display_name: string | null;
  created_at: string;
  deleted_at: string | null;
  moderation_state: string;
  expires_at: string | null;
}

/**
 * Klappt der Chat die Nachricht für mich zu, und warum? Blockierte Personen, von mir Gemeldetes und Nachrichten in
 * Prüfung (F-CHAT-08 AK2, AK8), bis ich sie aufklappe. Dieselbe Regel gilt für die Bilder in der Großansicht.
 */
export function foldedAs(m: Pick<ImageMessage, 'deleted_at' | 'moderation_state'>, is: { mine: boolean; blocked: boolean; reported: boolean; revealed: boolean }): 'blocked' | 'reported' | 'review' | null {
  if (is.mine || is.revealed) return null;
  if (is.blocked) return 'blocked';
  if (m.deleted_at) return null;
  if (is.reported) return 'reported';
  return m.moderation_state === 'under_review' ? 'review' : null;
}

/** Zeigt der Chat die Anhänge der Nachricht überhaupt (nicht gelöscht, nicht von der Moderation entfernt)? */
export const showsAttachments = (m: Pick<ImageMessage, 'deleted_at' | 'moderation_state'>): boolean => !m.deleted_at && m.moderation_state !== 'removed' && m.moderation_state !== 'hidden';

/**
 * Bilder einer Unterhaltung zum Blättern: älteste zuerst, innerhalb einer Nachricht wie in der Galerie. Nur, was der Chat
 * auch zeigt, also ohne ausgeblendete Bilder anderer; das eigene bleibt, sonst verriete die Lücke die Meldung. `messages` darf Nachrichten doppelt enthalten (Gerät und Verlauf vom Server), die erste zählt.
 */
export function conversationImages<M extends ImageMessage, A extends { id: string; kind: string; review_state: string | null; created_by: string }>(
  messages: readonly M[],
  attachmentsOf: (m: M) => readonly A[] | undefined,
  view: { me: string; now: string; blocked: ReadonlySet<string>; reported: ReadonlySet<string>; reportedImages: ReadonlySet<string>; revealed: Readonly<Record<string, boolean>> },
): { message: M; image: A }[] {
  const seen = new Set<string>();
  return messages
    .filter((m) => {
      if (seen.has(m.id)) return false;
      seen.add(m.id);
      if (!showsAttachments(m) || (m.expires_at && m.expires_at <= view.now)) return false;
      return !foldedAs(m, { mine: m.author_id === view.me, blocked: !!m.author_id && view.blocked.has(m.author_id), reported: view.reported.has(m.id), revealed: !!view.revealed[m.id] });
    })
    .sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : a.created_at < b.created_at ? -1 : 1))
    .flatMap((message) => (attachmentsOf(message) ?? []).filter((a) => a.kind === 'image' && !view.reportedImages.has(a.id) && !isHeldFor(a, view.me)).map((image) => ({ message, image })));
}
