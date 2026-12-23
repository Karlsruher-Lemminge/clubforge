/**
 * Dateien in den Chat einfügen (Strg+V) oder hineinziehen (Web). Hört am Dokument, damit es auch klappt, wenn das
 * Eingabefeld gerade keinen Fokus hat; react-native-web reicht `onPaste` ohnehin nicht durch.
 */
import { msg, type Msg, pasteAsFiles, pastedName } from '@clubforge/core';
import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

import type { PickedFile } from '../files';
import { useI18n } from '../i18n';

interface Options {
  /** Eingabefeld der Unterhaltung; fehlt es (kein Schreibrecht), nimmt der Chat nichts an. */
  field: () => HTMLElement | null;
  onFiles: (files: PickedFile[]) => void;
  onNotice: (m: Msg) => void;
}

const isEditable = (el: Element | null) => !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || (el as HTMLElement).isContentEditable);
/** Unterhaltungen in anderen Tabs und verdeckten Ansichten bleiben eingehängt, sind aber nicht gezeichnet. */
const visible = (el: HTMLElement | null): el is HTMLElement => !!el && el.getClientRects().length > 0;
const hasFiles = (d: DataTransfer | null) => !!d && Array.from(d.types).includes('Files');

/** Liefert, ob gerade Dateien über dem Fenster schweben. */
export function useFileDrop(options: Options): boolean {
  const { t: tr } = useI18n();
  const [over, setOver] = useState(false);
  const current = useRef({ ...options, tr });
  current.current = { ...options, tr };

  useEffect(() => {
    if (Platform.OS !== 'web') return;
    const take = (files: File[]) => {
      const label = current.current.tr('attachments.pick.pastedName');
      current.current.onFiles(files.map((f) => ({ name: pastedName(f.name, label, new Date()), size: f.size, type: f.type, file: f })));
    };
    const onPaste = (e: ClipboardEvent) => {
      const field = current.current.field();
      if (e.defaultPrevented || !visible(field)) return;
      const target = document.activeElement;
      if (target !== field && isEditable(target)) return; // z. B. das Suchfeld
      const files = Array.from(e.clipboardData?.files ?? []);
      const text = e.clipboardData?.getData('text/plain') ?? '';
      // Manche Browser melden ein Bild, geben es aber nicht heraus (WebKit unter Linux): nicht stumm bleiben
      if (!files.length && !text && hasFiles(e.clipboardData)) current.current.onNotice(msg('attachments.err.pasteEmpty'));
      if (!pasteAsFiles(files, text)) return;
      e.preventDefault();
      take(files);
    };
    // Ein Bild aus der App selbst zählt für den Browser auch als Datei, ist hier aber nicht gemeint
    let ownDrag = false;
    const onDragStart = () => void (ownDrag = true);
    const onDragEnd = () => void (ownDrag = false);
    const onDragOver = (e: DragEvent) => {
      const field = current.current.field();
      if (ownDrag || !hasFiles(e.dataTransfer) || !visible(field)) return;
      e.preventDefault(); // sonst öffnet der Browser die Datei und verlässt die App
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      setOver(true);
    };
    const onDragLeave = (e: DragEvent) => {
      if (!e.relatedTarget) setOver(false); // Fenster verlassen, nicht nur ein Element
    };
    const onDrop = (e: DragEvent) => {
      setOver(false);
      if (ownDrag || !hasFiles(e.dataTransfer) || !visible(current.current.field())) return;
      e.preventDefault();
      const data = e.dataTransfer!;
      const items = Array.from(data.items).filter((i) => i.kind === 'file');
      const folder = items.some((i) => i.webkitGetAsEntry?.()?.isDirectory);
      if (folder) current.current.onNotice(msg('attachments.err.folder'));
      else take(Array.from(data.files));
    };
    document.addEventListener('paste', onPaste);
    document.addEventListener('dragstart', onDragStart);
    document.addEventListener('dragend', onDragEnd);
    document.addEventListener('dragover', onDragOver);
    document.addEventListener('dragleave', onDragLeave);
    document.addEventListener('drop', onDrop);
    return () => {
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('dragstart', onDragStart);
      document.removeEventListener('dragend', onDragEnd);
      document.removeEventListener('dragover', onDragOver);
      document.removeEventListener('dragleave', onDragLeave);
      document.removeEventListener('drop', onDrop);
    };
  }, []);
  return over;
}
