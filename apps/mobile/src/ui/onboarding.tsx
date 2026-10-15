/** Onboarding beim ersten Login (F-AUTH-04): einmal zur Seite /willkommen, sobald der erste Sync durch ist. */
import { useStatus } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useRef } from 'react';

import { useMySetting } from './digest';

export function OnboardingGate() {
  const { hasSynced } = useStatus();
  const { onboardedAt, loaded } = useMySetting();
  const sent = useRef(false);
  useEffect(() => {
    // Erst nach dem ersten vollständigen Sync entscheiden: vorher fehlt die eigene Zeile auch bei erledigtem Onboarding
    if (!hasSynced || !loaded || onboardedAt || sent.current) return;
    sent.current = true;
    router.replace('/willkommen' as never);
  }, [hasSynced, loaded, onboardedAt]);
  return null;
}
