/** Verwaltung › Integrationen (SPEC-plattform § 4.4), eigenständige Seite; der Inhalt steckt in ui/integrations-admin.tsx. */
import { useModule } from '../../src/club-config';
import { useIsClubAdmin } from '../../src/data';
import { IntegrationsPanel } from '../../src/ui/integrations-admin';
import { DetailScreen, EmptyState } from '../../src/ui/kit';

export default function IntegrationsAdmin() {
  const admin = useIsClubAdmin();
  const on = useModule('integrations');
  return (
    <DetailScreen testID="integrations-admin" title="Integrationen" subtitle="Dienstkonten, Tokens, Webhooks und Erweiterungsdaten" back="/profil">
      {!admin ? (
        <EmptyState>Diese Seite ist nur für Vereins-Admins.</EmptyState>
      ) : !on ? (
        <EmptyState testID="integrations-off">Integrationen sind ausgeschaltet. Einschalten unter Verwaltung › Module.</EmptyState>
      ) : (
        <IntegrationsPanel />
      )}
    </DetailScreen>
  );
}
