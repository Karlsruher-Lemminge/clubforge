/**
 * Domänen-Hooks für Anhänge: lesen live aus der lokalen Datenbank; das Hochladen (`useUploads`) läuft online über REST
 * und stellt die Ergebnisse bereit, die danach per Command (`addAttachments`) angehängt werden.
 */
import {
  checkUploadSize,
  mergeOccurrenceAttachments,
  type Msg,
  msg,
  MsgError,
  Q_ATTACHMENTS_OF_CONVERSATION,
  Q_ATTACHMENTS_OF_OCCURRENCE,
  Q_ATTACHMENTS_OF_OWNER,
  type AttachmentKind,
  type AttachmentOwner,
  type UploadResult,
  uuid7,
} from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { canPickFiles, type PickedFile, pickFiles, PickNotice, prepareUpload, uploadFailure, uploadFile } from './files';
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

/** Für andere ausgeblendet: gemeldet oder noch nicht freigegeben (Migration 0049). */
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
}

export interface PickOptions {
  accept?: string;
  multiple?: boolean;
  /** Wie viele Dateien noch hinzukommen dürfen; mehr gewählte werden abgewiesen. */
  slots?: number;
  purpose?: 'attachment' | 'avatar';
}

/**
 * Dateien wählen und sofort hochladen (nur online). `items` ist die Liste der gewählten Dateien mit Stand;
 * `pick` liefert zusätzlich die gelungenen Ergebnisse dieser Auswahl. Wer sofort anhängt (Termin, Profilbild), nutzt
 * den Rückgabewert und räumt mit `clear` auf; Formulare behalten `items` bis zum Senden.
 */
export function useUploads() {
  const { auth } = useSession();
  const [items, setItems] = useState<Staged[]>([]);
  const [notice, setNotice] = useState<Msg | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const patch = useCallback((key: string, p: Partial<Staged>) => {
    if (alive.current) setItems((cur) => cur.map((i) => (i.key === key ? { ...i, ...p } : i)));
  }, []);

  const pick = useCallback(
    async (opts: PickOptions = {}): Promise<UploadResult[]> => {
      setNotice(null);
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setNotice(msg('attachments.err.offline'));
        return [];
      }
      let chosen: PickedFile[];
      try {
        chosen = await pickFiles({ accept: opts.accept, multiple: opts.multiple, limit: opts.slots });
      } catch (e) {
        setNotice(e instanceof PickNotice ? e.msg : msg('attachments.err.pickFailed'));
        return [];
      }
      if (!chosen.length || !alive.current) return [];
      const slots = opts.slots ?? Infinity;
      const accepted = chosen.slice(0, Math.max(slots, 0));
      if (chosen.length > accepted.length) setNotice(slots <= 0 ? msg('attachments.err.noMore') : slots === 1 ? msg('attachments.err.oneMore') : msg('attachments.err.slots', { count: slots }));
      const staged = accepted.map((f): Staged => ({ key: uuid7(), name: f.name, size: f.size, status: 'uploading' }));
      setItems((cur) => [...cur, ...staged]);
      const results = await Promise.all(
        accepted.map(async (picked, i) => {
          const key = staged[i].key;
          const tooBig = checkUploadSize(picked.name, picked.size, picked.type);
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
          if (f !== picked) {
            patch(key, { name: f.name, size: f.size });
            const converted = checkUploadSize(f.name, f.size, f.type);
            if (converted) {
              patch(key, { status: 'error', error: converted });
              return null;
            }
          }
          try {
            const result = await uploadFile(auth, f, opts.purpose ?? 'attachment');
            patch(key, { status: 'done', result, name: result.name });
            return result;
          } catch (e) {
            patch(key, { status: 'error', error: uploadFailure(e) });
            return null;
          }
        }),
      );
      return results.filter((r): r is UploadResult => !!r);
    },
    [auth, patch],
  );

  const remove = useCallback((key: string) => setItems((cur) => cur.filter((i) => i.key !== key)), []);
  /** Erledigte Einträge entfernen (Fehler bleiben sichtbar), z. B. nachdem sie angehängt wurden. */
  const dropDone = useCallback(() => setItems((cur) => cur.filter((i) => i.status !== 'done')), []);
  const clear = useCallback(() => {
    setItems([]);
    setNotice(null);
  }, []);
  const uploaded = useMemo(() => items.flatMap((i) => (i.status === 'done' && i.result ? [i.result] : [])), [items]);
  return { items, uploaded, busy: items.some((i) => i.status === 'uploading'), notice, setNotice, pick, remove, dropDone, clear, canPick: canPickFiles };
}

export type Uploads = ReturnType<typeof useUploads>;
