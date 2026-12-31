/**
 * Ansprechpersonen, Info-Seiten und Menü-Links des Vereins (SPEC-plattform § 4.2): in der Seitenleiste (Web) und im Profil (App).
 * Info-Seiten öffnen `/info/<id>` (Markdown), Links die https-Adresse außerhalb der App.
 */
import { appHelpers, contactSections, type LinkIcon, type MenuLink } from '@clubforge/core';
import { router } from 'expo-router';
import { Linking, Pressable, View } from 'react-native';

import { useClubConfig } from '../club-config';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { leave } from './back';
import { BookOpen, CalendarDays, ExternalLink, FileText, Heart, type IconType, Info, Mail, MessageCircle, Users } from './icons';
import { Group, ListRow, Section, Text } from './kit';
import { useContacts } from './roles';
import { focusRing, INPUT_RADIUS, useTheme } from './theme';

export const openLink = (url: string) => void Linking.openURL(url);

export const LINK_ICON: Record<LinkIcon, IconType> = { book: BookOpen, calendar: CalendarDays, heart: Heart, info: Info, mail: Mail, message: MessageCircle, users: Users };
export const linkIcon = (l: MenuLink): IconType => (l.icon && LINK_ICON[l.icon]) || ExternalLink;

/** Titel mit Untertitel in der Seitenleiste; der Untertitel bricht um, statt mitten im Satz zu enden */
export function SidebarText({ title, sub, size }: { title: string; sub?: string; size: number }) {
  const t = useTheme();
  return (
    <View style={{ flex: 1, minWidth: 0 }}>
      <Text numberOfLines={1} style={{ color: t.mutedOnNavy, fontSize: size, fontWeight: '700' }}>
        {title}
      </Text>
      {sub ? (
        <Text numberOfLines={2} style={{ color: t.mutedOnNavy, fontSize: FS.xs }}>
          {sub}
        </Text>
      ) : null}
    </View>
  );
}

export function ClubLinks({ variant }: { variant: 'sidebar' | 'profile' }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const pages = cfg.info_pages?.pages ?? [];
  const links = cfg.menu_links?.links ?? [];
  const { roles, people } = useContacts();
  const contacts = contactSections(roles, people).map((s) => s.role.name);
  const help = appHelpers(people).length > 0;
  if (!pages.length && !links.length && !contacts.length && !help) return null;
  const items: { key: string; title: string; sub?: string; icon: IconType; onPress: () => void }[] = [
    ...(contacts.length || help
      ? [{ key: 'open-contacts', title: tr('directory.contacts.title'), sub: [...contacts.slice(0, 2), help ? tr('directory.contacts.help') : ''].filter(Boolean).join(', '), icon: Users, onPress: () => leave(() => router.navigate('/contacts')) }]
      : []),
    ...pages.map((p) => ({ key: `info-${p.id}`, title: p.title, sub: p.hint ?? undefined, icon: FileText, onPress: () => leave(() => router.navigate(`/info/${p.id}` as never)) })),
    ...links.map((l, i) => ({ key: `link-${i}`, title: l.title, sub: l.hint ?? undefined, icon: linkIcon(l), onPress: () => openLink(l.url) })),
  ];
  if (variant === 'profile')
    return (
      <Section title={tr('home.club.info')} testID="club-links">
        <Group>
          {items.map((x) => (
            <ListRow key={x.key} testID={x.key} icon={x.icon} title={x.title} titleStyle={{ fontWeight: '400' }} subtitle={x.sub} onPress={x.onPress} />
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
          <SidebarText title={x.title} sub={x.sub} size={FS.sm} />
        </Pressable>
      ))}
    </View>
  );
}
