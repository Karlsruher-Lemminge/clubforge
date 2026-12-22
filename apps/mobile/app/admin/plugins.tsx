/** Verwaltung › Plugins (ADR 0004): Seite im Admin-Bereich; der Inhalt steckt in ui/plugins-admin.tsx. */
import { router } from 'expo-router';

import { useModule } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { AdminPage, useAdminAction } from '../../src/ui/admin';
import { EmptyState } from '../../src/ui/kit';
import { PluginsPanel } from '../../src/ui/plugins-admin';

export default function PluginsAdmin() {
  const { t: tr } = useI18n();
  const on = useModule('integrations');
  const a = useAdminAction();
  return (
    <AdminPage testID="plugins-admin" title={tr('admin.plugins.title')} subtitle={tr('admin.plugins.sub')} action={a}>
      {on ? (
        <PluginsPanel a={a} />
      ) : (
        <EmptyState testID="plugins-off" action={{ label: tr('admin.toModules'), onPress: () => router.push('/admin/module' as never) }}>
          {tr('admin.integrations.off')}
        </EmptyState>
      )}
    </AdminPage>
  );
}
