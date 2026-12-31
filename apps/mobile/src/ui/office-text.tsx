/**
 * Satz, der an die Mitgliederverwaltung verweist: Hat der Verein ihre Adresse hinterlegt, ist das Wort ein Mail-Link.
 * `email` nur vor der Anmeldung angeben (Manifest), sonst gilt die Vereinskonfiguration.
 */
import { officeEmail, splitAtWord } from '@clubforge/core';
import { Linking, Platform, type TextProps } from 'react-native';

import { useClubConfig } from '../club-config';
import { useI18n } from '../i18n';
import { Text } from './kit';
import { accentText, useTheme } from './theme';

export function OfficeText({ children, ...props }: TextProps & { children: string }) {
  return <OfficeLine email={officeEmail(useClubConfig())} {...props}>{children}</OfficeLine>;
}

export function OfficeLine({ children, email, linkColor, ...props }: TextProps & { children: string; email?: string | null; linkColor?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const parts = email ? splitAtWord(children, tr('common.memberOffice')) : null;
  if (!parts) return <Text {...props}>{children}</Text>;
  const href = `mailto:${email}`;
  const link = Platform.OS === 'web' ? ({ href } as object) : { onPress: () => void Linking.openURL(href).catch(() => undefined) };
  return (
    <Text {...props}>
      {parts[0]}
      <Text testID="office-mail" accessibilityRole="link" {...link} style={{ color: linkColor ?? accentText(t), textDecorationLine: 'underline' }}>{parts[1]}</Text>
      {parts[2]}
    </Text>
  );
}
