/** Verwaltung: gesetzliche Feiertage im Kalender. Tage, die nur in einem Teil des Landes gelten, wählt der Verein dazu. */
import { HOLIDAY_REGIONS, type HolidayRegion, holidayRegion, LOCAL_HOLIDAYS, localHolidays } from '@clubforge/core';
import { View } from 'react-native';

import { useClubConfig } from '../club-config';
import { useI18n } from '../i18n';
import { Hint, type useAdminAction } from './admin';
import { Topic } from './admin-forms';
import { SwitchRow } from './kit';
import { SelectLine } from './select-line';

export function HolidaySetting({ a, ...row }: { a: ReturnType<typeof useAdminAction>; open: boolean; onToggle: () => void; testID: string }) {
  const { t: tr, locale } = useI18n();
  const cfg = useClubConfig();
  const region = holidayRegion(cfg);
  const local = localHolidays(cfg);
  const save = (holidays: HolidayRegion | null, local_holidays: string[]) => void a.save('calendar', { holidays, local_holidays }, tr('admin.holidays.saved'));
  const regions = HOLIDAY_REGIONS.map((key) => ({ key, label: tr(`admin.holidays.region.${key}`), testID: `holidays-${key}` })).sort((x, y) => x.label.localeCompare(y.label, locale));
  return (
    <Topic {...row} title={tr('admin.holidays.title')} sub={region ? tr(`admin.holidays.region.${region}`) : tr('admin.holidays.none')}>
      <View style={{ gap: 8 }}>
        <Hint>{tr('admin.holidays.help')}</Hint>
        <SelectLine<HolidayRegion | 'none'>
          testID="holidays-region"
          label={tr('admin.holidays.label')}
          value={region ?? 'none'}
          options={[{ key: 'none', label: tr('admin.holidays.none'), testID: 'holidays-none' }, ...regions]}
          onChange={(k) => save(k === 'none' ? null : k, [])}
        />
        {(region ? (LOCAL_HOLIDAYS[region] ?? []) : []).map((k) => (
          <SwitchRow
            key={k}
            testID={`holidays-local-${k}`}
            label={tr(`calendar.holidays.${k}`)}
            help={tr(`admin.holidays.localHelp.${k}`)}
            value={local.includes(k)}
            onChange={(on) => save(region, on ? [...local, k] : local.filter((x) => x !== k))}
          />
        ))}
      </View>
    </Topic>
  );
}
