/** Sprachwahl im Profil. Die testIDs bleiben, auch wenn der Rest des Profils übersetzt wird. */
import type { Locale } from '@clubforge/core';
import { View } from 'react-native';

import { useI18n } from '../i18n';
import { Group, Segmented, Text } from './kit';
import { useTheme } from './theme';

export function LanguageSwitch() {
  const theme = useTheme();
  const { locale, chooseLocale, t: tr } = useI18n();
  return (
    <Group testID="profile-language">
      <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 10 }}>
        <Text style={{ fontWeight: '700', color: theme.text }}>{tr('language.title')}</Text>
        <Segmented<Locale>
          value={locale}
          onChange={chooseLocale}
          options={[
            { key: 'de', label: tr('language.de'), testID: 'profile-language-de' },
            { key: 'en', label: tr('language.en'), testID: 'profile-language-en' },
          ]}
        />
      </View>
    </Group>
  );
}
