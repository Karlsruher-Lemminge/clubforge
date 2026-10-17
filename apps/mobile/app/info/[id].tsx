/** Info-Seite des Vereins (SPEC-plattform § 4.2): Markdown aus der Vereinskonfiguration, offline lesbar. */
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';

import { useClubConfig } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { DetailScreen, EmptyState } from '../../src/ui/kit';
import { Markdown } from '../../src/ui/markdown';

export default function InfoPage() {
  const { t: tr } = useI18n();
  const { id } = useLocalSearchParams<{ id: string }>();
  const page = useClubConfig().info_pages?.pages?.find((p) => p.id === id);
  return (
    <DetailScreen testID="info-page" title={page?.title ?? tr('profile.info.fallback')} back="/profil">
      {page ? (
        <View style={{ maxWidth: 720 }}>
          <Markdown testID="info-body" source={page.body} />
        </View>
      ) : (
        <EmptyState>{tr('profile.info.missing')}</EmptyState>
      )}
    </DetailScreen>
  );
}
