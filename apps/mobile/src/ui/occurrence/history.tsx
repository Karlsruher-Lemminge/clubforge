/**
 * Änderungsverlauf (F-EVT-02 AK6) für alle, die den Termin bearbeiten dürfen: wer wann Zeit, Ort, Titel, Limit oder
 * Absage geändert hat. Online vom Server gelesen, erst beim Aufklappen; auf den Geräten liegt er nicht.
 */
import { dateLocale, fmtDay, fmtTime, localDate } from '@clubforge/core';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../club-config';
import { useErrorText, useI18n } from '../../i18n';
import { useSession } from '../../session';
import { FS } from '../fonts';
import { History } from '../icons';
import { Button, Text } from '../kit';
import { useTheme } from '../theme';
import { FoldRow } from './rows';

type Span = [string, string];
type Pair<T> = [T | null, T | null] | null;
interface Entry {
  at: string;
  by: string | null;
  /** ohne Namen: anonymisiert */
  name: string | null;
  /** Dienst, der den Termin pflegt */
  service: string | null;
  series: boolean;
  /** `null`: Aus der Zeit, als vorher und nachher noch nicht festgehalten wurden */
  changes: { time?: Pair<Span>; title?: Pair<string>; location?: Pair<string>; capacity?: Pair<number> };
  cancelled: boolean | null;
  reason: string | null;
}

const FIELDS = ['time', 'location', 'title', 'capacity'] as const;

export function HistoryRow({ occurrenceId, allDay }: { occurrenceId: string; allDay: boolean }) {
  const { t: tr } = useI18n();
  return (
    <FoldRow testID="occ-history" icon={History} title={tr('calendar.history.title')}>
      <Entries occurrenceId={occurrenceId} allDay={allDay} />
    </FoldRow>
  );
}

function Entries({ occurrenceId, allDay }: { occurrenceId: string; allDay: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const E = useAllTerms().event;
  const { auth } = useSession();
  const errorText = useErrorText();
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let on = true;
    setError(null);
    auth
      .apiGet<{ entries: Entry[] }>(`/api/v1/occurrences/${encodeURIComponent(occurrenceId)}/history`)
      .then((r) => on && setEntries(r.entries))
      .catch((e: unknown) => on && setError(errorText(e)));
    return () => {
      on = false;
    };
  }, [auth, occurrenceId, attempt, errorText]);

  const muted = { fontSize: FS.sm, color: t.muted };
  if (error)
    return (
      <View style={{ gap: 8, alignItems: 'flex-start' }}>
        <Text testID="occ-history-error" style={muted}>{error}</Text>
        <Button kind="secondary" label={tr('calendar.history.retry')} onPress={() => setAttempt((n) => n + 1)} />
      </View>
    );
  if (!entries) return <Text style={muted}>{tr('common.loading')}</Text>;
  if (!entries.length) return <Text testID="occ-history-empty" style={muted}>{tr('calendar.history.empty')}</Text>;

  const span = ([start, end]: Span) => {
    if (allDay) return fmtDay(start, dl);
    const until = localDate(start) === localDate(end) ? fmtTime(end, dl) : `${fmtDay(end, dl)}, ${fmtTime(end, dl)}`;
    return `${fmtDay(start, dl)}, ${fmtTime(start, dl)}–${until}`;
  };
  const value = (f: (typeof FIELDS)[number], v: Span | string | number | null): string =>
    v === null || v === '' ? tr(`calendar.history.none.${f}`) : f === 'time' ? span(v as Span) : String(v);
  const who = (e: Entry) => e.name ?? (e.by ? tr('calendar.formerMember') : (e.service ?? tr('calendar.history.system')));

  return (
    <View testID="occ-history-list" style={{ gap: 14 }}>
      {entries.map((e, i) => (
        <View key={`${e.at}/${i}`} testID="occ-history-entry" style={{ gap: 2 }}>
          <Text style={muted}>
            {`${fmtDay(e.at, dl)}, ${fmtTime(e.at, dl)} · ${who(e)}${e.series ? ` · ${tr('calendar.history.series')}` : ''}`}
          </Text>
          {e.cancelled === null ? null : (
            <Text style={{ fontSize: FS.md, color: t.text }}>
              {tr(e.cancelled ? 'calendar.history.cancelled' : 'calendar.history.uncancelled')}
              {e.reason ? `: ${e.reason}` : ''}
            </Text>
          )}
          {FIELDS.map((f) => {
            const pair = e.changes[f];
            if (pair === undefined) return null;
            return (
              <Text key={f} style={{ fontSize: FS.md, color: t.text }}>
                {pair
                  ? tr('calendar.history.change', { field: tr(`calendar.history.field.${f}`), before: value(f, pair[0]), after: value(f, pair[1]) })
                  : tr('calendar.history.changed', { field: tr(`calendar.history.field.${f}`) })}
              </Text>
            );
          })}
        </View>
      ))}
      <Text style={muted}>{tr('calendar.history.note', { one: E.one })}</Text>
    </View>
  );
}
