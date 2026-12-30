/** Karte zu einem Link auf Google Drive oder Google Meet: Dateiart, wenn bekannt der Titel, und das Ziel. Erkannt wird sie allein an der Adresse (`serviceLink`), ohne Verbindung zu Google. */
import type { ServiceLink, ServiceLinkKind } from '@clubforge/core';
import { Pressable, View } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from './fonts';
import { ClipboardList, ExternalLink, File, FileText, Folder, type IconType, Presentation, Table, VideoIcon } from './icons';
import { Text } from './kit';
import { linkProps } from './link-card';
import { CARD_RADIUS, focusRing, useTheme } from './theme';

const ICON: Record<ServiceLinkKind, IconType> = { document: FileText, spreadsheet: Table, presentation: Presentation, form: ClipboardList, folder: Folder, file: File, meet: VideoIcon };

export function ServiceLinkCard({ link, title }: { link: ServiceLink; title?: string | null }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const Icon = ICON[link.kind];
  const kind = tr(`common.link.${link.kind}`);
  const host = link.url.split('/')[2];
  const action = link.kind === 'meet' ? tr('common.link.join') : null;
  return (
    <Pressable
      testID="service-link-card"
      accessibilityRole="link"
      accessibilityLabel={tr(action ? 'common.link.joinCard' : 'common.link.openCard', { title: title ? `${title}, ${kind}` : kind })}
      {...linkProps(link.url)}
      style={({ pressed, ...st }) => [
        { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 60, width: 300, maxWidth: '100%', padding: 10, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider, backgroundColor: t.surface2 },
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.85 },
      ]}
    >
      <View style={{ width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: t.tint }}>
        <Icon size={21} color={t.onTint} strokeWidth={1.9} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={2} style={{ color: t.text, fontSize: FS.md, fontWeight: '700' }}>
          {title || kind}
        </Text>
        <Text numberOfLines={1} style={{ color: t.muted, fontSize: FS.sm }}>
          {title ? kind : host}
        </Text>
      </View>
      {action ? <Text style={{ color: t.onTint, fontSize: FS.sm, fontWeight: '700' }}>{action}</Text> : <ExternalLink size={17} color={t.muted} strokeWidth={2} />}
    </Pressable>
  );
}
