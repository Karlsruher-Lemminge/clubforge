/** Kalender: Liste, Woche und Monat (`src/ui/calendar`); steht die Liste schon links (`SplitFrame`), hier nur der Hinweis. */
import { useAllTerms } from '../src/club-config';
import { useI18n } from '../src/i18n';
import { CalendarScreen } from '../src/ui/calendar/screen';
import { SplitEmpty, useInSplit } from '../src/ui/split';

export default function Calendar() {
  const { t: tr } = useI18n();
  const E = useAllTerms().event;
  if (useInSplit()) return <SplitEmpty>{tr('nav.split.calendar', { acc: E.a.acc })}</SplitEmpty>;
  return <CalendarScreen />;
}
