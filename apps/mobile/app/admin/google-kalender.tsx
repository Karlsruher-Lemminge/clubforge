/** Verwaltung › Google-Kalender (F-CAL-02), eigenständige Seite; der Inhalt steckt in ui/gcal-admin.tsx. */
import { router } from 'expo-router';
import { View } from 'react-native';

import { useAllTerms, useModule } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { AdminPage } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { GcalPanel } from '../../src/ui/gcal-admin';
import { Button, Text } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

export default function GcalAdmin() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const on = useModule('gcal');
  const E = useAllTerms().event;
  return (
    <AdminPage testID="gcal-admin" title={tr('admin.home.gcal')} subtitle={tr('admin.gcal.subtitle', { events: E.other })}>
      {!on ? (
        <View testID="gcal-off" style={{ maxWidth: 640, padding: 24, gap: 10, borderWidth: 1, borderStyle: 'dashed', borderColor: t.border, borderRadius: CARD_RADIUS }}>
          <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23 }}>{tr('admin.gcal.off')}</Text>
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="gcal-to-modules" label={tr('admin.toModules')} onPress={() => router.push('/admin/module' as never)} />
          </View>
        </View>
      ) : (
        <GcalPanel />
      )}
    </AdminPage>
  );
}
