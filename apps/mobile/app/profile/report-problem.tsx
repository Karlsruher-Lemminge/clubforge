/** Profil › Über die App › Fehler melden (Entwurf Diagnose § 3.3). */
import { View } from 'react-native';

import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { DetailScreen } from '../../src/ui/kit';
import { ProblemReportForm } from '../../src/ui/problem-report';

export default function ReportProblem() {
  const { t: tr } = useI18n();
  const { state, auth, club, signedIn } = useSession();
  return (
    <DetailScreen testID="report-page" title={tr('diag.report')} back="/profile/about">
      <View style={{ maxWidth: 800, width: '100%' }}>
        <ProblemReportForm session={state.status === 'ready' ? { auth, club, db: state.db, me: state.me, signedIn } : undefined} />
      </View>
    </DetailScreen>
  );
}
