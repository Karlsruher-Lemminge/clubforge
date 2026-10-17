/** Beschriftungen und Auswahllisten für Rudel/Gruppen (Begriff des Vereins: GroupTerms) (F-RUD-05: kuratierte Icons und Palette). */
import { fmtTerms, translate, type Capability, type GroupTerms } from '@clubforge/core';

import { activeLocale } from '../locale-active';

/** Text zur aktiven Sprache. `.label` bleibt ein String, der Kalender liest es so. */
function text(key: string): string {
  return translate(activeLocale(), key);
}

function iconLabel(key: string): string {
  return text(`rudel.icons.${key}`);
}

export const ICONS = [
  { key: 'schwimmen', emoji: '🏊', get label() { return iconLabel('schwimmen'); } },
  { key: 'rad', emoji: '🚴', get label() { return iconLabel('rad'); } },
  { key: 'laufen', emoji: '🏃', get label() { return iconLabel('laufen'); } },
  { key: 'langlauf', emoji: '⛷️', get label() { return iconLabel('langlauf'); } },
  { key: 'kraft', emoji: '🏋️', get label() { return iconLabel('kraft'); } },
  { key: 'allgemein', emoji: '💬', get label() { return iconLabel('allgemein'); } },
  { key: 'vorstand', emoji: '🏛️', get label() { return iconLabel('vorstand'); } },
];

export const iconEmoji = (key?: string | null): string => ICONS.find((i) => i.key === key)?.emoji ?? '💬';

export const PALETTE = ['#095291', '#021934', '#2a7fc1', '#3a9a5b', '#e0662b', '#8a5cc2', '#c23b5c', '#a0522d'];

export const VISIBILITY = {
  open: {
    get label() { return text('rudel.visibility.open'); },
    hint(g: GroupTerms): string { return fmtTerms(text('rudel.visibility.openHint'), g); },
  },
  request: {
    get label() { return text('rudel.visibility.request'); },
    hint(g: GroupTerms): string { return fmtTerms(text('rudel.visibility.requestHint'), g); },
  },
  private: {
    get label() { return text('rudel.visibility.private'); },
    hint(g: GroupTerms): string { return fmtTerms(text('rudel.visibility.privateHint'), g); },
  },
};

function capabilityLabel(cap: Capability): string {
  return text(`rudel.cap.${cap}`);
}

export const CAPABILITY_LABEL: Record<Capability, string> = {
  get EVENT_CREATE() { return capabilityLabel('EVENT_CREATE'); },
  get TOPIC_CREATE() { return capabilityLabel('TOPIC_CREATE'); },
  get CHANNEL_POST() { return capabilityLabel('CHANNEL_POST'); },
  get POLL_CREATE() { return capabilityLabel('POLL_CREATE'); },
  get NEWS_POST() { return capabilityLabel('NEWS_POST'); },
  get MENTION_ALL() { return capabilityLabel('MENTION_ALL'); },
};
