/** „Wer kommt“: Belegung und die ersten Gesichter als Zeile, aufgeklappt die Liste mit Status, Gästen und Export. */
import { seats, statusLabel } from '@clubforge/core';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { type OccurrenceRow, useNowIso, useParticipants } from '../../data';
import { useI18n } from '../../i18n';
import { useMe } from '../../session';
import { ExportParticipants } from '../export';
import { SeatsBar } from '../seats';
import { FS } from '../fonts';
import { GuestList, PersonRow } from '../guests';
import { Users } from '../icons';
import { Avatar, Button, Tag, Text } from '../kit';
import { useTheme } from '../theme';
import { AnswerFor } from './answer-for';
import { FoldRow } from './rows';

/** So viele Teilnehmende stehen ohne „Alle anzeigen“ in der Liste. */
const PEOPLE_SHOWN = 8;
/** So viele Namen stehen in der zugeklappten Zeile, so viele Gesichter davor. */
const NAMES_SHOWN = 3;
const FACES_SHOWN = 4;

/** Ton der Status-Marke: Dabei auf Chip-Fläche, Vielleicht ruhig, Warteliste gestrichelt. */
const statusTone = (s: string) => (s === 'going' ? 'chip' : s === 'maybe' ? 'muted' : s === 'waitlist' ? 'dashed' : 'outline');

/** Verantwortliche des Termins (JSON-Spalte); Unlesbares zählt als keine. */
export function responsibleIds(o: Pick<OccurrenceRow, 'responsible_ids'>): string[] {
  try {
    const v: unknown = JSON.parse(o.responsible_ids ?? '[]');
    return Array.isArray(v) ? (v as string[]) : [];
  } catch {
    return [];
  }
}

export function PeopleSection({ o, open }: { o: OccurrenceRow; open: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const me = useMe();
  const { data: people } = useParticipants(o.id);
  const [all, setAll] = useState(false);
  const hidden = o.participants_visibility === 'responsible' && !o.i_am_responsible;
  const responsible = useMemo(() => new Set(responsibleIds(o)), [o]);
  const taken = (o.going ?? 0) + (o.guests ?? 0);
  const label = (p: (typeof people)[number]) => p.display_name ?? tr('calendar.formerMember');
  const sure = people.filter((p) => p.status === 'going');
  const names = sure.slice(0, NAMES_SHOWN).map((p) => (p.member_id === me ? tr('rides.you') : label(p)));
  const rest = sure.length - names.length;
  const joined = rest ? tr('calendar.detail.namesMore', { names: names.join(', '), count: rest }) : names.join(', ');
  const guests = o.guests ? tr('calendar.detail.withGuests', { count: o.guests }) : null;
  const empty = !hidden && people.length === 0 && !taken;
  // Vorbei oder abgesagt: Niemand kann mehr zusagen, freie Plätze und Aufforderungen führen ins Leere
  const over = o.end_at <= useNowIso() || !!o.cancelled_at;
  const subtitle = hidden ? tr('calendar.listHidden') : empty ? (over ? null : tr('calendar.noRsvps')) : (guests ?? joined);
  const shown = all ? people : people.slice(0, PEOPLE_SHOWN);
  // Verantwortliche exportieren auch eine leere Liste
  const foldable = !hidden && (people.length > 0 || !!o.i_am_responsible || !!o.may_edit);
  const missing = o.min_participants && !over ? o.min_participants - (o.going ?? 0) : 0;
  const going = seats(o, locale);
  return (
    <FoldRow
      testID="occ-people"
      icon={Users}
      startOpen={open}
      title={
        <Text testID="capacity" style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text, fontVariant: ['tabular-nums'] }}>
          {taken ? (
            <>
              {taken}
              {o.capacity ? tr('calendar.ofCapacity', { capacity: o.capacity }) : ''}
              {tr('calendar.goingWord')}
            </>
          ) : over ? (
            tr('calendar.seats.nobody')
          ) : o.capacity ? (
            tr('calendar.seats.free', { count: o.capacity })
          ) : (
            tr('calendar.seats.none')
          )}
          {o.maybe ? tr('calendar.maybeCount', { count: o.maybe }) : ''}
          {o.waitlist ? tr('calendar.waitlistCount', { count: o.waitlist }) : ''}
        </Text>
      }
      subtitle={
        <>
          {going?.bar ? (
            <View style={{ paddingVertical: 6 }}>
              <SeatsBar a={going} wide />
            </View>
          ) : null}
          {hidden && guests ? <Text testID="capacity-guests" style={{ fontSize: FS.sm, color: t.muted }}>{guests}</Text> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4 }}>
            {!hidden && sure.length ? <Faces people={sure.slice(0, FACES_SHOWN)} label={joined} /> : null}
            {subtitle ? <Text testID={!hidden && guests ? 'capacity-guests' : undefined} style={{ flexShrink: 1, fontSize: FS.sm, color: t.muted }}>{subtitle}</Text> : null}
          </View>
          {missing > 0 ? (
            <Text testID="min-participants" style={{ fontSize: FS.sm, fontWeight: '700', color: t.maybeInk }}>
              {tr('calendar.minLeft', { left: missing, min: o.min_participants ?? 0 })}
            </Text>
          ) : null}
        </>
      }
    >
      {!foldable ? null : (
        <>
          <View testID="participants">
            {shown.map((p) => (
              <PersonRow
                key={p.id}
                avatar={<Avatar id={p.member_id} name={p.display_name} color={p.avatar_color} size={36} />}
                name={p.member_id === me ? tr('calendar.detail.you', { name: label(p) }) : label(p)}
                note={[responsible.has(p.member_id) ? tr('calendar.detail.isResponsible') : null, p.set_by_name ? tr('calendar.detail.setBy', { name: p.set_by_name }) : null, p.comment].filter(Boolean).join(', ') || null}
                // Markiert ist nur, wer nicht einfach dabei ist: Vielleicht und Warteliste fallen so auf
                trailing={p.status === 'going' ? undefined : <Tag tone={statusTone(p.status)} label={p.status === 'waitlist' ? tr('calendar.waitlistPos', { pos: p.waitlist_pos ?? '' }) : statusLabel(p.status, locale)} />}
              />
            ))}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            {people.length > PEOPLE_SHOWN ? (
              <Button testID="participants-all" kind="secondary" label={all ? tr('calendar.detail.showLess') : tr('calendar.detail.showAll', { count: people.length })} onPress={() => setAll(!all)} />
            ) : null}
            {o.i_am_responsible && !over ? <AnswerFor o={o} /> : null}
            <ExportParticipants occurrenceId={o.id} />
          </View>
          <GuestList occurrenceId={o.id} />
        </>
      )}
    </FoldRow>
  );
}

/** Die ersten Gesichter, halb übereinander; Screenreader hören die Namen. */
function Faces({ people, label }: { people: { id: string; member_id: string; display_name: string | null; avatar_color: string | null }[]; label: string }) {
  const t = useTheme();
  return (
    <View testID="occ-faces" accessible accessibilityRole="image" accessibilityLabel={label} style={{ flexDirection: 'row', paddingVertical: 2 }}>
      {people.map((p, i) => (
        <View key={p.id} style={{ marginLeft: i ? -7 : -2, borderRadius: 16, borderWidth: 2, borderColor: t.surface }}>
          <Avatar id={p.member_id} name={p.display_name} color={p.avatar_color} size={26} />
        </View>
      ))}
    </View>
  );
}
