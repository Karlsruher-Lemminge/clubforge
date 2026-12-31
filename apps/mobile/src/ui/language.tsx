/** Sprachwahl im Profil, als Zeile unter „Einstellungen“. Die testIDs bleiben, auch wenn der Rest des Profils übersetzt wird. */
import type { Locale } from '@clubforge/core';
import * as L from 'lucide-react-native';
import { View } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from './fonts';
import type { IconType } from './icons';
import { Text } from './kit';
import { ChoiceGrid, IconTile } from './profile-kit';
import { useTheme } from './theme';

const Languages = L.Languages as unknown as IconType;

export function LanguageSwitch() {
  const theme = useTheme();
  const { locale, chooseLocale, t: tr } = useI18n();
  return (
    <View
      testID="profile-language"
      style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 8, minHeight: 56, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: theme.divider }}
    >
      <IconTile icon={Languages} />
      <Text style={{ flexGrow: 1, fontSize: FS.lg - 1, fontWeight: '700', color: theme.text }}>{tr('language.title')}</Text>
      <ChoiceGrid<Locale>
        label={tr('language.title')}
        value={locale}
        onChange={chooseLocale}
        options={[
          { key: 'de', label: tr('language.de'), testID: 'profile-language-de' },
          { key: 'en', label: tr('language.en'), testID: 'profile-language-en' },
        ]}
      />
    </View>
  );
}
