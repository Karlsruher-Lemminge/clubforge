/** Verwaltung › Plugins (ADR 0004): Seite im Admin-Bereich; der Inhalt steckt in ui/plugins-admin.tsx. */
import { useModule } from '../../src/club-config';
import { useClubAdminState } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useManagesPlugins } from '../../src/plugins-off';
import { AdminPage, useAdminAction } from '../../src/ui/admin';
import { ModuleOff } from '../../src/ui/admin-forms';
import { PluginsPanel } from '../../src/ui/plugins-admin';

export default function PluginsAdmin() {
  const { t: tr } = useI18n();
  const on = useModule('integrations');
  const manages = useManagesPlugins();
  const admin = useClubAdminState();
  const a = useAdminAction();
  return (
    <AdminPage testID="plugins-admin" title={tr('admin.plugins.title')} subtitle={tr(admin === false ? 'admin.plugins.manageHint' : 'admin.plugins.sub')} action={a} also={manages}>
      {on ? (
        <PluginsPanel a={a} />
      ) : (
        <ModuleOff testID="plugins-off" module="integrations" text={tr('admin.plugins.moduleOff')} action={a} />
      )}
    </AdminPage>
  );
}
