/** Verwaltung › Google-Kalender (F-CAL-02), eigenständige Seite; der Inhalt steckt in ui/gcal-admin.tsx. */
import { useAllTerms, useModule } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { AdminPage, useAdminAction } from '../../src/ui/admin';
import { ModuleOff } from '../../src/ui/admin-forms';
import { GcalPanel } from '../../src/ui/gcal-admin';

export default function GcalAdmin() {
  const { t: tr } = useI18n();
  const on = useModule('gcal');
  const E = useAllTerms().event;
  const a = useAdminAction();
  return (
    <AdminPage testID="gcal-admin" title={tr('admin.home.gcal')} subtitle={tr('admin.gcal.subtitle', { events: E.other })} action={on ? undefined : a}>
      {on ? <GcalPanel /> : <ModuleOff testID="gcal-off" module="gcal" text={tr('admin.gcal.off')} action={a} />}
    </AdminPage>
  );
}
