/**
 * Dateien (F-CHAT-03 AK7, F-EVT-10, F-MEM-04): Hochladen und Abruf-URLs. Beides nur online, ohne Command-Queue; das
 * Anhängen an einen Besitzer ist dagegen ein Command (`addAttachments` in core).
 *
 * Abruf-URLs sind 5 Minuten gültig (Videos zum Abspielen 15) und brauchen keinen Header. Der Cache hält sie je Anhang und
 * Variante bis kurz vor Ablauf, höchstens aber 5 Minuten: Ein Video braucht seine URL noch beim Abspielen. Gleichzeitige
 * Anfragen teilen sich eine Antwort.
 */
import { ACCEPT_ALL, ACCEPT_IMAGES, ACCEPT_VIDEOS, FACE_CHECK_MS, type FaceBox, type FileVariant, type Msg, msg, MsgError, parseFace, type UploadResult, translate, uploadErrorText } from '@clubforge/core';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { ActionSheetIOS, Alert, Linking, Platform } from 'react-native';

import type { AuthClient } from './auth/types';
import { ApiError, failure } from './auth/types';
import { prepareImage } from './image-prepare';
import { activeLocale } from './locale-active';
import { shareFile } from './share-file';
import { holdUpdate } from './pwa';

export { checkOriginal, IMAGE_SOURCE_BYTES } from './image-prepare';

const SAFETY_MS = 20_000;
const REUSE_MS = 5 * 60_000;
// Je Anmeldung: Zwei Vereine können dieselbe Kennung nennen, und die URL des einen gehört nicht in den anderen
let urls = new WeakMap<AuthClient, { cache: Map<string, { url: string; until: number }>; inflight: Map<string, Promise<string>> }>();

/** Abruf-URL eines Anhangs; `download` liefert eine URL mit Dateiname zum Herunterladen (wird nicht zwischengespeichert). */
export function fileUrl(auth: AuthClient, attachmentId: string, variant: FileVariant, download = false): Promise<string> {
  return signedUrl(auth, `${attachmentId}/${variant}`, `/api/v1/files/${attachmentId}/url?variant=${variant}&download=${download ? 1 : 0}`, download);
}

/** Abruf-URL des Bildes einer Linkvorschau; das Recht hängt an der Nachricht. */
export const linkImageUrl = (auth: AuthClient, messageId: string, image: string): Promise<string> =>
  signedUrl(auth, `${messageId}/link/${image}`, `/api/v1/messages/${messageId}/link-preview/url`);

function signedUrl(auth: AuthClient, what: string, path: string, download = false): Promise<string> {
  const key = `${what}/${download ? 1 : 0}`;
  let own = urls.get(auth);
  if (!own) urls.set(auth, (own = { cache: new Map(), inflight: new Map() }));
  const { cache, inflight } = own;
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return Promise.resolve(hit.url);
  const running = inflight.get(key);
  if (running) return running;
  const p = auth
    .apiGet<{ url: string; expires_at: string }>(path)
    .then((r) => {
      const now = Date.now();
      if (!download) cache.set(key, { url: r.url, until: Math.min((Date.parse(r.expires_at) || now + REUSE_MS) - SAFETY_MS, now + REUSE_MS) });
      return r.url;
    })
    .finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Nur für Tests */
export const clearFileUrlCache = () => void (urls = new WeakMap());

/** Gewählte Datei: im Web das `File` des Browsers, nativ eine lokale URI (Kamera, Mediathek oder Dateien). */
export interface PickedFile {
  name: string;
  /** 0, wenn das System die Größe nicht nennt (dann prüft nur der Server) */
  size: number;
  type: string;
  file?: File;
  uri?: string;
  /** Dauer eines Videos in ms, wenn das System sie nennt */
  duration?: number;
}

/** Abbruch mit Hinweis für die Person (z. B. Kamera nicht erlaubt); `useUploads` zeigt ihn an. */
export class PickNotice extends MsgError {}

/** Zu diesem Hinweis bietet `StagedList` die Einstellungen an: iOS fragt nach einer Absage nicht noch einmal. */
export const CAMERA_DENIED = 'attachments.err.camera';

/**
 * Vor dem Hochladen: HEIC/HEIF wird umgewandelt (der Server kennt kein HEIC), im Web werden große Bilder verkleinert;
 * sonst bleibt die Datei, wie sie ist. Wirft `MsgError`, wenn es nicht geht (im Web z. B. ein Browser ohne HEIC).
 */
export const prepareUpload = (file: PickedFile): Promise<PickedFile> => prepareImage(file);

/**
 * Lädt eine Datei hoch (roher Body, kein multipart). Wirft `ApiError` (Status 0 = keine Verbindung). Mit `original`
 * behält der Server ein Bild zusätzlich in voller Auflösung.
 */
export async function uploadFile(auth: AuthClient, file: PickedFile, opts: { purpose: 'attachment' | 'avatar'; original?: boolean; signal?: AbortSignal }): Promise<UploadResult> {
  let res: Response;
  try {
    // nativ: die lokale Datei als Blob lesen (fetch auf file://), dann wie im Web als Body senden
    const body = file.file ?? (await (await fetch(file.uri ?? '')).blob());
    res = await fetch(`${auth.apiBase}/api/v1/files?name=${encodeURIComponent(file.name)}&purpose=${opts.purpose}${opts.original ? '&original=1' : ''}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': file.type || 'application/octet-stream', ...(await auth.headers()) },
      body,
      signal: opts.signal,
    });
  } catch {
    throw new ApiError(0);
  }
  if (!res.ok) throw await failure(res);
  return (await res.json()) as UploadResult;
}

let uploads = 0;

/**
 * Lädt ein Video hoch (Quelle, der Server wandelt es nach dem Senden um). Mit XMLHttpRequest statt `fetch`: Nur das
 * meldet den Fortschritt, und nativ liest es die Datei direkt von der Platte, statt sie in den Speicher zu holen.
 */
export async function uploadVideo(auth: AuthClient, file: PickedFile, opts: { signal: AbortSignal; onProgress: (share: number) => void }): Promise<UploadResult> {
  const headers = await auth.headers();
  const hold = `upload-${++uploads}`;
  holdUpdate(hold, true);
  return new Promise<UploadResult>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `${auth.apiBase}/api/v1/files/videos?name=${encodeURIComponent(file.name)}`);
    for (const [k, v] of Object.entries({ 'Content-Type': 'application/octet-stream', ...headers })) x.setRequestHeader(k, v);
    x.upload.onprogress = (e) => e.lengthComputable && opts.onProgress(e.loaded / e.total);
    x.onerror = x.onabort = () => reject(new ApiError(0));
    x.onload = () => {
      let body: (UploadResult & { code?: string; detail?: string }) | null = null;
      try {
        body = JSON.parse(x.responseText);
      } catch {
        // Fehlerseite eines Proxys
      }
      if (x.status >= 200 && x.status < 300 && body) resolve(body);
      else reject(new ApiError(x.status, body?.code, body?.detail || undefined));
    };
    if (opts.signal.aborted) return reject(new ApiError(0));
    opts.signal.addEventListener('abort', () => x.abort());
    x.send(file.file ?? ({ uri: file.uri } as unknown as XMLHttpRequestBodyInit));
  }).finally(() => holdUpdate(hold, false));
}

/**
 * Wo ist auf diesem Bild ein Gesicht (F-MEM-04 AK3)? `null`: keins gefunden, `undefined`: unbekannt (ohne Verbindung, Fehler,
 * zu langsam). Wirft nie: Ohne Antwort geht es ohne Vorschlag weiter.
 */
export async function findFace(auth: AuthClient, small: () => Promise<PickedFile>): Promise<FaceBox | null | undefined> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      abort.abort();
      resolve(undefined);
    }, FACE_CHECK_MS);
  });
  const ask = async () => {
    const file = await small();
    const body = file.file ?? (await (await fetch(file.uri ?? '')).blob());
    const res = await fetch(`${auth.apiBase}/api/v1/files/face-check`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/octet-stream', ...(await auth.headers()) },
      body,
      signal: abort.signal,
    });
    return res.ok ? parseFace(await res.json()) : undefined;
  };
  try {
    return await Promise.race([ask().catch(() => undefined), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Hochgeladene Datei verwerfen, die niemand anhängt. Klappt es nicht, räumt der Server sie nach 7 Tagen. */
export const discardUpload = (auth: AuthClient, fileId: string): void => {
  auth.apiSend('DELETE', `/api/v1/files/uploads/${fileId}`).catch(() => undefined);
};

/** Hinweis zu einem fehlgeschlagenen Upload. */
export function uploadFailure(e: unknown, video = false): Msg {
  return e instanceof ApiError ? uploadErrorText(e.code, e.status, video) : uploadErrorText(undefined, 0);
}

/** Gibt es eine Kamera, die sich direkt öffnen lässt? Am Rechner zeigt der Browser trotz `capture` nur den Dateidialog. */
export const canTakePhoto = (): boolean => Platform.OS !== 'web' || (typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches);

/** Web: Dateidialog des Browsers; nativ: Kamera, Mediathek (expo-image-picker) und Dateien (expo-document-picker). */
export const canPickFiles = Platform.OS !== 'web' || typeof document !== 'undefined';

/**
 * Dateien wählen. Im Web der Dateidialog des Browsers; nativ zuerst die Quelle (Foto aufnehmen, Mediathek, Datei;
 * bei `accept = ACCEPT_IMAGES` ohne Datei), außer `source` nennt sie schon. `videos` bietet auch Videos an. Bei Abbruch
 * kommt eine leere Liste.
 */
export function pickFiles(opts: { accept?: string; multiple?: boolean; limit?: number; videos?: boolean; source?: 'camera' | 'library' } = {}): Promise<PickedFile[]> {
  if (Platform.OS !== 'web') return pickNative(opts.accept === ACCEPT_IMAGES, opts.multiple ?? true, opts.limit, opts.videos, opts.source);
  if (!canPickFiles) return Promise.resolve([]);
  return pickInBrowser(opts.videos ? { ...opts, accept: `${opts.accept ?? ACCEPT_ALL},${ACCEPT_VIDEOS}` } : opts).then((files) => files.map((f) => ({ name: f.name, size: f.size, type: f.type, file: f })));
}

/**
 * Öffnet den Dateidialog des Browsers über ein dynamisch angelegtes `<input type="file">` (so lässt es sich in E2E-Tests
 * über das `filechooser`-Ereignis bedienen).
 */
function pickInBrowser(opts: { accept?: string; multiple?: boolean; source?: 'camera' | 'library' }): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = opts.accept ?? ACCEPT_ALL;
    input.multiple = opts.multiple ?? true;
    if (opts.source === 'camera') input.capture = 'user';
    input.style.display = 'none';
    const done = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener('change', () => done(Array.from(input.files ?? [])));
    input.addEventListener('cancel', () => done([]));
    document.body.appendChild(input);
    input.click();
  });
}

type Source = 'camera' | 'library' | 'files';

/** Quelle wählen: iOS als Aktionsblatt, Android als Dialog (höchstens drei Knöpfe; Abbrechen durch Antippen daneben). */
function chooseSource(imagesOnly: boolean): Promise<Source | null> {
  const label = (key: string) => translate(activeLocale(), key);
  const options: [Source, string][] = [
    ['camera', label('attachments.pick.camera')],
    ['library', label('attachments.pick.library')],
    ...(imagesOnly ? [] : ([['files', label('attachments.pick.file')]] as [Source, string][])),
  ];
  return new Promise((resolve) => {
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions({ options: [...options.map(([, text]) => text), label('common.cancel')], cancelButtonIndex: options.length }, (i) =>
        resolve(options[i]?.[0] ?? null),
      );
      return;
    }
    Alert.alert(
      imagesOnly ? label('attachments.pick.chooseImage') : label('attachments.pick.attach'),
      undefined,
      options.map(([source, text]) => ({ text, onPress: () => resolve(source) })),
      { cancelable: true, onDismiss: () => resolve(null) },
    );
  });
}

// Bilder als JPEG: iOS exportiert HEIC beim Auswählen als JPEG (Compatible, quality < 1), der Server kennt kein HEIC;
// was trotzdem als HEIC ankommt (Dateien-App, Android-Galerie), wandelt `prepareUpload` um
const IMAGE_OPTIONS: ImagePicker.ImagePickerOptions = {
  mediaTypes: ['images'],
  quality: 0.9,
  exif: false,
  preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
};

function fromImage(a: ImagePicker.ImagePickerAsset, i: number): PickedFile {
  if (a.type === 'video') return { name: a.fileName || `Video-${i + 1}.mp4`, size: a.fileSize ?? 0, type: a.mimeType ?? 'video/mp4', uri: a.uri, duration: a.duration ?? undefined };
  const type = a.mimeType ?? 'image/jpeg';
  let name = a.fileName || `${translate(activeLocale(), 'attachments.pick.photoName')}-${new Date().toISOString().slice(0, 10)}-${i + 1}.jpg`;
  if (type === 'image/jpeg' && !/\.jpe?g$/i.test(name)) name = `${name.replace(/\.[^.]+$/, '')}.jpg`; // z. B. IMG_0001.HEIC
  return { name, size: a.fileSize ?? 0, type, uri: a.uri };
}

async function pickNative(imagesOnly: boolean, multiple: boolean, limit?: number, videos = false, given?: Source): Promise<PickedFile[]> {
  const source = given ?? (await chooseSource(imagesOnly));
  if (source === 'camera') {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) throw new PickNotice(msg(CAMERA_DENIED));
    // mit vorgegebener Quelle nur beim Profilbild: Da will man sich selbst sehen
    const r = await ImagePicker.launchCameraAsync({ ...IMAGE_OPTIONS, ...(given ? { cameraType: ImagePicker.CameraType.front } : {}) });
    return r.canceled ? [] : r.assets.map(fromImage);
  }
  if (source === 'library') {
    const r = await ImagePicker.launchImageLibraryAsync({
      ...IMAGE_OPTIONS,
      ...(videos ? { mediaTypes: ['images', 'videos'] } : {}),
      allowsMultipleSelection: multiple,
      ...(multiple && limit ? { selectionLimit: limit } : {}),
    });
    return r.canceled ? [] : r.assets.map(fromImage);
  }
  if (source === 'files') {
    // Typ prüft der Server am Inhalt; GPX hat auf Android oft keinen eigenen MIME-Typ
    const r = await DocumentPicker.getDocumentAsync({ type: '*/*', multiple, copyToCacheDirectory: true });
    return r.canceled ? [] : r.assets.map((a) => ({ name: a.name, size: a.size ?? 0, type: a.mimeType ?? 'application/octet-stream', uri: a.uri }));
  }
  return [];
}

/**
 * Herunterladen: Web über einen Anker (die URL liefert `Content-Disposition: attachment`), iOS über das Teilen-Blatt („Bild
 * sichern“, „In Dateien sichern“), Android im Browser. `name` trägt die Endung, an der iOS die Art der Datei erkennt.
 */
export async function saveFile(url: string, name: string): Promise<void> {
  if (Platform.OS === 'web') {
    const a = document.createElement('a');
    a.href = url;
    a.rel = 'noopener';
    a.download = '';
    document.body.appendChild(a);
    a.click();
    a.remove();
    return;
  }
  if (Platform.OS === 'ios') await shareFile(url, name);
  else await Linking.openURL(url);
}
