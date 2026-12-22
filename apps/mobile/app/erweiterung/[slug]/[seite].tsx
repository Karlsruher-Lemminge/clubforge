/**
 * Seite eines Plugins (Schnittstellen § 1): `/erweiterung/<slug>/<seite>`, wahlweise mit `?ziel=<id>`. Wer sie sehen darf,
 * entscheidet der Server mit jeder Antwort; die Kopfzeile bleibt die der App und nennt das Plugin.
 */
import { manifestText } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';

import { useErrorText, useI18n } from '../../../src/i18n';
import { useInstalledPlugins } from '../../../src/plugins/data';
import { PluginFrame } from '../../../src/plugins/frame';
import { openLink } from '../../../src/ui/club-links';
import { EmptyState, Loading, NavyHeader } from '../../../src/ui/kit';
import { useTheme } from '../../../src/ui/theme';

export default function PluginPageScreen() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { slug, seite, ziel } = useLocalSearchParams<{ slug: string; seite: string; ziel?: string }>();
  const { data, error, reload } = useInstalledPlugins();
  const plugin = data?.find((p) => p.slug === slug);
  const page = plugin?.pages.find((p) => p.id === seite);
  const name = manifestText(plugin?.name, locale);
  const title = manifestText(page?.title, locale);

  let body;
  if (!data) body = error ? <EmptyState testID="plugin-error" action={{ label: tr('plugins.page.reload'), onPress: () => void reload() }}>{showError(error)}</EmptyState> : <Loading />;
  else if (!plugin || !page) body = <EmptyState testID="plugin-missing">{tr('plugins.page.missing')}</EmptyState>;
  else if (page.kind === 'app') body = <PluginFrame key={`${slug}/${seite}`} plugin={plugin} page={page} name={name} title={title} target={ziel} />;
  else if (page.kind === 'link')
    body = (
      <EmptyState testID="plugin-link" action={{ label: page.url, onPress: () => openLink(page.url) }}>
        {tr('plugins.page.link')}
      </EmptyState>
    );
  else body = <EmptyState testID="plugin-unsupported">{tr('plugins.page.unsupported')}</EmptyState>;

  return (
    <View testID="plugin-page" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader title={title || tr('plugins.title')} subtitle={name} onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
      {body}
    </View>
  );
}
