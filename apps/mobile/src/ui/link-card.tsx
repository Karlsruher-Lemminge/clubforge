/**
 * Linkvorschau in der Nachricht: Bild, Titel, Beschreibung und die Domain des Links. Die ganze Karte ist der Link. Bild und
 * Texte kommen vom Vereinsserver, das Gerät fragt nie die fremde Seite.
 */
import { isVideoLink, type LinkPreview, ownPath } from '@clubforge/core';
import { router } from 'expo-router';
import { useState } from 'react';
import { Image, Linking, Platform, Pressable, View } from 'react-native';

import { useLinkImage } from '../attachment-context';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { Text } from './kit';
import { CARD_RADIUS, focusRing, useTheme } from './theme';
import { PlayBadge } from './video';

/**
 * Link in einer Nachricht. Web: echtes <a> (Mittelklick, Adresse kopieren, Tastatur); das leere `onPress` hält den Klick
 * von der Blase fern, die sonst die Aktionen aufklappt. `href` kennt nur react-native-web.
 * Seiten des eigenen Vereins (`origin`) öffnen in der App; mit Zusatztaste gilt im Web wie immer ein neuer Tab.
 */
export function linkProps(href: string, origin: string | null = null): { onPress: () => void } {
  const path = ownPath(href, origin);
  if (path) {
    const open = () => router.push(path as never);
    if (Platform.OS !== 'web') return { onPress: open };
    const onPress = (e?: { nativeEvent?: Partial<MouseEvent>; preventDefault?: () => void }) => {
      const k = e?.nativeEvent;
      if (k?.metaKey || k?.ctrlKey || k?.shiftKey || k?.altKey) return;
      e?.preventDefault?.();
      open();
    };
    return { href, onPress } as { onPress: () => void };
  }
  return Platform.OS === 'web'
    ? ({ href, hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' }, onPress: () => undefined } as { onPress: () => void })
    : { onPress: () => void Linking.openURL(href).catch(() => undefined) };
}

/** Sehr hohe oder breite Bilder werden beschnitten, damit die Karte im Verlauf nicht zu groß wird. */
const ratio = (w: number, h: number) => Math.min(2.4, Math.max(1.3, w / h));

export function LinkCard({ messageId, preview: p }: { messageId: string; preview: LinkPreview }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [broken, setBroken] = useState(false);
  const url = useLinkImage(messageId, p.image);
  return (
    <Pressable
      testID="link-card"
      accessibilityRole="link"
      accessibilityLabel={tr('chat.message.openPreview', { title: p.title, domain: p.domain })}
      {...linkProps(p.url)}
      style={({ pressed, ...st }) => [
        { width: 280, maxWidth: '100%', borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider, backgroundColor: t.surface2, overflow: 'hidden' },
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.85 },
      ]}
    >
      {p.image && !broken ? (
        // Fläche steht schon vor dem Bild, damit der Verlauf beim Laden nicht springt
        <View style={{ width: '100%', aspectRatio: ratio(p.w ?? 16, p.h ?? 9), backgroundColor: t.divider }}>
          {url ? <Image testID="link-card-image" source={{ uri: url }} onError={() => setBroken(true)} style={{ width: '100%', height: '100%' }} resizeMode="cover" alt="" /> : null}
          {isVideoLink(p.url) ? <PlayBadge /> : null}
        </View>
      ) : null}
      <View style={{ paddingHorizontal: 10, paddingVertical: 8, gap: 2 }}>
        <Text numberOfLines={2} style={{ color: t.text, fontSize: FS.sm, fontWeight: '700' }}>
          {p.title}
        </Text>
        {p.description ? (
          <Text numberOfLines={2} style={{ color: t.muted, fontSize: FS.sm }}>
            {p.description}
          </Text>
        ) : null}
        <Text testID="link-card-domain" numberOfLines={1} style={{ color: t.muted, fontSize: FS.xs }}>
          {p.site && p.site.toLowerCase() !== p.domain ? `${p.domain} · ${p.site}` : p.domain}
        </Text>
      </View>
    </Pressable>
  );
}
