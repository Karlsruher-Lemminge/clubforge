/** Feiertag eines Kalendertags in der Sprache der Person; ohne eingestelltes Bundesland nie einer (core `holidays.ts`). */
import { holidayLookup, holidayRegion, localHolidays } from '@clubforge/core';
import { useCallback, useMemo } from 'react';

import { useClubConfig } from './club-config';
import { useI18n } from './i18n';

export function useHoliday(): (day: string) => string | null {
  const { calendar } = useClubConfig();
  const { t: tr } = useI18n();
  const on = useMemo(() => holidayLookup(holidayRegion({ calendar }), localHolidays({ calendar })), [calendar]);
  return useCallback((day) => on(day).map((k) => tr(`calendar.holidays.${k}`)).join(', ') || null, [on, tr]);
}
