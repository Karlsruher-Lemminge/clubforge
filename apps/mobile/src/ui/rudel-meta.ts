/** Beschriftungen und Auswahllisten für Rudel/Gruppen (Begriff des Vereins: GroupTerms) (F-RUD-05: kuratierte Icons und Palette). */
import type { Capability, GroupTerms } from '@clubforge/core';

export const ICONS = [
  { key: 'schwimmen', label: 'Schwimmen', emoji: '🏊' },
  { key: 'rad', label: 'Rad', emoji: '🚴' },
  { key: 'laufen', label: 'Laufen', emoji: '🏃' },
  { key: 'langlauf', label: 'Langlauf', emoji: '⛷️' },
  { key: 'kraft', label: 'Kraft', emoji: '🏋️' },
  { key: 'allgemein', label: 'Allgemein', emoji: '💬' },
  { key: 'vorstand', label: 'Vorstand', emoji: '🏛️' },
] as const;

export const iconEmoji = (key?: string | null) => ICONS.find((i) => i.key === key)?.emoji ?? '💬';

export const PALETTE = ['#095291', '#021934', '#2a7fc1', '#3a9a5b', '#e0662b', '#8a5cc2', '#c23b5c', '#a0522d'];

export const VISIBILITY = {
  open: { label: 'Offen', hint: (g: GroupTerms) => `Alle sehen ${g.the.acc} und treten sofort bei.` },
  request: { label: 'Auf Anfrage', hint: (g: GroupTerms) => `Alle sehen ${g.the.acc}, ein ${g.compound}-Admin bestätigt den Beitritt.` },
  private: { label: 'Privat', hint: (g: GroupTerms) => `Unsichtbar, Beitritt nur durch Einladung eines ${g.compound}-Admins.` },
} as const;

export const CAPABILITY_LABEL: Record<Capability, string> = {
  EVENT_CREATE: 'Termine anlegen',
  TOPIC_CREATE: 'Themen anlegen',
  CHANNEL_POST: 'Im Kanal schreiben',
  POLL_CREATE: 'Umfragen anlegen',
  NEWS_POST: 'Neuigkeiten schreiben',
  MENTION_ALL: '@alle verwenden',
};
