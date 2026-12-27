/** Unterhaltung archivieren oder zurückholen, mit Hinweis und „Rückgängig“: aus der Zeile der Liste und aus den Details. */
import { archiveForMe } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useCallback } from 'react';

import { useI18n } from './i18n';
import { useMe } from './session';
import { showUndo } from './ui/undo-hint';

export function useArchiveChat(): (id: string, title: string, archived: boolean) => void {
  const db = usePowerSync();
  const me = useMe();
  const { t: tr } = useI18n();
  return useCallback(
    (id, title, archived) => {
      void archiveForMe(db, me, id, archived);
      showUndo(tr(archived ? 'chat.swipe.archived' : 'chat.swipe.restored', { title }), () => void archiveForMe(db, me, id, !archived));
    },
    [db, me, tr],
  );
}
