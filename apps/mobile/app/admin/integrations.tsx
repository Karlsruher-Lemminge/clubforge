/** Verwaltung › Integrationen (SPEC-plattform § 4.4), eigenständige Seite; der Inhalt steckt in ui/integrations-admin.tsx. */
import { useModule } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { AdminPage, useAdminAction } from '../../src/ui/admin';
import { ModuleOff } from '../../src/ui/admin-forms';
import { IntegrationsPanel } from '../../src/ui/integrations-admin';

export default function IntegrationsAdmin() {
  const { t: tr } = useI18n();
  const on = useModule('integrations');
  const a = useAdminAction();
  return (
    <AdminPage testID="integrations-admin" title={tr('admin.home.integrations')} subtitle={tr('admin.integrations.subtitle')} action={on ? undefined : a}>
      {on ? <IntegrationsPanel /> : <ModuleOff testID="integrations-off" module="integrations" text={tr('admin.integrations.off')} action={a} />}
    </AdminPage>
  );
}
