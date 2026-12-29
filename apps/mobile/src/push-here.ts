/**
 * Kommt Push auf diesem Gerät an? Nur nach dem Stand des Geräts, ohne Verbindung; ob der Verein es kennt, zeigt „Geräte“.
 * `null`, solange es noch nicht feststeht. Neu gefragt, wenn die Seite wieder vorn ist, etwa nach dem Einschalten.
 */
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import { pushSupport, thisBrowserEndpoint } from './push';

export type PushHere = 'on' | 'off' | 'unsupported';

export function usePushHere(): PushHere | null {
  const [state, setState] = useState<PushHere | null>(null);
  useFocusEffect(
    useCallback(() => {
      let current = true;
      const support = pushSupport();
      // Auf dem iPhone im Browser geht es nach dem Hinzufügen zum Home-Bildschirm; der Weg steht unter „Geräte“
      if (support !== 'ok') setState(support === 'needs-install' ? 'off' : 'unsupported');
      else void thisBrowserEndpoint().then((e) => current && setState(e ? 'on' : 'off'));
      return () => {
        current = false;
      };
    }, []),
  );
  return state;
}
