/**
 * Plugin-Seite in den Apps und am Desktop: Fremder Code läuft dort nicht (Entwurf § 7.3), der Knopf öffnet sie im Browser
 * des Geräts. Dafür holt die App einen Einmal-Code, ohne Identität einen Zugang ohne Person. Geholt wird beim Tippen,
 * nicht beim Anzeigen: Der Code gilt nur zwei Minuten.
 */
import { anonymousPluginUrl } from '@clubforge/core';
import { useState } from 'react';
import { View } from 'react-native';

import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { FS } from '../ui/fonts';
import { Button, EmptyState, Text } from '../ui/kit';
import { useTheme } from '../ui/theme';
import { openInBrowser } from './open-browser';
import type { PluginFrameProps } from './types';

export function PluginFrame({ plugin, page, name, target }: PluginFrameProps) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const showError = useErrorText();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const base = `/api/v1/plugins/${plugin.slug}`;
  const anonymous = plugin.identity === 'none';

  const open = async () => {
    setBusy(true);
    setError(null);
    try {
      const url = anonymous
        ? anonymousPluginUrl(auth.apiBase, plugin.slug, page.id, (await auth.apiGet<{ token: string }>(`${base}/access`)).token)
        : (await auth.apiSend<{ url: string }>('POST', `${base}/open`, { page: page.id, ...(typeof target === 'string' && TARGET.test(target) ? { target } : {}) })).url;
      await openInBrowser(url);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View testID="plugin-browser" style={{ alignItems: 'center', gap: 12, padding: 16 }}>
      <EmptyState>{tr(anonymous ? 'plugins.page.browserAnonymous' : 'plugins.page.browserOnly', { name })}</EmptyState>
      <Button testID="plugin-browser-open" label={tr(busy ? 'plugins.page.browserOpening' : 'plugins.page.browserOpen')} disabled={busy} onPress={() => void open()} />
      {error ? (
        <Text testID="plugin-browser-error" accessibilityLiveRegion="polite" style={{ fontSize: FS.md, color: t.danger, textAlign: 'center' }}>
          {showError(error)}
        </Text>
      ) : null}
    </View>
  );
}

/** Wie `target` auf dem Server; Unbrauchbares fällt weg wie im Web (`pageContext`) */
const TARGET = /^[A-Za-z0-9_-]{1,100}$/;
