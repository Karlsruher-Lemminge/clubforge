/**
 * Domänen-Hooks für Anhänge: lesen live aus der lokalen Datenbank; das Hochladen (`useUploads`) läuft online über REST
 * und stellt die Ergebnisse bereit, die danach per Command (`addAttachments`) angehängt werden.
 */
import {
  checkUploadSize,
  checkUploadType,
  checkVideo,
  limiter,
  mergeOccurrenceAttachments,
  type Msg,
  msg,
  MsgError,
  offersOriginal,
  Q_ATTACHMENTS_OF_CONVERSATION,
  Q_ATTACHMENTS_OF_OCCURRENCE,
  Q_ATTACHMENTS_OF_OWNER,
  type AttachmentKind,
  type AttachmentOwner,
  looksLikeImage,
  looksLikeVideo,
  type UploadResult,
  uuid7,
  videoDuration,
  type VideoStatus,
} from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { canPickFiles, checkOriginal, discardUpload, IMAGE_SOURCE_BYTES, type PickedFile, pickFiles, PickNotice, prepareUpload, uploadFailure, uploadFile, uploadVideo } from './files';
import { useSession } from './session';

/** Anhang mit der Strecke, falls es eine gibt (Spalten `route_*` sind sonst null). */
export interface AttachmentRow {
  id: string;
  file_id: string;
  owner_type: AttachmentOwner;
  owner_id: string;
  kind: AttachmentKind;
  mime: string;
  size: number;
  name: string;
  width: number | null;
  height: number | null;
  has_preview: number;
  sort: number;
  created_by: string;
  created_at: string;
  /** nicht `ok`: ausgeblendet; für andere ohne `name`, `mime` und Datei. NULL: lokal angelegt, noch nicht synchron */
  review_state: 'ok' | 'reported' | 'pending' | null;
  /** Nur bei Videos, auch wenn sie ausgeblendet sind; null: `attachment.add` ist noch nicht beim Server */
  video_status: VideoStatus | null;
  duration_ms: number | null;
  route_id: string | null;
  route_name: string | null;
  route_status: 'ok' | 'failed' | null;
  distance_m: number | null;
  ascent_m: number | null;
  descent_m: number | null;
  ele_min: number | null;
  ele_max: number | null;
  is_loop: number | null;
  start_lat: number | null;
  start_lon: number | null;
  end_lat: number | null;
  end_lon: number | null;
  /** JSON [[lon, lat], …] */
  line: string | null;
  /** JSON [[distanz_m, höhe_m], …] */
  profile: string | null;
  point_count: number | null;
  trimmed_m: number | null;
  route_had_timestamps: number | null;
  /** > 0: `attachment.add` ist noch nicht beim Server */
  pending: number;
}

/** Für andere ausgeblendet: gemeldet oder noch nicht freigegeben (Migration 0061). */
export const isHeld = (a: Pick<AttachmentRow, 'review_state'>): boolean => !!a.review_state && a.review_state !== 'ok';

/**
 * Was die hochladende Person erfährt: nur das Warten auf Freigabe. Eine Meldung nie, denn in einer Direktnachricht oder
 * nach einer Blockade verriete sie, wer gemeldet hat (F-CHAT-08 AK3).
 */
export const isWaiting = (a: Pick<AttachmentRow, 'review_state'>): boolean => a.review_state === 'pending';

export const useOwnerAttachments = (ownerType: AttachmentOwner, ownerId: string) => useQuery<AttachmentRow>(Q_ATTACHMENTS_OF_OWNER, [ownerType, ownerId]);

/** Anhänge von Termin und Event; eigene Strecken des Termins ersetzen die des Events (F-EVT-10). */
export function useOccurrenceAttachments(occurrenceId: string, eventId: string) {
  const q = useQuery<AttachmentRow>(Q_ATTACHMENTS_OF_OCCURRENCE, [occurrenceId, eventId]);
  const data = useMemo(() => mergeOccurrenceAttachments(q.data), [q.data]);
  return { ...q, data };
}

const signature = (rows: AttachmentRow[]) =>
  rows.map((r) => [r.id, r.name, r.pending, r.review_state, r.video_status, r.route_id, r.route_status, r.route_name, r.line?.length ?? 0].join(':')).join('|');

/**
 * Anhänge je Nachricht einer Unterhaltung. Die Listen bleiben identisch, solange sich ihr Inhalt nicht ändert, damit
 * die memoisierten Nachrichtenzeilen nicht bei jedem Sync neu zeichnen.
 */
export function useConversationAttachments(conversationId: string): ReadonlyMap<string, AttachmentRow[]> {
  const { data } = useQuery<AttachmentRow>(Q_ATTACHMENTS_OF_CONVERSATION, [conversationId]);
  const previous = useRef<Map<string, { sig: string; rows: AttachmentRow[] }>>(new Map());
  return useMemo(() => {
    const grouped = new Map<string, AttachmentRow[]>();
    for (const r of data) grouped.set(r.owner_id, [...(grouped.get(r.owner_id) ?? []), r]);
    const next = new Map<string, { sig: string; rows: AttachmentRow[] }>();
    const out = new Map<string, AttachmentRow[]>();
    for (const [id, rows] of grouped) {
      const sig = signature(rows);
      const old = previous.current.get(id);
      const keep = old && old.sig === sig ? old.rows : rows;
      next.set(id, { sig, rows: keep });
      out.set(id, keep);
    }
    previous.current = next;
    return out;
  }, [data]);
}

// ------------------------------------------------------------------------------------------------- Hochladen

export interface Staged {
  key: string;
  name: string;
  size: number;
  status: 'uploading' | 'done' | 'error';
  result?: UploadResult;
  error?: Msg;
  /** Web: Adresse des (verkleinerten) Bildes im Speicher */
  preview?: string;
  /** Schalter „Originalgröße“ (F-CHAT-03 AK7); fehlt, wenn es für die Datei keine gibt */
  original?: boolean;
  /** Warum es beim verkleinerten Bild bleibt */
  note?: Msg;
  /** Nur Videos: hochgeladener Anteil, 0 bis 1 */
  progress?: number;
  video?: boolean;
}

type Uploaded = Required<Pick<Staged, 'name' | 'size' | 'result'>>;

export interface PickOptions {
  accept?: string;
  multiple?: boolean;
  /** Wie viele Dateien noch hinzukommen dürfen; mehr gewählte werden abgewiesen. */
  slots?: number;
  purpose?: 'attachment' | 'avatar';
  /** Bilder mit Schalter „Originalgröße“ bleiben in der Liste und fehlen im Ergebnis: Der Aufrufer hängt sie nach einer Bestätigung an */
  hold?: boolean;
}

interface Live {
  preview?: string;
  done?: boolean;
  abort: AbortController;
  picked: PickedFile;
  purpose: 'attachment' | 'avatar';
  original?: boolean;
  /** Wartet in der Liste auf eine Bestätigung (`PickOptions.hold`) */
  held?: boolean;
  /** Schon hochgeladene Fassungen: Zurückschalten lädt nicht noch einmal */
  small?: Uploaded;
  full?: Uploaded;
  video?: UploadResult;
  /** Wird als Video hochgeladen */
  clip?: boolean;
}

// Der Server verarbeitet ohnehin nur zwei gleichzeitig; mehr parallel macht auf langsamen Leitungen alle langsam
const twoAtATime = limiter(2);

/**
 * Dateien wählen und sofort hochladen (nur online). `items` ist die Liste der gewählten Dateien mit Stand;
 * `pick` und `add` liefern zusätzlich die gelungenen Ergebnisse dieser Auswahl. Wer sofort anhängt (Termin, Profilbild), nutzt
 * den Rückgabewert und räumt mit `clear` auf; Formulare behalten `items` bis zum Senden. `videoSeconds` nimmt auch Videos
 * bis zu dieser Dauer an (nur im Chat), null keine.
 */
export function useUploads({ videoSeconds = null }: { videoSeconds?: number | null } = {}) {
  const { auth } = useSession();
  const [items, setItems] = useState<Staged[]>([]);
  const [notice, setNotice] = useState<Msg | null>(null);
  const alive = useRef(true);
  // Je Eintrag: Vorschau freigeben und Hochladen abbrechen
  const live = useRef(new Map<string, Live>());
  const session = useRef(auth);
  useEffect(() => {
    session.current = auth;
  }, [auth]);
  const release = useCallback((key: string, abort = true) => {
    const l = live.current.get(key);
    if (!l) return;
    if (l.preview) URL.revokeObjectURL(l.preview);
    if (abort) l.abort.abort();
    live.current.delete(key);
    const unused = l.original ? l.small : l.full; // die andere Fassung nach dem Umschalten
    if (unused) discardUpload(session.current, unused.result.file_id);
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Laufendes Hochladen nicht abbrechen: Wer sofort anhängt (Termin, Profilbild), wartet noch auf das Ergebnis.
      // Videos schon: Es gibt sie nur im Chat, und Ungesendetes läge bis zu 1 GB groß sieben Tage im Speicher.
      for (const [key, l] of [...live.current]) {
        if (l.video) discardUpload(session.current, l.video.file_id);
        release(key, !!l.clip);
      }
    };
  }, [release]);

  const patch = useCallback((key: string, p: Partial<Staged>) => {
    if (alive.current) setItems((cur) => cur.map((i) => (i.key === key ? { ...i, ...p } : i)));
  }, []);

  /** Ein Video wird nicht vorbereitet: Umwandeln kann es nur der Server. */
  const uploadClip = useCallback(
    async (key: string, entry: Live, signal: AbortSignal, maxSeconds: number): Promise<UploadResult | null> => {
      const { picked } = entry;
      entry.clip = true;
      const show = (p: Partial<Staged>) => {
        if (!signal.aborted) patch(key, p);
      };
      try {
        const { file } = picked;
        const ms = picked.duration ?? (file ? await videoDuration(file.size, async (from, to) => new Uint8Array(await file.slice(from, to).arrayBuffer())).catch(() => null) : null);
        const problem = checkVideo(picked.size, ms, maxSeconds);
        if (problem) {
          show({ status: 'error', error: problem });
          return null;
        }
        let shown = 0;
        const result = await uploadVideo(auth, picked, {
          signal,
          onProgress: (progress) => {
            if (progress - shown < 0.01) return; // nicht bei jedem Paket neu zeichnen
            shown = progress;
            show({ progress });
          },
        });
        entry.video = result;
        if (signal.aborted) discardUpload(auth, result.file_id);
        else entry.done = true;
        show({ status: 'done', name: result.name, size: result.size, result });
        return result;
      } catch (e) {
        show({ status: 'error', error: uploadFailure(e, true) });
        return null;
      }
    },
    [auth, patch],
  );

  /** Eine Datei vorbereiten und hochladen. `signal` gehört zu genau diesem Versuch: Nach dem Umschalten zählt er nicht mehr. */
  const upload = useCallback(
    async (key: string, entry: Live, signal: AbortSignal, original = false): Promise<UploadResult | null> => {
      const { picked } = entry;
      const show = (p: Partial<Staged>) => {
        if (!signal.aborted) patch(key, p);
      };
      const fail = (error: Msg) => {
        show({ status: 'error', error });
        return null;
      };
      if (signal.aborted) return null; // entfernt oder umgeschaltet, während die Datei noch gewartet hat
      if (videoSeconds !== null && looksLikeVideo(picked.name, picked.type)) return uploadClip(key, entry, signal, videoSeconds);
      const tooBig = checkUploadType(picked.name, picked.type) ?? checkUploadSize(picked.name, picked.size, picked.type, IMAGE_SOURCE_BYTES);
      if (tooBig) return fail(tooBig);
      let f: PickedFile;
      try {
        f = original ? picked : await prepareUpload(picked);
      } catch (e) {
        return fail(e instanceof MsgError ? e.msg : msg('attachments.err.heic'));
      }
      if (!entry.preview && live.current.has(key) && f.file && looksLikeImage(f.name, f.type)) entry.preview = URL.createObjectURL(f.file);
      show({ name: f.name, size: f.size, preview: entry.preview });
      const stillTooBig = checkUploadSize(f.name, f.size, f.type);
      if (stillTooBig) return fail(stillTooBig);
      if (signal.aborted) return null;
      try {
        const result = await uploadFile(auth, f, { purpose: entry.purpose, original, signal });
        const uploaded: Uploaded = { name: result.name, size: f.size, result };
        const kept = original && !!result.original_size;
        entry[kept ? 'full' : 'small'] = uploaded;
        if (!signal.aborted) {
          entry.done = true;
          entry.original = kept;
        }
        show({ status: 'done', ...uploaded, ...(original && !kept ? { original: false, note: msg('attachments.err.originalFormat') } : {}) });
        return result;
      } catch (e) {
        return fail(uploadFailure(e));
      }
    },
    [auth, patch, uploadClip, videoSeconds],
  );

  /** „Originalgröße“ umschalten: lädt das Bild in der anderen Fassung hoch. Geht es nicht, nennt `note` den Grund. */
  const setOriginal = useCallback(
    async (key: string, original: boolean) => {
      const entry = live.current.get(key);
      if (!entry) return;
      const problem = original ? await checkOriginal(entry.picked) : null;
      if (live.current.get(key) !== entry) return; // inzwischen entfernt oder gesendet
      patch(key, { note: problem ?? undefined });
      if (problem) return;
      entry.abort.abort();
      entry.abort = new AbortController();
      const { signal } = entry.abort;
      const before = original ? entry.full : entry.small;
      entry.done = !!before;
      entry.original = original;
      patch(key, { original, error: undefined, ...(before ? { status: 'done', ...before } : { status: 'uploading', result: undefined }) });
      if (!before) await twoAtATime(() => upload(key, entry, signal, original));
    },
    [patch, upload],
  );

  /** Dateien hochladen, die schon da sind (eingefügt, hineingezogen oder gewählt). */
  const add = useCallback(
    async (chosen: PickedFile[], opts: Pick<PickOptions, 'slots' | 'purpose' | 'hold'> = {}): Promise<UploadResult[]> => {
      setNotice(null);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setNotice(msg('attachments.err.offline'));
        return [];
      }
      if (!chosen.length || !alive.current) return [];
      const slots = opts.slots ?? Infinity;
      const accepted = chosen.slice(0, Math.max(slots, 0));
      if (chosen.length > accepted.length) setNotice(slots <= 0 ? msg('attachments.err.noMore') : slots === 1 ? msg('attachments.err.oneMore') : msg('attachments.err.slots', { count: slots }));
      const purpose = opts.purpose ?? 'attachment';
      const staged = accepted.map((f): Staged => ({
        key: uuid7(),
        name: f.name,
        size: f.size,
        status: 'uploading',
        ...(videoSeconds !== null && looksLikeVideo(f.name, f.type) ? { video: true } : {}),
        ...(purpose === 'attachment' && offersOriginal(f.name, f.type) ? { original: false } : {}),
      }));
      const entries = staged.map((s, i) => {
        const entry: Live = { abort: new AbortController(), picked: accepted[i], purpose, held: opts.hold && s.original !== undefined };
        live.current.set(s.key, entry);
        return entry;
      });
      setItems((cur) => [...cur, ...staged]);
      const results = await Promise.all(
        entries.map((entry, i) => {
          const { signal } = entry.abort;
          return twoAtATime(() => upload(staged[i].key, entry, signal));
        }),
      );
      return results.filter((r, i): r is UploadResult => !!r && !entries[i].held);
    },
    [upload, videoSeconds],
  );

  const pick = useCallback(
    async (opts: PickOptions = {}): Promise<UploadResult[]> => {
      setNotice(null);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setNotice(msg('attachments.err.offline')); // schon vor dem Dateidialog
        return [];
      }
      try {
        return await add(await pickFiles({ accept: opts.accept, multiple: opts.multiple, limit: opts.slots, videos: videoSeconds !== null }), opts);
      } catch (e) {
        setNotice(e instanceof PickNotice ? e.msg : msg('attachments.err.pickFailed'));
        return [];
      }
    },
    [add, videoSeconds],
  );

  const remove = useCallback(
    (key: string) => {
      const video = live.current.get(key)?.video;
      if (video) discardUpload(session.current, video.file_id); // groß: nicht sieben Tage im Kontingent liegen lassen
      release(key);
      setItems((cur) => cur.filter((i) => i.key !== key));
    },
    [release],
  );
  /** Erledigte Einträge entfernen, nachdem sie angehängt wurden. Fehler und Wartendes (`hold`) bleiben sichtbar. */
  const dropDone = useCallback(() => {
    for (const [key, l] of [...live.current]) if (l.done && !l.held) release(key);
    setItems((cur) => cur.filter((i) => i.status !== 'done' || live.current.has(i.key)));
  }, [release]);
  const clear = useCallback(() => {
    for (const key of [...live.current.keys()]) release(key);
    setItems([]);
    setNotice(null);
  }, [release]);
  const uploaded = useMemo(() => items.flatMap((i) => (i.status === 'done' && i.result ? [i.result] : [])), [items]);
  return { items, uploaded, busy: items.some((i) => i.status === 'uploading'), notice, setNotice, pick, add, setOriginal, remove, dropDone, clear, canPick: canPickFiles };
}

export type Uploads = ReturnType<typeof useUploads>;
