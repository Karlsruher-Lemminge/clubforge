/**
 * Link teilen und Termin in den eigenen Kalender aus dem Blatt einer Terminzeile (`ui/row-answers.tsx`, nur App). Am Termin
 * selbst macht das `ShareOccurrence` (`ui/export.tsx`), das eigenen Knopf und eigenes Blatt mitbringt.
 */
import { dateLocale, fmtDayLong, fmtTime, type IcsOccurrence, occurrenceIcs } from '@clubforge/core';
import { Platform, Share } from 'react-native';

import { useClubs } from '../../clubs/context';
import { useI18n } from '../../i18n';
import { shareText } from '../../share-file';

/** Wie in `ShareOccurrence`: Android braucht für die Kalenderdatei ein weiteres natives Paket. */
export const CAN_ADD_TO_CALENDAR = Platform.OS === 'ios';

export function useShareActions() {
  const { t: tr, locale } = useI18n();
  const host = useClubs().active?.host ?? '';
  const linkOf = (id: string) => `https://${host}/termin/${id}`;
  return {
    /** Abbrechen ist kein Fehler */
    shareLink: async (o: Pick<IcsOccurrence, 'id' | 'title' | 'start_at'>): Promise<void> => {
      const dl = dateLocale(locale);
      const link = linkOf(o.id);
      const text = tr('calendar.detail.shareText', { title: o.title, day: fmtDayLong(o.start_at, dl, 'other'), time: fmtTime(o.start_at, dl) });
      await Share.share(Platform.OS === 'ios' ? { message: text, url: link } : { title: o.title, message: `${text}\n${link}` }).catch(() => undefined);
    },
    /** `onClosed` erst nach dem Teilen-Blatt: Unser Blatt trägt es und nähme es mit */
    toCalendar: (o: IcsOccurrence, onClosed: () => void): Promise<void> =>
      shareText(occurrenceIcs(o, linkOf(o.id)), `${o.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'termin'}.ics`, onClosed),
  };
}
