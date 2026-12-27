/**
 * Teilnehmerliste exportieren (F-RSVP-05 AK2): CSV über REST, nur online. Im Web lädt der Browser die Datei herunter
 * (Sitzungs-Cookie), in der App geht sie über „Teilen“ an eine andere App: unter iOS als Datei, unter Android als Text.
 *
 * Dazu „Teilen oder in den Kalender“ im Kopf des Termin-Details (Entwurf „Startblock“): Link auf den Termin teilen und,
 * im Web und unter iOS, den einen Termin als .ics-Datei für den eigenen Kalender. Das Abo aller Termine bleibt im Profil (iCal).
 */
import { dateLocale, fmtDayLong, fmtTime, type IcsOccurrence, occurrenceIcs, Q_CAN_EXPORT_PARTICIPANTS } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { Share as LucideShare } from 'lucide-react-native';
import { useState } from 'react';
import { Modal, Platform, Pressable, Share, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from './insets';

import { failure } from '../auth/types';
import { useClubs } from '../clubs/context';
import { SAME_ORIGIN } from '../config';
import { useErrorText, useI18n } from '../i18n';
import { useMe, useSession } from '../session';
import { shareText } from '../share-file';
import { FS } from './fonts';
import { CalendarDays, ExternalLink, type IconType } from './icons';
import { Button, Group, IconButton, ListRow, Text } from './kit';
import { RADIUS, useTheme } from './theme';

/** Teilen-Symbol (lucide „Share“), mit dem schmalen Typ aus icons.ts. */
const ShareIcon = LucideShare as unknown as IconType;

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
      const path = `/api/v1/occurrences/${encodeURIComponent(occurrenceId)}/participants.csv`;
      const res = await fetch(auth.apiBase + path, { credentials: 'same-origin', headers: await auth.headers() });
      if (!res.ok) throw await failure(res);
      const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'teilnehmer.csv';
      if (Platform.OS === 'web') download(name, await res.blob());
      else if (Platform.OS === 'ios') await shareText(csvText(await res.text()), name);
      else await Share.share({ title: name, message: (await res.text()).replace(/^\uFEFF/, '') });
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ alignItems: 'flex-end', flexShrink: 1 }}>
      <Button testID="participants-export" kind="ghost" label={busy ? tr('profile.participants.busy') : tr('profile.participants.export')} disabled={busy} onPress={() => void run()} />
      {error != null ? (
        <Text testID="participants-export-error" style={{ fontSize: FS.sm, color: t.danger }}>
          {showError(error)}
        </Text>
      ) : null}
    </View>
  );
}

/** `text()` entfernt das BOM, an dem Excel und Numbers UTF-8 erkennen. */
const csvText = (s: string) => `\uFEFF${s.replace(/^\uFEFF/, '')}`;

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Knopf im Kopf des Termin-Details: Link teilen und den Termin als .ics-Datei. Android nicht: Die Dateifreigabe an andere
 * Apps braucht dort ein weiteres natives Paket.
 */
export function ShareOccurrence({ o, onNavy }: { o: IcsOccurrence; onNavy?: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const insets = useSafeAreaInsets();
  const host = useClubs().active?.host ?? '';
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const web = Platform.OS === 'web';
  const canShare = web && typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const origin = SAME_ORIGIN && typeof window !== 'undefined' ? window.location.origin : `https://${host}`;
  const link = `${origin}/termin/${o.id}`;
  const dl = dateLocale(locale);
  const text = tr('calendar.detail.shareText', { title: o.title, day: fmtDayLong(o.start_at, dl, 'other'), time: fmtTime(o.start_at, dl) });

  const shareLink = async () => {
    try {
      // iOS teilt `url` als eigenes Element neben dem Text, Android kennt es nicht
      if (Platform.OS === 'ios') await Share.share({ message: text, url: link });
      else if (!web) await Share.share({ title: o.title, message: `${text}\n${link}` });
      else if (canShare) await navigator.share({ title: o.title, text, url: link });
      else {
        await navigator.clipboard.writeText(link);
        setNote(tr('calendar.detail.linkCopied'));
        return;
      }
      setOpen(false);
    } catch {
      // Abgebrochen oder nicht erlaubt: Link wenigstens kopieren
      if (web && typeof navigator !== 'undefined' && navigator.clipboard) {
        await navigator.clipboard.writeText(link).catch(() => undefined);
        setNote(tr('calendar.detail.linkCopied'));
      }
    }
  };
  const ics = () => {
    const name = `${o.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'termin'}.ics`;
    const body = occurrenceIcs(o, link);
    if (!web) {
      // Unser Blatt erst danach schließen: Es trägt das Teilen-Blatt und nähme es mit
      shareText(body, name, () => setOpen(false)).catch(() => setNote(tr('attachments.fileUnavailable')));
      return;
    }
    download(name, new Blob([body], { type: 'text/calendar' }));
    setOpen(false);
  };

  return (
    <>
      <IconButton testID="occ-share" icon={ShareIcon} label={tr('calendar.detail.share')} onNavy={onNavy} onPress={() => (setNote(null), setOpen(true))} />
      {open ? (
        <Modal visible transparent animationType="fade" onRequestClose={() => setOpen(false)} statusBarTranslucent>
          <Pressable style={styles.backdrop} onPress={() => setOpen(false)} accessibilityLabel={tr('common.close')} accessibilityRole="button" />
          <View testID="occ-share-sheet" style={[styles.sheet, { backgroundColor: t.bg, paddingBottom: Math.max(insets.bottom, 16) }]}>
            <Text accessibilityRole="header" numberOfLines={2} style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>
              {o.title}
            </Text>
            <Group>
              <ListRow testID="occ-share-link" icon={ExternalLink} title={web && !canShare ? tr('calendar.detail.copyLink') : tr('calendar.detail.shareLink')} onPress={() => void shareLink()} chevron={false} />
              {Platform.OS !== 'android' ? <ListRow testID="occ-ics" icon={CalendarDays} title={tr('calendar.detail.addToCalendar')} onPress={ics} chevron={false} /> : null}
            </Group>
            {note ? (
              <Text testID="occ-share-note" style={{ fontSize: FS.sm, color: t.muted }}>
                {note}
              </Text>
            ) : null}
            <Button kind="ghost" label={tr('common.close')} onPress={() => setOpen(false)} style={{ alignSelf: 'flex-end' }} />
          </View>
        </Modal>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS, width: '100%', maxWidth: 560, alignSelf: 'center', marginTop: 'auto', padding: 16, gap: 12 },
});
