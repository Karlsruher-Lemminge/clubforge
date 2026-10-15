/** Verwaltung › Google-Kalender (F-CAL-02), eigenständige Seite; der Inhalt steckt in ui/gcal-admin.tsx. */
import { useModule } from '../../src/club-config';
import { useIsClubAdmin } from '../../src/data';
import { GcalPanel } from '../../src/ui/gcal-admin';
import { DetailScreen, EmptyState } from '../../src/ui/kit';

export default function GcalAdmin() {
  const admin = useIsClubAdmin();
  const on = useModule('gcal');
  return (
    <DetailScreen testID="gcal-admin" title="Google-Kalender" subtitle="Termine automatisch in die Kalender des Vereins übertragen" back="/profil">
      {!admin ? (
        <EmptyState>Diese Seite ist nur für Vereins-Admins.</EmptyState>
      ) : !on ? (
        <EmptyState testID="gcal-off">Google-Kalender ist ausgeschaltet. Einschalten unter Verwaltung › Module.</EmptyState>
      ) : (
        <GcalPanel />
      )}
    </DetailScreen>
  );
}
