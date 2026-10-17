/** Verwaltung › Google-Kalender (F-CAL-02), eigenständige Seite; der Inhalt steckt in ui/gcal-admin.tsx. */
import { useAllTerms, useModule } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useIsClubAdmin } from '../../src/data';
import { GcalPanel } from '../../src/ui/gcal-admin';
import { DetailScreen, EmptyState } from '../../src/ui/kit';

export default function GcalAdmin() {
  const { t: tr } = useI18n();
  const admin = useIsClubAdmin();
  const on = useModule('gcal');
  const E = useAllTerms().event;
  return (
    <DetailScreen testID="gcal-admin" title={tr('admin.home.gcal')} subtitle={tr('admin.gcal.subtitle', { events: E.other })} back="/profil">
      {!admin ? (
        <EmptyState>{tr('admin.adminsOnly')}</EmptyState>
      ) : !on ? (
        <EmptyState testID="gcal-off">{tr('admin.gcal.off')}</EmptyState>
      ) : (
        <GcalPanel />
      )}
    </DetailScreen>
  );
}
