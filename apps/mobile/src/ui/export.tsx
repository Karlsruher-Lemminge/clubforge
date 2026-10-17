/**
 * Teilnehmerliste exportieren (F-RSVP-05 AK2): CSV über REST, nur online. Im Web lädt der Browser die Datei herunter
 * (Sitzungs-Cookie), in der App geht sie über „Teilen“ an eine andere App.
 */
import { Q_CAN_EXPORT_PARTICIPANTS } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useState } from 'react';
import { Platform, Share, View } from 'react-native';

import { ApiError } from '../auth/types';
import { useErrorText, useI18n } from '../i18n';
import { useMe, useSession } from '../session';
import { FS } from './fonts';
import { Button, Text } from './kit';
import { useTheme } from './theme';

export function ExportParticipants({ occurrenceId }: { occurrenceId: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const showError = useErrorText();
  const me = useMe();
  const { auth } = useSession();
  const may = useQuery<{ may_export: number }>(Q_CAN_EXPORT_PARTICIPANTS, [occurrenceId, me]).data[0]?.may_export === 1;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  if (!may) return null;

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const path = `/api/v1/occurrences/${occurrenceId}/participants.csv`;
      const token = Platform.OS === 'web' ? null : await auth.getToken();
      const res = await fetch(auth.apiBase + path, {
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token.token}` } : {},
      });
      if (!res.ok) {
        const p = (await res.json().catch(() => null)) as { code?: string; detail?: string } | null;
        throw new ApiError(res.status, p?.code, p?.detail || undefined);
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'teilnehmer.csv';
      if (Platform.OS === 'web') {
        const url = URL.createObjectURL(await res.blob());
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      } else {
        await Share.share({ title: name, message: (await res.text()).replace(/^\uFEFF/, '') });
      }
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: 4, alignItems: 'flex-start' }}>
      <Button testID="participants-export" kind="secondary" label={busy ? tr('profile.participants.busy') : tr('profile.participants.export')} disabled={busy} onPress={() => void run()} />
      {error != null ? (
        <Text testID="participants-export-error" style={{ fontSize: FS.sm, color: t.danger }}>
          {showError(error)}
        </Text>
      ) : null}
    </View>
  );
}
