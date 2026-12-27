/**
 * Apps, Info-Seiten und Menü-Links des Vereins (SPEC-plattform § 4.2): in der Seitenleiste (Web) und im Profil (App).
 * Info-Seiten öffnen `/info/<id>` (Markdown), Links die https-Adresse außerhalb der App.
 */
import { router } from 'expo-router';
import { Linking, Pressable, View } from 'react-native';

import { useClubConfig, useModule } from '../club-config';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { leave } from './back';
import { AppWindow, ExternalLink, FileText } from './icons';
import { Group, ListRow, Section, Text } from './kit';
import { focusRing, INPUT_RADIUS, useTheme } from './theme';

export const openLink = (url: string) => void Linking.openURL(url);

export function ClubLinks({ variant }: { variant: 'sidebar' | 'profile' }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const pages = cfg.info_pages?.pages ?? [];
  const links = cfg.menu_links?.links ?? [];
  const apps = useModule('apps');
  if (!apps && !pages.length && !links.length) return null;
  const items = [
    ...(apps ? [{ key: 'open-apps', title: tr('apps.title'), icon: AppWindow, onPress: () => leave(() => router.navigate('/profil/apps' as never)) }] : []),
    ...pages.map((p) => ({ key: `info-${p.id}`, title: p.title, icon: FileText, onPress: () => leave(() => router.navigate(`/info/${p.id}` as never)) })),
    ...links.map((l, i) => ({ key: `link-${i}`, title: l.title, icon: ExternalLink, onPress: () => openLink(l.url) })),
  ];
  if (variant === 'profile')
    return (
      <Section title={tr('profile.clubSection')} testID="club-links">
        <Group>
          {items.map((x) => (
            <ListRow key={x.key} testID={x.key} icon={x.icon} title={x.title} onPress={x.onPress} />
          ))}
        </Group>
      </Section>
    );
  return (
    <View testID="club-links" style={{ gap: 2, paddingHorizontal: 12, marginTop: 16 }}>
      {items.map((x) => (
        <Pressable
          key={x.key}
          testID={x.key}
          accessibilityRole="link"
          onPress={x.onPress}
          style={({ pressed, ...s }) => [
            { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 6, minHeight: 44, borderRadius: INPUT_RADIUS },
            (s as { focused?: boolean }).focused && focusRing(t, true),
            pressed && { opacity: 0.7 },
          ]}
        >
          <x.icon size={16} color={t.mutedOnNavy} strokeWidth={1.8} />
          <Text numberOfLines={1} style={{ flex: 1, color: t.mutedOnNavy, fontSize: FS.sm, fontWeight: '700' }}>
            {x.title}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}
