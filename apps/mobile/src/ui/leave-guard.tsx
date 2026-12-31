/** Rückfrage „Entwurf verwerfen?“, wenn jemand ein Formular mit ungespeicherten Eingaben verlässt (`leave` in back.ts). */
import { useI18n } from '../i18n';
import { discardDrafts, usePendingLeave } from './back';
import { DiscardDialog } from './confirm';

export function LeaveGuard() {
  const { t: tr } = useI18n();
  const { go, stay } = usePendingLeave();
  if (!go) return null;
  return (
    <DiscardDialog
      testID="leave-draft"
      title={tr('nav.leave.title')}
      body={tr('nav.leave.body')}
      stay={{ testID: 'leave-stay', label: tr('nav.leave.stay'), onPress: stay }}
      discard={{
        testID: 'leave-discard',
        label: tr('nav.leave.discard'),
        onPress: () => {
          discardDrafts();
          stay();
          go();
        },
      }}
    />
  );
}
