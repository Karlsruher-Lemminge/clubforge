/** Verwaltung › Google-Kalender (F-CAL-02), eigenständige Seite; der Inhalt steckt in ui/gcal-admin.tsx. */
import { useIsClubAdmin } from '../../src/data';
import { GcalPanel } from '../../src/ui/gcal-admin';
import { DetailScreen, EmptyState } from '../../src/ui/kit';

export default function GcalAdmin() {
  const admin = useIsClubAdmin();
  return (
    <DetailScreen testID="gcal-admin" title="Google-Kalender" subtitle="Termine automatisch in die Kalender des Vereins übertragen" back="/profil">
      {admin ? <GcalPanel /> : <EmptyState>Diese Seite ist nur für Vereins-Admins.</EmptyState>}
    </DetailScreen>
  );
}
