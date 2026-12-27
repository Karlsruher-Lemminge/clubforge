/** Unbekannte Adresse (alter Link, Tippfehler): statt der englischen Technikseite von Expo Router ein Satz und der Weg zurück. */
import { router } from 'expo-router';

import { useI18n } from '../src/i18n';
import { Search } from '../src/ui/icons';
import { DetailScreen, EmptyState } from '../src/ui/kit';

export default function NotFound() {
  const { t: tr } = useI18n();
  return (
    <DetailScreen testID="not-found" title="" back="/">
      <EmptyState icon={Search} title={tr('nav.notFound.title')} action={{ label: tr('nav.notFound.home'), onPress: () => router.replace('/'), testID: 'not-found-home' }}>{tr('nav.notFound.body')}</EmptyState>
    </DetailScreen>
  );
}
