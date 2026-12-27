/** Rückfrage beim Abmelden, wenn Änderungen noch nicht beim Server sind (`logout` in session.tsx): nie still verwerfen. */
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { DiscardDialog } from './confirm';

export function LogoutGuard() {
  const { t: tr } = useI18n();
  const { unsent, stay, logout } = useSession();
  if (!unsent) return null;
  return (
    <DiscardDialog
      testID="logout-unsent"
      title={tr('nav.unsent.title')}
      body={tr('nav.unsent.body')}
      stay={{ testID: 'logout-stay', label: tr('nav.unsent.stay'), onPress: stay }}
      discard={{ testID: 'logout-discard', label: tr('nav.unsent.discard'), onPress: () => void logout(true) }}
    />
  );
}
