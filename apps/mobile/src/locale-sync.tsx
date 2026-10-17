/**
 * Nach der Anmeldung: Sprache vom Server holen und eine lokale Wahl hochladen.
 * Liegt nicht in `i18n.tsx`, weil die Sitzung die Sprache liest und dieser Teil die Sitzung braucht.
 *
 * Ohne Festlegung auf dem Server schreibt der Server Mails und Push auf Deutsch. Zeigt die App nach dem ersten Sync
 * Englisch (Gerät oder frühere Wahl auf diesem Gerät), lädt sie das einmal hoch, damit Mails und Push dazu passen.
 * Deutsch braucht keinen Eintrag; so legt ein deutsches Gerät nichts fest, was andere Geräte umschalten würde.
 */
import { Q_MY_LOCALE, setMemberLocale } from '@clubforge/core';
import { useQuery, useStatus } from '@powersync/react';
import { useEffect, useRef } from 'react';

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
  const { hasSynced } = useStatus();
  const remote = data[0]?.locale;
  const offered = useRef(false);

  useEffect(() => {
    registerLocalePersist((next) => {
      void setMemberLocale(db, me, next);
    });
    if (localeDirty()) void setMemberLocale(db, me, activeLocale());
    return () => registerLocalePersist(null);
  }, [db, me]);

  useEffect(() => {
    // Erst nach dem ersten Sync: vorher fehlt die Zeile auch dann, wenn der Server eine Sprache kennt
    if (!hasSynced || remote != null || offered.current || localeDirty()) return;
    offered.current = true;
    if (activeLocale() === 'en') void setMemberLocale(db, me, 'en');
  }, [hasSynced, remote, db, me]);

  useEffect(() => {
    applyRemote(remote);
  }, [remote, applyRemote]);

  return null;
}
