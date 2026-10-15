/** Info-Seite des Vereins (SPEC-plattform § 4.2): Markdown aus der Vereinskonfiguration, offline lesbar. */
import { useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';

import { useClubConfig } from '../../src/club-config';
import { DetailScreen, EmptyState } from '../../src/ui/kit';
import { Markdown } from '../../src/ui/markdown';

export default function InfoPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const page = useClubConfig().info_pages?.pages?.find((p) => p.id === id);
  return (
    <DetailScreen testID="info-page" title={page?.title ?? 'Info'} back="/profil">
      {page ? (
        <View style={{ maxWidth: 720 }}>
          <Markdown testID="info-body" source={page.body} />
        </View>
      ) : (
        <EmptyState>Diese Seite gibt es nicht (mehr).</EmptyState>
      )}
    </DetailScreen>
  );
}
