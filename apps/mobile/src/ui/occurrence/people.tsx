/** „Wer kommt“: Belegung und die ersten Namen als Zeile, aufgeklappt die Liste mit Status, Gästen und Export. */
import { seats, statusLabel } from '@clubforge/core';
import { useMemo, useState } from 'react';
import { View } from 'react-native';

import { type OccurrenceRow, useParticipants } from '../../data';
import { useCalm } from '../../display';
import { useI18n } from '../../i18n';
import { useMe } from '../../session';
import { ExportParticipants } from '../export';
import { SeatsBar } from '../seats';
import { FAMILY, FS } from '../fonts';
import { GuestList, PersonRow } from '../guests';
import { Users } from '../icons';
import { Avatar, Button, Tag, Text } from '../kit';
import { useTheme } from '../theme';
import { FoldRow } from './rows';

/** So viele Teilnehmende stehen ohne „Alle anzeigen“ in der Liste. */
const PEOPLE_SHOWN = 8;
/** So viele Namen stehen in der zugeklappten Zeile. */
const NAMES_SHOWN = 3;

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
  // „Minimalistisch“: nur Abweichungen von „Dabei“ markieren, die Liste besteht meist aus Zusagen
  const calm = useCalm();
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
  const subtitle = hidden ? tr('calendar.listHidden') : people.length === 0 && !taken ? tr('calendar.noRsvps') : joined;
  const shown = all ? people : people.slice(0, PEOPLE_SHOWN);
  // Verantwortliche exportieren auch eine leere Liste
  const foldable = !hidden && (people.length > 0 || !!o.i_am_responsible || !!o.may_edit);
  const missing = o.min_participants ? o.min_participants - (o.going ?? 0) : 0;
  const going = seats(o, locale);
  return (
    <FoldRow
      testID="occ-people"
      icon={Users}
      startOpen={open}
      title={
        <Text testID="capacity" style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text, fontVariant: ['tabular-nums'] }}>
          {taken ? (
            <>
              <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, fontWeight: '400' }}>{taken}</Text>
              {o.capacity ? tr('calendar.ofCapacity', { capacity: o.capacity }) : ''}
              {tr('calendar.goingWord')}
            </>
          ) : o.capacity ? (
            tr('calendar.seats.free', { count: o.capacity })
          ) : (
            tr('calendar.seats.none')
          )}
          {o.guests ? tr('calendar.guestsOf', { count: o.guests }) : ''}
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
          {subtitle ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{subtitle}</Text> : null}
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
                note={[responsible.has(p.member_id) ? tr('calendar.detail.isResponsible') : null, p.comment].filter(Boolean).join(', ') || null}
                trailing={calm && p.status === 'going' ? undefined : <Tag tone={statusTone(p.status)} label={p.status === 'waitlist' ? tr('calendar.waitlistPos', { pos: p.waitlist_pos ?? '' }) : statusLabel(p.status, locale)} />}
              />
            ))}
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            {people.length > PEOPLE_SHOWN ? (
              <Button testID="participants-all" kind="secondary" label={all ? tr('calendar.detail.showLess') : tr('calendar.detail.showAll', { count: people.length })} onPress={() => setAll(!all)} />
            ) : null}
            <ExportParticipants occurrenceId={o.id} />
          </View>
          <GuestList occurrenceId={o.id} />
        </>
      )}
    </FoldRow>
  );
}
