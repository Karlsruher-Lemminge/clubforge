/** Verwaltung › Integrationen (SPEC-plattform § 4.4), eigenständige Seite; der Inhalt steckt in ui/integrations-admin.tsx. */
import { router } from 'expo-router';
import { View } from 'react-native';

import { useModule } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { AdminPage } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { IntegrationsPanel } from '../../src/ui/integrations-admin';
import { Button, Text } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

export default function IntegrationsAdmin() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const on = useModule('integrations');
  return (
    <AdminPage testID="integrations-admin" title={tr('admin.home.integrations')} subtitle={tr('admin.integrations.subtitle')}>
      {!on ? (
        <View testID="integrations-off" style={{ maxWidth: 640, padding: 24, gap: 10, borderWidth: 1, borderStyle: 'dashed', borderColor: t.border, borderRadius: CARD_RADIUS }}>
          <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23 }}>{tr('admin.integrations.off')}</Text>
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="integrations-to-modules" label={tr('admin.toModules')} onPress={() => router.push('/admin/module' as never)} />
          </View>
        </View>
      ) : (
        <IntegrationsPanel />
      )}
    </AdminPage>
  );
}
