/**
 * Teilnehmerliste exportieren (F-RSVP-05 AK2): CSV über REST, nur online. Im Web lädt der Browser die Datei herunter
 * (Sitzungs-Cookie), in der App geht sie über „Teilen“ an eine andere App.
 *
 * Dazu „Teilen oder in den Kalender“ im Kopf des Termin-Details (Entwurf „Startblock“): Link auf den Termin teilen und,
 * im Web, den einen Termin als .ics-Datei für den eigenen Kalender. Das Abo aller Termine bleibt im Profil (iCal).
 */
import { dateLocale, fmtDayLong, fmtTime, Q_CAN_EXPORT_PARTICIPANTS } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { Share as LucideShare } from 'lucide-react-native';
import { useState } from 'react';
import { Modal, Platform, Pressable, Share, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ApiError } from '../auth/types';
import { useClubs } from '../clubs/context';
import { SAME_ORIGIN } from '../config';
import { useErrorText, useI18n } from '../i18n';
import { useMe, useSession } from '../session';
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
      const token = SAME_ORIGIN ? null : await auth.getToken();
      const res = await fetch(auth.apiBase + path, {
        credentials: 'include',
        headers: token ? { Authorization: `Bearer ${token.token}` } : {},
      });
      if (!res.ok) {
        const p = (await res.json().catch(() => null)) as { code?: string; detail?: string } | null;
        throw new ApiError(res.status, p?.code, p?.detail || undefined);
      }
      const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'teilnehmer.csv';
      if (Platform.OS === 'web') download(name, await res.blob());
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

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export interface ShareableOccurrence {
  id: string;
  title: string;
  start_at: string;
  end_at: string;
  location: string | null;
  description: string | null;
  cancelled_at: string | null;
}

/** UTC-Zeitstempel für iCalendar: 20261024T080000Z */
const icsTime = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** Text nach RFC 5545 maskieren und lange Zeilen falten. */
const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const fold = (line: string) => line.match(/.{1,73}/g)?.join('\r\n ') ?? line;

/** Ein Termin als .ics; UID wie im Kalender-Abo (ical.py: Einzeltermin-ID), damit er mit Abo nicht doppelt erscheint. */
export function occurrenceIcs(o: ShareableOccurrence, link: string): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//clubforge//Termin//DE',
    'BEGIN:VEVENT',
    `UID:${o.id}@clubforge`,
    `DTSTAMP:${icsTime(new Date().toISOString())}`,
    `DTSTART:${icsTime(o.start_at)}`,
    `DTEND:${icsTime(o.end_at)}`,
    `SUMMARY:${icsText(o.title)}`,
    o.location ? `LOCATION:${icsText(o.location)}` : null,
    o.description ? `DESCRIPTION:${icsText(o.description)}` : null,
    `URL:${link}`,
    o.cancelled_at ? 'STATUS:CANCELLED' : null,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return lines.filter((l): l is string => !!l).map(fold).join('\r\n') + '\r\n';
}

/** Knopf im Kopf des Termin-Details: Link teilen und (im Web) den Termin als .ics-Datei. */
export function ShareOccurrence({ o, onNavy }: { o: ShareableOccurrence; onNavy?: boolean }) {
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
      if (!web) await Share.share({ title: o.title, message: `${text}\n${link}`, url: link });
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
    download(`${o.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'termin'}.ics`, new Blob([occurrenceIcs(o, link)], { type: 'text/calendar' }));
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
              {web ? <ListRow testID="occ-ics" icon={CalendarDays} title={tr('calendar.detail.addToCalendar')} onPress={ics} chevron={false} /> : null}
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
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS, width: '100%', maxWidth: 560, alignSelf: 'center', padding: 16, gap: 12 },
});
