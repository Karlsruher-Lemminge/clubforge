/**
 * Satz, der an die Mitgliederverwaltung verweist: Das Wort führt zur Seite zur Selbstbedienung, sonst zur Mail; ohne
 * beides bleibt es Text. Nur für Seiten nach der Anmeldung; beide Adressen stehen nicht im öffentlichen Manifest.
 * `mailOnly`: Was Mitglieder nicht selbst ändern können (zugeordnete Anmeldewege).
 */
import { officeEmail, officeUrl, splitAtWord } from '@clubforge/core';
import { Linking, Platform, type TextProps } from 'react-native';

import { useClubConfig } from '../club-config';
import { useI18n } from '../i18n';
import { Text } from './kit';
import { linkProps } from './link-card';
import { accentText, useTheme } from './theme';

export function OfficeText({ children, mailOnly, ...props }: TextProps & { children: string; mailOnly?: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const url = mailOnly ? '' : officeUrl(cfg);
  const email = officeEmail(cfg);
  const href = url || (email && `mailto:${email}`);
  const parts = href ? splitAtWord(children, tr('common.memberOffice')) : null;
  if (!parts) return <Text {...props}>{children}</Text>;
  // Eine Mail im selben Tab: sonst bliebe im Browser ein leerer stehen
  const link = url ? linkProps(url) : Platform.OS === 'web' ? ({ href } as object) : { onPress: () => void Linking.openURL(href).catch(() => undefined) };
  return (
    <Text {...props}>
      {parts[0]}
      <Text testID="office-link" accessibilityRole="link" {...link} style={{ color: accentText(t), textDecorationLine: 'underline' }}>{parts[1]}</Text>
      {parts[2]}
    </Text>
  );
}
