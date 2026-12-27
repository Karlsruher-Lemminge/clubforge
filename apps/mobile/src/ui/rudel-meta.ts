/** Beschriftungen und Auswahllisten für Rudel/Gruppen (Begriff des Vereins: GroupTerms) (F-RUD-05: Palette, Symbole in `group-icon.tsx`). */
import { fmtTerms, translate, type Capability, type GroupTerms } from '@clubforge/core';

import { activeLocale } from '../locale-active';

/** Text zur aktiven Sprache. `.label` bleibt ein String, der Kalender liest es so. */
function text(key: string): string {
  return translate(activeLocale(), key);
}

export const iconLabel = (key: string): string => text(`rudel.icons.${key}`);
export const iconWords = (key: string): string => text(`rudel.iconWords.${key}`);

export const PALETTE = ['#095291', '#021934', '#2a7fc1', '#3a9a5b', '#e0662b', '#8a5cc2', '#c23b5c', '#a0522d', '#f49c3c', '#f4c444', '#9c9c3c', '#446c2c', '#54bcd4', '#ec5484'];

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
