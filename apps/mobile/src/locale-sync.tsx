/**
 * Nach der Anmeldung: Sprache vom Server holen und eine lokale Wahl hochladen.
 * Liegt nicht in `i18n.tsx`, weil die Sitzung die Sprache liest und dieser Teil die Sitzung braucht.
 */
import { Q_MY_LOCALE, setMemberLocale } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useEffect } from 'react';

import { useI18n } from './i18n';
import { activeLocale, localeDirty, registerLocalePersist } from './locale-active';
import { useSession } from './session';

export function LocaleFromAccount() {
  const { state } = useSession();
  const { applyRemote } = useI18n();
  if (state.status !== 'ready') return null;
  return <LocaleSync me={state.me} db={state.db} applyRemote={applyRemote} />;
}

function LocaleSync({
  me,
  db,
  applyRemote,
}: {
  me: string;
  db: Parameters<typeof setMemberLocale>[0];
  applyRemote: (remote: string | null | undefined) => void;
}) {
  const { data } = useQuery<{ locale: string | null }>(Q_MY_LOCALE, [me]);
  const remote = data[0]?.locale;

  useEffect(() => {
    registerLocalePersist((next) => {
      void setMemberLocale(db, me, next);
    });
    if (localeDirty()) void setMemberLocale(db, me, activeLocale());
    return () => registerLocalePersist(null);
  }, [db, me]);

  useEffect(() => {
    applyRemote(remote);
  }, [remote, applyRemote]);

  return null;
}
