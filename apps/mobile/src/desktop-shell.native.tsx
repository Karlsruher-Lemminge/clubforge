/**
 * App: Mitteilungen über das Push-Gateway an Vereine und Sitzung binden. Dieselben Bausteine wie in der Desktop-App
 * (desktop-shell.desktop.tsx); den Autostart-Schalter gibt es nur dort.
 */
import { Q_APP_BADGE } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useEffect, useRef } from 'react';

import { useClubs } from './clubs/context';
import { useNowIso } from './data';
import { bindPushClub, cleanupPush, ensurePush, handleOpen, onNotificationOpen, onTokenChange, pushSupport, setClubBadge } from './push.native';
import { useMe, useSession } from './session';

export function DesktopLinks(): null {
  const { list, active, switchTo } = useClubs();
  // Während des Renderns, nicht im Effekt: `listenForOpen` (tiefer im Baum) braucht den Verein schon in seinem Effekt
  if (active) bindPushClub(active.host, active.manifest);

  // Einmal lauschen, immer mit dem aktuellen Stand der Vereinsliste
  const now = useRef({ list, switchTo });
  now.current = { list, switchTo };
  useEffect(() => onNotificationOpen((req) => handleOpen(req, now.current.list.clubs.map((c) => c.host), now.current.switchTo)), []);
  useEffect(() => void cleanupPush().catch(() => undefined), []); // hier, weil es auch ohne Sitzung und Verein läuft
  return null;
}

export function DesktopSession() {
  const { state, auth, club } = useSession();
  const ready = state.status === 'ready';
  const usable = pushSupport() === 'ok'; // das Manifest kann den Weg erst nach dem Start melden
  useEffect(() => {
    if (!ready || !usable) return;
    const run = () => void ensurePush(auth).catch(() => undefined); // offline oder Gateway weg: beim nächsten Start erneut
    run();
    return onTokenChange(run);
  }, [ready, usable, auth, club.host]);
  return ready ? <Badge host={club.host} /> : null;
}

function Badge({ host }: { host: string }): null {
  const n = useQuery<{ n: number }>(Q_APP_BADGE, [useMe(), useNowIso()]).data[0]?.n;
  useEffect(() => {
    if (n !== undefined) void setClubBadge(host, n).catch(() => undefined);
  }, [host, n]);
  return null;
}

export function DesktopSettings(): null {
  return null;
}
