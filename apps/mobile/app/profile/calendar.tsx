/** Ich › Kalender-Abo (F-CAL-01). */
import { View } from 'react-native';

import { useI18n } from '../../src/i18n';
import { IcalCard } from '../../src/ui/ical-card';
import { DetailScreen } from '../../src/ui/kit';

export default function CalendarSubscription() {
  const { t: tr } = useI18n();
  return (
    <DetailScreen testID="calendar-subscription" title={tr('profile.ical.title')} back="/profile">
      <View style={{ maxWidth: 800, width: '100%' }}>
        <IcalCard />
      </View>
    </DetailScreen>
  );
}
