/**
 * Teilnehmerliste exportieren (F-RSVP-05 AK2): CSV über REST, nur online. Im Web lädt der Browser die Datei herunter
 * (Sitzungs-Cookie), in der App geht sie über „Teilen“ an eine andere App: unter iOS als Datei, unter Android als Text.
 *
 * Dazu „Teilen oder in den Kalender“ im Kopf des Termin-Details (Entwurf „Startblock“): Link auf den Termin teilen und,
 * den einen Termin in den eigenen Kalender übernehmen: im Web als .ics-Datei, in der App im Dialog des Systems. Das Abo aller Termine bleibt im Profil (iCal).
 */
import { dateLocale, fmtDayLong, fmtTime, type IcsOccurrence, occurrenceIcs, Q_CAN_EXPORT_PARTICIPANTS } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { Share as LucideShare } from 'lucide-react-native';
import { useState } from 'react';
import { Platform, Share, View } from 'react-native';

import { failure } from '../auth/types';
import { addToCalendar } from '../calendar-entry';
import { useClubs } from '../clubs/context';
import { SAME_ORIGIN } from '../config';
import { useErrorText, useI18n } from '../i18n';
import { useMe, useSession } from '../session';
import { shareText } from '../share-file';
import { FS } from './fonts';
import { CalendarDays, ExternalLink, type IconType } from './icons';
import { Button, Group, IconButton, ListRow, Text } from './kit';
import { Sheet } from './sheet';
import { useTheme } from './theme';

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

/** Knopf im Kopf des Termin-Details: Link teilen und den Termin in den eigenen Kalender übernehmen. */
export function ShareOccurrence({ o, onNavy }: { o: IcsOccurrence; onNavy?: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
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
  const toCalendar = () => {
    if (!web) {
      // Unser Blatt erst danach schließen: Es trägt den Dialog des Systems und nähme ihn mit
      setNote(null);
      // Den Stand „abgesagt“ der .ics-Datei kennt der Dialog nicht
      addToCalendar(o.cancelled_at ? { ...o, title: `${tr('calendar.cancelled')}: ${o.title}` } : o, link).then((added) => added && setOpen(false), (e: unknown) => setNote(showError(e)));
      return;
    }
    const name = `${o.title.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'termin'}.ics`;
    download(name, new Blob([occurrenceIcs(o, link)], { type: 'text/calendar' }));
    setOpen(false);
  };

  return (
    <>
      <IconButton testID="occ-share" icon={ShareIcon} label={tr('calendar.detail.share')} onNavy={onNavy} onPress={() => (setNote(null), setOpen(true))} />
      {open ? (
        <Sheet testID="occ-share-sheet" onClose={() => setOpen(false)} title={o.title} background={t.bg}>
          <Group>
            <ListRow testID="occ-share-link" icon={ExternalLink} title={web && !canShare ? tr('calendar.detail.copyLink') : tr('calendar.detail.shareLink')} onPress={() => void shareLink()} chevron={false} />
            <ListRow testID="occ-ics" icon={CalendarDays} title={tr(web ? 'calendar.detail.addToCalendar' : 'calendar.detail.addToCalendarApp')} onPress={toCalendar} chevron={false} />
          </Group>
          {note ? (
            <Text testID="occ-share-note" style={{ fontSize: FS.sm, color: t.muted }}>
              {note}
            </Text>
          ) : null}
        </Sheet>
      ) : null}
    </>
  );
}
