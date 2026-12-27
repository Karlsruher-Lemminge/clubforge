/**
 * Termin über den Dialog des Systems in den eigenen Kalender eintragen. Android und iOS ab 17 brauchen dafür keine
 * Berechtigung, iOS 16 fragt danach. Die Fassung unter `/legacy` ist die einzige, die den Dialog ohne gewählten Kalender öffnet.
 */
import { calendarEntry, type IcsOccurrence, msg, MsgError } from '@clubforge/core';
import { createEventInCalendarAsync, requestCalendarPermissionsAsync } from 'expo-calendar/legacy';
import { Platform } from 'react-native';

/** `false`: Dialog abgebrochen. Android verrät nicht, ob gespeichert wurde. */
export async function addToCalendar(o: IcsOccurrence, link: string): Promise<boolean> {
  if (Platform.OS === 'ios' && parseInt(String(Platform.Version), 10) < 17 && !(await requestCalendarPermissionsAsync()).granted) {
    throw new MsgError(msg('calendar.detail.calendarDenied'));
  }
  try {
    return (await createEventInCalendarAsync(calendarEntry(o, link, Platform.OS === 'android'))).action !== 'canceled';
  } catch {
    throw new MsgError(msg('calendar.detail.calendarFailed'));
  }
}
