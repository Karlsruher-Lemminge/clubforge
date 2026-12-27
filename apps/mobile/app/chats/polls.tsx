/** Alle Umfragen (F-POLL-04): am Handy eine Unterseite der Chats, zweispaltig rechts neben der Liste. */
import { router } from 'expo-router';
import { View } from 'react-native';

import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { NavyHeader, Screen } from '../../src/ui/kit';
import { PollList } from '../../src/ui/poll';
import { useTheme } from '../../src/ui/theme';

export default function Polls() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const me = useMe();
  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader title={tr('polls.all')} onBack={() => (router.canGoBack() ? router.back() : router.replace('/chats'))} />
      <Screen testID="polls" remember={`polls.${me}`}>
        <PollList />
      </Screen>
    </View>
  );
}
