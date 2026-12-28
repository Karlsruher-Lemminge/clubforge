/**
 * Was die Person gerade prüfen soll: gemeldete Inhalte und Bilder vor der Freigabe. Nur online, der Server grenzt ein, was
 * sie angeht. Eine Quelle für Verwaltung und Glocke, damit beide dieselbe Zahl zeigen.
 */
import type { OpenReviews } from '@clubforge/core';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';

import { useSession } from './session';

type Auth = ReturnType<typeof useSession>['auth'];

/** Was nicht lädt, fehlt. */
export async function fetchReviews(auth: Auth): Promise<Partial<OpenReviews>> {
  const [reports, images] = await Promise.all([
    auth.apiGet<{ reports: { id: string; status: string }[] }>('/api/v1/reports?status=pending&limit=500').then(
      (r) => r.reports.map(({ id, status }) => ({ id, escalated: status === 'escalated' })),
      () => undefined,
    ),
    auth.apiGet<{ images: { rudel_id: string | null }[] }>('/api/v1/image-approvals').then(
      (r) => r.images.map((i) => ({ rudel_id: i.rudel_id })),
      () => undefined,
    ),
  ]);
  return { ...(reports && { reports }), ...(images && { images }) };
}

// Beim nächsten Öffnen der Glocke gleich der letzte Stand, statt kurz die Zahl der ungelesenen Einträge
let last: { of: Auth; value: Partial<OpenReviews> } | null = null;

/** Offenes für die Glocke, bei jedem Öffnen neu; `on`: nur fragen, wenn dort etwas zu prüfen steht. */
export function useReviews(on: boolean): Partial<OpenReviews> {
  const { auth } = useSession();
  const [value, setValue] = useState<Partial<OpenReviews>>(last?.of === auth ? last.value : {});
  useFocusEffect(
    useCallback(() => {
      if (!on) return;
      let live = true;
      void fetchReviews(auth).then((r) => {
        last = { of: auth, value: r };
        if (live) setValue(r);
      });
      return () => {
        live = false;
      };
    }, [auth, on]),
  );
  return value;
}
