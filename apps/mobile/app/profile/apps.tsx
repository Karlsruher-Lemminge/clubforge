/**
 * Apps des Vereins, bei denen man sich mit clubforge anmeldet (Server `clubforge/oidc`): was für die Person freigegeben ist
 * und was die App über sie erfährt. Geöffnet wird im Browser, dort ist man angemeldet. Nur online.
 */
import type { MyApp } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useModule } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { APP_ICON } from '../../src/ui/app-icons';
import { openLink } from '../../src/ui/club-links';
import { MenuItems, useMenuItems } from '../../src/ui/extensions';
import { FS } from '../../src/ui/fonts';
import { AppWindow } from '../../src/ui/icons';
import { whenText } from '../../src/ui/integrations-admin';
import { Button, ConfirmButton, DetailScreen, EmptyState, Loading, Text } from '../../src/ui/kit';
import { IconTile, Panel } from '../../src/ui/profile-kit';
import { useTheme } from '../../src/ui/theme';

export default function Apps() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const groups = useTerms().other;
  const { auth } = useSession();
  const [apps, setApps] = useState<MyApp[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // Was die Seitenleiste unter „Apps“ zeigt, steht auch hier: Seiten von Plugins und Links aus Integrationen
  const menu = useMenuItems();
  const items = useModule('integrations') ? menu.items : [];
  const load = useCallback(async () => {
    try {
      setApps(await auth.apiGet<MyApp[]>('/api/v1/me/apps'));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [auth]);
  const end = async (id: string) => {
    setBusy(true);
    try {
      await auth.apiSend('DELETE', `/api/v1/me/apps/${id}/api`);
      await load();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    void load();
  }, [load]);

  const muted = { fontSize: FS.sm, color: t.muted, lineHeight: 20 };
  return (
    <DetailScreen testID="apps" title={tr('apps.title')} subtitle={tr('apps.subtitle')} back="/profile">
      <View style={{ maxWidth: 800, width: '100%', gap: 16 }}>
        {error ? (
          <>
            <Text testID="apps-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
              {showError(error)}
            </Text>
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="apps-retry" kind="secondary" label={tr('personal.connections.retry')} onPress={() => void load()} />
            </View>
          </>
        ) : null}
        {!apps && !error ? <Loading /> : null}
        <MenuItems items={items} />
        {apps && !apps.length && !items.length && !menu.isLoading ? <EmptyState testID="apps-none" icon={AppWindow} title={tr('apps.none')} /> : null}
        {(apps ?? []).map((a) => (
          <Panel key={a.id} testID={`app-${a.id}`}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <IconTile icon={APP_ICON[a.icon] ?? AppWindow} />
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{a.name}</Text>
                {a.description ? <Text style={muted}>{a.description}</Text> : null}
              </View>
              <Button testID={`app-${a.id}-open`} kind="secondary" label={tr('apps.open')} a11yLabel={tr('apps.openLabel', { name: a.name })} onPress={() => openLink(a.start_url)} />
            </View>
            <Text testID={`app-${a.id}-learns`} style={muted}>
              {a.claims.length ? tr('apps.learns', { claims: a.claims.map((c) => tr(`apps.claim.${c}`, { groups })).join(', ') }) : tr('apps.learnsNothing')}
            </Text>
            {a.api_rights.length ? (
              <View style={{ gap: 8, alignItems: 'flex-start' }}>
                <Text testID={`app-${a.id}-may`} style={muted}>
                  {tr('apps.may', { rights: a.api_rights.map((r) => tr(`personal.right.${r}`)).join(', ') })}
                </Text>
                <ConfirmButton testID={`app-${a.id}-end`} label={tr('apps.mayEnd')} confirm={tr('apps.mayEndConfirm')} disabled={busy} onPress={() => void end(a.id)} />
              </View>
            ) : null}
            <Text style={muted}>{a.last_login ? tr('apps.last', { when: whenText(a.last_login, tr, locale) }) : a.known ? null : tr('apps.first')}</Text>
          </Panel>
        ))}
        {apps?.length ? <Text style={muted}>{tr('apps.privacy')}</Text> : null}
      </View>
    </DetailScreen>
  );
}
