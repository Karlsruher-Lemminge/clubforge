/**
 * Link teilen und Termin in den eigenen Kalender aus dem Blatt einer Terminzeile (`ui/row-answers.tsx`, nur App). Am Termin
 * selbst macht das `ShareOccurrence` (`ui/export.tsx`), das eigenen Knopf und eigenes Blatt mitbringt.
 */
import { dateLocale, fmtDayLong, fmtTime, type IcsOccurrence } from '@clubforge/core';
import { Platform, Share } from 'react-native';

import { addToCalendar } from '../../calendar-entry';
import { useClubs } from '../../clubs/context';
import { useI18n } from '../../i18n';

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
    /** `false`: Dialog abgebrochen. Den Stand „abgesagt“ kennt der Dialog des Systems nicht, er steht deshalb im Titel */
    toCalendar: (o: IcsOccurrence): Promise<boolean> =>
      addToCalendar(o.cancelled_at ? { ...o, title: `${tr('calendar.cancelled')}: ${o.title}` } : o, linkOf(o.id)),
  };
}
