/**
 * Gewählte Kalenderansicht der Sitzung. Der Kalender und der Rahmen (`SplitFrame`) lesen sie gemeinsam: Nur neben der Liste
 * öffnet sich ein Termin rechts.
 */
import { type CalendarMode, defaultCalendarMode } from '@clubforge/core';
import { useWindowDimensions } from 'react-native';

import { useStored } from '../remember';

export function useCalendarMode(): [CalendarMode, (mode: CalendarMode) => void] {
  const { width } = useWindowDimensions();
  const [stored, setMode] = useStored<CalendarMode>('calendar.mode');
  return [stored ?? defaultCalendarMode(width), setMode];
}
