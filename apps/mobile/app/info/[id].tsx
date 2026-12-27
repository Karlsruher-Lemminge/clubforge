/**
 * Info-Seite des Vereins (SPEC-plattform § 4.2): Markdown aus der Vereinskonfiguration, offline lesbar. Darunter die
 * übrigen Info-Seiten und Links des Vereins (Entwurf „Startblock“: „Weitere Infos vom Verein“).
 */
import { router, useLocalSearchParams } from 'expo-router';
import { Pressable, StyleSheet, View } from 'react-native';

import { useClubConfig } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { openLink } from '../../src/ui/club-links';
import { FS } from '../../src/ui/fonts';
import { ChevronRight, ExternalLink, FileText } from '../../src/ui/icons';
import { EmptyState, NavyHeader, Screen, Text } from '../../src/ui/kit';
import { Markdown } from '../../src/ui/markdown';
import { focusRing, FONT, useTheme } from '../../src/ui/theme';

export default function InfoPage() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { id } = useLocalSearchParams<{ id: string }>();
  const cfg = useClubConfig();
  const pages = cfg.info_pages?.pages ?? [];
  const page = pages.find((p) => p.id === id);
  const more = [
    ...pages.filter((p) => p.id !== id).map((p) => ({ key: `info-${p.id}`, title: p.title, external: false, onPress: () => router.replace(`/info/${p.id}` as never) })),
    ...(cfg.menu_links?.links ?? []).map((l, i) => ({ key: `link-${i}`, title: l.title, external: true, onPress: () => openLink(l.url) })),
  ];
  return (
    <View testID="info-page" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader onBack={() => (router.canGoBack() ? router.back() : router.replace('/profile'))} subtitle={tr('profile.clubSection')} />
      <Screen>
        <View style={{ maxWidth: 800, gap: 14 }}>
          {page ? (
            <>
              <Text accessibilityRole="header" style={[FONT.title, { fontSize: FS.xxxl, lineHeight: 40, color: t.text }]}>
                {page.title}
              </Text>
              <Markdown testID="info-body" source={page.body} size="lg" />
            </>
          ) : (
            <EmptyState icon={FileText} title={tr('profile.info.missing')} />
          )}
          {more.length ? (
            <View testID="info-more" style={{ borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 10, marginTop: 6 }}>
              <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '500', color: t.muted, marginBottom: 4 }}>
                {tr('profile.clubSection')}
              </Text>
              {more.map((m, i) => (
                <Pressable
                  key={m.key}
                  testID={`info-more-${m.key}`}
                  accessibilityRole="link"
                  onPress={m.onPress}
                  style={(s) => [
                    styles.link,
                    i < more.length - 1 && { borderBottomWidth: 1, borderBottomColor: t.divider },
                    (s as { focused?: boolean }).focused && focusRing(t),
                    s.pressed && { opacity: 0.8 },
                  ]}
                >
                  <Text style={{ flex: 1, fontSize: FS.lg - 1, color: t.text }}>{m.title}</Text>
                  {m.external ? <ExternalLink size={18} color={t.muted} strokeWidth={2} /> : <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />}
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
      </Screen>
    </View>
  );
}

const styles = StyleSheet.create({
  link: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10 },
});
