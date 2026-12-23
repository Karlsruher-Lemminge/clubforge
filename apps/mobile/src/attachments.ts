/**
 * Domänen-Hooks für Anhänge: lesen live aus der lokalen Datenbank; das Hochladen (`useUploads`) läuft online über REST
 * und stellt die Ergebnisse bereit, die danach per Command (`addAttachments`) angehängt werden.
 */
import {
  checkUploadSize,
  checkUploadType,
  limiter,
  mergeOccurrenceAttachments,
  type Msg,
  msg,
  MsgError,
  Q_ATTACHMENTS_OF_CONVERSATION,
  Q_ATTACHMENTS_OF_OCCURRENCE,
  Q_ATTACHMENTS_OF_OWNER,
  type AttachmentKind,
  type AttachmentOwner,
  looksLikeImage,
  type UploadResult,
  uuid7,
} from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { canPickFiles, IMAGE_SOURCE_BYTES, type PickedFile, pickFiles, PickNotice, prepareUpload, uploadFailure, uploadFile } from './files';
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
  rows.map((r) => [r.id, r.name, r.pending, r.review_state, r.route_id, r.route_status, r.route_name, r.line?.length ?? 0].join(':')).join('|');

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
}

export interface PickOptions {
  accept?: string;
  multiple?: boolean;
  /** Wie viele Dateien noch hinzukommen dürfen; mehr gewählte werden abgewiesen. */
  slots?: number;
  purpose?: 'attachment' | 'avatar';
}

interface Live {
  preview?: string;
  done?: boolean;
  abort: AbortController;
}

// Der Server verarbeitet ohnehin nur zwei gleichzeitig; mehr parallel macht auf langsamen Leitungen alle langsam
const twoAtATime = limiter(2);

/**
 * Dateien wählen und sofort hochladen (nur online). `items` ist die Liste der gewählten Dateien mit Stand;
 * `pick` und `add` liefern zusätzlich die gelungenen Ergebnisse dieser Auswahl. Wer sofort anhängt (Termin, Profilbild), nutzt
 * den Rückgabewert und räumt mit `clear` auf; Formulare behalten `items` bis zum Senden.
 */
export function useUploads() {
  const { auth } = useSession();
  const [items, setItems] = useState<Staged[]>([]);
  const [notice, setNotice] = useState<Msg | null>(null);
  const alive = useRef(true);
  // Je Eintrag: Vorschau freigeben und Hochladen abbrechen
  const live = useRef(new Map<string, Live>());
  const release = useCallback((key: string, abort = true) => {
    const l = live.current.get(key);
    if (!l) return;
    if (l.preview) URL.revokeObjectURL(l.preview);
    if (abort) l.abort.abort();
    live.current.delete(key);
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      // Laufendes Hochladen nicht abbrechen: Wer sofort anhängt (Termin, Profilbild), wartet noch auf das Ergebnis
      for (const key of [...live.current.keys()]) release(key, false);
    };
  }, [release]);

  const patch = useCallback((key: string, p: Partial<Staged>) => {
    if (alive.current) setItems((cur) => cur.map((i) => (i.key === key ? { ...i, ...p } : i)));
  }, []);

  /** Dateien hochladen, die schon da sind (eingefügt, hineingezogen oder gewählt). */
  const add = useCallback(
    async (chosen: PickedFile[], opts: Pick<PickOptions, 'slots' | 'purpose'> = {}): Promise<UploadResult[]> => {
      setNotice(null);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setNotice(msg('attachments.err.offline'));
        return [];
      }
      if (!chosen.length || !alive.current) return [];
      const slots = opts.slots ?? Infinity;
      const accepted = chosen.slice(0, Math.max(slots, 0));
      if (chosen.length > accepted.length) setNotice(slots <= 0 ? msg('attachments.err.noMore') : slots === 1 ? msg('attachments.err.oneMore') : msg('attachments.err.slots', { count: slots }));
      const staged = accepted.map((f): Staged => ({ key: uuid7(), name: f.name, size: f.size, status: 'uploading' }));
      const entries = staged.map((s) => {
        const entry: Live = { abort: new AbortController() };
        live.current.set(s.key, entry);
        return entry;
      });
      setItems((cur) => [...cur, ...staged]);
      const upload = async (picked: PickedFile, i: number): Promise<UploadResult | null> => {
        const key = staged[i].key;
        const entry = entries[i];
        const { signal } = entry.abort;
        if (signal.aborted) return null; // entfernt, während die Datei noch gewartet hat
        const tooBig = checkUploadType(picked.name, picked.type) ?? checkUploadSize(picked.name, picked.size, picked.type, IMAGE_SOURCE_BYTES);
        if (tooBig) {
          patch(key, { status: 'error', error: tooBig });
          return null;
        }
        let f: PickedFile;
        try {
          f = await prepareUpload(picked);
        } catch (e) {
          patch(key, { status: 'error', error: e instanceof MsgError ? e.msg : msg('attachments.err.heic') });
          return null;
        }
        if (live.current.has(key) && f.file && looksLikeImage(f.name, f.type)) entry.preview = URL.createObjectURL(f.file);
        patch(key, { name: f.name, size: f.size, preview: entry.preview });
        const stillTooBig = checkUploadSize(f.name, f.size, f.type);
        if (stillTooBig) {
          patch(key, { status: 'error', error: stillTooBig });
          return null;
        }
        if (signal.aborted) return null;
        try {
          const result = await uploadFile(auth, f, opts.purpose ?? 'attachment', signal);
          entry.done = true;
          patch(key, { status: 'done', result, name: result.name });
          return result;
        } catch (e) {
          patch(key, { status: 'error', error: uploadFailure(e) });
          return null;
        }
      };
      const results = await Promise.all(accepted.map((f, i) => twoAtATime(() => upload(f, i))));
      return results.filter((r): r is UploadResult => !!r);
    },
    [auth, patch],
  );

  const pick = useCallback(
    async (opts: PickOptions = {}): Promise<UploadResult[]> => {
      setNotice(null);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setNotice(msg('attachments.err.offline')); // schon vor dem Dateidialog
        return [];
      }
      try {
        return await add(await pickFiles({ accept: opts.accept, multiple: opts.multiple, limit: opts.slots }), opts);
      } catch (e) {
        setNotice(e instanceof PickNotice ? e.msg : msg('attachments.err.pickFailed'));
        return [];
      }
    },
    [add],
  );

  const remove = useCallback(
    (key: string) => {
      release(key);
      setItems((cur) => cur.filter((i) => i.key !== key));
    },
    [release],
  );
  /** Erledigte Einträge entfernen (Fehler bleiben sichtbar), z. B. nachdem sie angehängt wurden. */
  const dropDone = useCallback(() => {
    for (const [key, l] of [...live.current]) if (l.done) release(key);
    setItems((cur) => cur.filter((i) => i.status !== 'done'));
  }, [release]);
  const clear = useCallback(() => {
    for (const key of [...live.current.keys()]) release(key);
    setItems([]);
    setNotice(null);
  }, [release]);
  const uploaded = useMemo(() => items.flatMap((i) => (i.status === 'done' && i.result ? [i.result] : [])), [items]);
  return { items, uploaded, busy: items.some((i) => i.status === 'uploading'), notice, setNotice, pick, add, remove, dropDone, clear, canPick: canPickFiles };
}

export type Uploads = ReturnType<typeof useUploads>;
