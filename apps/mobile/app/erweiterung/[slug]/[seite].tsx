/**
 * Seite eines Plugins (Schnittstellen § 1): `/erweiterung/<slug>/<seite>`, wahlweise mit `?ziel=<id>`. Wer sie sehen darf,
 * entscheidet der Server mit jeder Antwort; die Kopfzeile bleibt die der App und nennt das Plugin.
 */
import { manifestText, storePluginEntries } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { View } from 'react-native';

import { ApiError } from '../../../src/auth/types';
import { useErrorText, useI18n } from '../../../src/i18n';
import { useInstalledPlugins } from '../../../src/plugins/data';
import { PluginFrame } from '../../../src/plugins/frame';
import { openLink } from '../../../src/ui/club-links';
import { EmptyState, Loading, NavyHeader } from '../../../src/ui/kit';
import { useTheme } from '../../../src/ui/theme';

const RETRY_MS = 10_000;

export default function PluginPageScreen() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { slug, seite, ziel } = useLocalSearchParams<{ slug: string; seite: string; ziel?: string }>();
  const { data, error, reload } = useInstalledPlugins();
  const db = usePowerSync() as AbstractPowerSyncDatabase;
  const offline = error instanceof ApiError && error.status === 0;
  // Dieselbe Antwort trägt das Menü: Ein entzogener Eintrag ist nach dem Versuch weg
  useEffect(() => {
    if (data) void storePluginEntries(db, data).catch(() => undefined);
  }, [db, data]);
  // Wieder verbunden: nicht erst auf „Neu laden“ warten. Ein kurzer Ausfall ändert `useConnected` nicht (Wartezeit),
  // deshalb in Abständen fragen, solange der Hinweis steht.
  useEffect(() => {
    if (!offline) return;
    const id = setInterval(() => void reload(), RETRY_MS);
    return () => clearInterval(id);
  }, [offline, reload]);
  const plugin = data?.find((p) => p.slug === slug);
  const page = plugin?.pages.find((p) => p.id === seite);
  const name = manifestText(plugin?.name, locale);
  const title = manifestText(page?.title, locale);

  let body;
  if (!data) body = error ? <EmptyState testID={offline ? 'plugin-offline' : 'plugin-error'} action={{ label: tr('plugins.page.reload'), onPress: () => void reload() }}>{offline ? tr('plugins.page.offline') : showError(error)}</EmptyState> : <Loading />;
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
