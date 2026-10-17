/** Verwaltung › Integrationen (SPEC-plattform § 4.4), eigenständige Seite; der Inhalt steckt in ui/integrations-admin.tsx. */
import { useModule } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useIsClubAdmin } from '../../src/data';
import { IntegrationsPanel } from '../../src/ui/integrations-admin';
import { DetailScreen, EmptyState } from '../../src/ui/kit';

export default function IntegrationsAdmin() {
  const { t: tr } = useI18n();
  const admin = useIsClubAdmin();
  const on = useModule('integrations');
  return (
    <DetailScreen testID="integrations-admin" title={tr('admin.home.integrations')} subtitle={tr('admin.integrations.subtitle')} back="/profil">
      {!admin ? (
        <EmptyState>{tr('admin.adminsOnly')}</EmptyState>
      ) : !on ? (
        <EmptyState testID="integrations-off">{tr('admin.integrations.off')}</EmptyState>
      ) : (
        <IntegrationsPanel />
      )}
    </DetailScreen>
  );
}
