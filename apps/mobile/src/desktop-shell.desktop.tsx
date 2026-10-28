/**
 * Desktop-App (SPEC-desktop § 1/2.2): Deep Links (`org.clubforge.app://join?host=…`), Klick auf Mitteilungen anderer
 * Vereine, Mitteilungen nach der Anmeldung einschalten, Schalter für den Autostart (beim ersten Start schaltet ihn die
 * Hülle ein, nicht in Entwicklungsbuilds). Im Web und in der App gibt es dafür leere Fassungen.
 */
import { normalizeHost } from '@clubforge/core';
import { disable, enable, isEnabled } from '@tauri-apps/plugin-autostart';
import { useEffect, useState } from 'react';

import { useClubs } from './clubs/context';
import { forwardErrorsToLog, log, onDeepLink, onPushLost } from './desktop/bridge';
import { useI18n } from './i18n';
import { bindPushClub, ensurePush, onClubSwitchRequest } from './push.desktop';
import { useSession } from './session';
import { SwitchRow } from './ui/kit';
import { Panel } from './ui/profile-kit';

forwardErrorsToLog();
log(3, 'Oberfläche gestartet');

/** Join-Link: wie `useJoinLink` in app/_layout.tsx, nur ohne Umweg über die Route (der Link kommt vom System). */
function joinHost(url: string): string | null {
  const m = /^org\.clubforge\.app:\/{0,2}join\?(.*)$/i.exec(url);
  return m ? new URLSearchParams(m[1]).get('host') : null;
}

export function DesktopLinks(): null {
  const { list, active, adding, switchTo, startAdd } = useClubs();
  // Während des Renderns, nicht im Effekt: `listenForOpen` (tiefer im Baum) braucht den Verein schon in seinem Effekt
  if (active) bindPushClub(active.host, active.manifest);

  useEffect(
    () =>
      onDeepLink((url) => {
        const wanted = joinHost(url);
        if (!wanted) return; // Rückleitungen der Anmeldung holt auth.desktop.ts ab
        log(3, `Join-Link für ${wanted}`);
        let host: string | null = null;
        try {
          host = normalizeHost(wanted);
        } catch {
          /* ungültig: Eingabemaske mit dem Rohwert, die Prüfung meldet den Fehler */
        }
        if (host && list.clubs.some((c) => c.host === host)) switchTo(host);
        else startAdd(wanted);
      }),
    [list.clubs, switchTo, startAdd],
  );

  useEffect(() => log(3, `Vereine: ${list.clubs.length}, aktiv: ${active?.host ?? '-'}${adding ? `, verbinden: ${adding.host ?? '(Eingabe)'}` : ''}`), [list.clubs.length, active?.host, adding]);

  useEffect(() => onClubSwitchRequest((host) => list.clubs.some((c) => c.host === host) && switchTo(host)), [list.clubs, switchTo]);

  return null;
}

/** Nach der Anmeldung bzw. beim Start eines Vereins: Mitteilungen über das Gateway einschalten (falls nicht abgewählt). */
export function DesktopSession(): null {
  const { state, auth, club } = useSession();
  const ready = state.status === 'ready';
  useEffect(() => {
    if (ready) void ensurePush(auth).catch(() => undefined); // offline oder Gateway weg: beim nächsten Start erneut
  }, [ready, auth, club.host]);
  // Gateway hat das Gerät vergessen: aktiven Verein gleich neu anmelden, die anderen beim nächsten Wechsel (ensurePush)
  useEffect(
    () => (ready ? onPushLost((hosts) => hosts.includes(club.host) && void ensurePush(auth).catch(() => undefined)) : undefined),
    [ready, auth, club.host],
  );
  return null;
}

export function DesktopSettings() {
  const { t: tr } = useI18n();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    void isEnabled()
      .then(setOn)
      .catch(() => setOn(null));
  }, []);
  if (on === null) return null;
  return (
    <Panel testID="desktop-autostart">
      <SwitchRow
        testID="desktop-autostart-switch"
        label={tr('profile.devices.autostart')}
        help={tr('profile.devices.autostartHelp')}
        value={on}
        onChange={(v) => {
          setOn(v);
          void (v ? enable() : disable()).catch(() => setOn(!v));
        }}
      />
    </Panel>
  );
}
