/**
 * Seite eines Plugins (Schnittstellen § 1): `/plugin/<slug>/<seite>`, wahlweise mit `?target=<id>`. Wer sie sehen darf,
 * entscheidet der Server mit jeder Antwort; die Kopfzeile bleibt die der App und nennt das Plugin.
 */
import { manifestText, pluginEntries, storePluginEntries } from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';

import { ApiError } from '../../../src/auth/types';
import { useModule } from '../../../src/club-config';
import { useErrorText, useI18n } from '../../../src/i18n';
import { useInstalledPlugins } from '../../../src/plugins/data';
import { PluginFrame } from '../../../src/plugins/frame';
import { ShareAppSheet } from '../../../src/plugins/share-sheet';
import { openLink } from '../../../src/ui/club-links';
import { PluginBlocksPage, usePluginEntries } from '../../../src/ui/extensions';
import { Blocks, ShareIcon } from '../../../src/ui/icons';
import { EmptyState, IconButton, Loading, NavyHeader, Screen } from '../../../src/ui/kit';
import { useTheme } from '../../../src/ui/theme';

const RETRY_MS = 10_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default function PluginPageScreen() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const [sharing, setSharing] = useState(false);
  const { slug, seite, target: ziel } = useLocalSearchParams<{ slug: string; seite: string; target?: string }>();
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
  // Seiten aus Blöcken gehen mit dem gemerkten Auszug auch offline; sobald der Server antwortet, zählt nur er
  const integrations = useModule('integrations');
  const stored = usePluginEntries().plugins;
  const fresh = useMemo(() => data && pluginEntries(data).plugins, [data]);
  const kept = (fresh ?? (offline && integrations ? stored : [])).find((p) => p.slug === slug);
  const blocks = kept?.pages.find((p) => p.id === seite);
  const title = manifestText(page?.title ?? blocks?.title, locale);

  const name = manifestText(plugin?.name ?? (blocks && kept?.name), locale);

  let body;
  if (kept && blocks)
    body = (
      <Screen testID="plugin-blocks">
        <View style={{ gap: 16, maxWidth: 720, width: '100%' }}>
          <PluginBlocksPage p={kept} page={blocks} target={typeof ziel === 'string' && UUID.test(ziel) ? ziel : undefined} />
        </View>
      </Screen>
    );
  else if (!data) body = error ? <EmptyState testID={offline ? 'plugin-offline' : 'plugin-error'} action={{ label: tr('plugins.page.reload'), onPress: () => void reload() }}>{offline ? tr('plugins.page.offline') : showError(error)}</EmptyState> : <Loading />;
  else if (!plugin || !page) body = <EmptyState testID="plugin-missing" icon={Blocks} title={tr('plugins.page.missing')} />;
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
      <NavyHeader title={title || tr('plugins.title')} subtitle={name === title ? undefined : name} onBack={() => (router.canGoBack() ? router.back() : router.replace('/'))}
        actions={plugin && page ? <IconButton testID="plugin-share" icon={ShareIcon} label={tr('plugins.share.open')} onNavy onPress={() => setSharing(true)} /> : undefined}
      />
      {body}
      {sharing && plugin && page ? <ShareAppSheet app={{ slug: plugin.slug, page: page.id, group: plugin.group }} onClose={() => setSharing(false)} /> : null}
    </View>
  );
}
