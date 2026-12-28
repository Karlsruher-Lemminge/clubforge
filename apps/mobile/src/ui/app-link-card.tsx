/**
 * Karte zu einem Link auf eine Vereins-App: Symbol, Name und wem sie gehört, aus dem gemerkten Auszug der Plugins auf dem
 * Gerät. Wer die App nicht sehen darf, erfährt hier nichts über sie. Antippen lässt es sich trotzdem: Der Auszug kann
 * älter sein als die Freigabe, die Seite fragt den Server.
 */
import { type AppLink, fmtTerms, manifestText } from '@clubforge/core';
import { Pressable, View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useI18n } from '../i18n';
import { PLUGIN_ICON, usePluginEntries } from './extensions';
import { FS } from './fonts';
import { Blocks, ChevronRight, Lock } from './icons';
import { Text } from './kit';
import { linkProps } from './link-card';
import { CARD_RADIUS, focusRing, useTheme } from './theme';

export function AppLinkCard({ link, origin, still }: { link: AppLink; origin: string | null; /** Vorschau über dem Eingabefeld */ still?: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const { apps } = usePluginEntries();
  const app = apps?.find((a) => a.slug === link.slug && a.page === link.page);
  const locked = !!apps && !app;
  const Icon = locked ? Lock : ((app?.icon && PLUGIN_ICON[app.icon]) ?? Blocks);
  const title = app ? manifestText(app.name, locale) : tr('plugins.share.app');
  let sub = '';
  if (locked) sub = tr('plugins.share.locked');
  else if (app) sub = app.group ? fmtTerms(tr('plugins.share.groupApp', { group: app.group }), g, terms) : tr('plugins.share.app');
  const inner = (
    <>
      <View style={{ width: 40, height: 40, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: locked ? t.divider : t.primary }}>
        <Icon size={21} color={locked ? t.text : t.onPrimary} strokeWidth={1.9} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={2} style={{ color: t.text, fontSize: FS.md, fontWeight: '700' }}>
          {title}
        </Text>
        {sub ? (
          <Text numberOfLines={2} style={{ color: t.muted, fontSize: FS.sm }}>
            {sub}
          </Text>
        ) : null}
      </View>
      {still ? null : <ChevronRight size={18} color={t.muted} strokeWidth={2} />}
    </>
  );
  const look = { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 60, padding: 10, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider, backgroundColor: t.surface2 } as const;
  if (still)
    return (
      <View testID="app-link-draft" style={look}>
        {inner}
      </View>
    );
  return (
    <Pressable
      testID="app-link-card"
      accessibilityRole="link"
      accessibilityLabel={locked ? `${title}, ${sub}` : tr('plugins.share.openCard', { name: title })}
      {...linkProps(link.url, origin)}
      style={({ pressed, ...st }) => [look, { width: 280, maxWidth: '100%' }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.85 }]}
    >
      {inner}
    </Pressable>
  );
}
