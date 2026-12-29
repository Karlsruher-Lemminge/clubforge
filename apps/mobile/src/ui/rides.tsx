/**
 * Mitfahrten im Termin-Detail (F-RIDE-01…04): Zeile, aufgeklappt mit den Fahrten
 * (Abfahrt groß, Fahrer:in, Treffpunkt, freie Plätze), Mitfahren/Aussteigen, Fahrt-Chat, für die Person, die fährt,
 * Bearbeiten, Absagen und Entfernen; Formular als Sheet. Alles geht offline über die Command-Queue; Plätze vergibt der
 * Server. Aktionen stehen direkt an jeder Fahrt (nicht erst nach „Alle ansehen“), damit niemand suchen muss.
 */
import {
  berlinToIso,
  cancelRide,
  dateLocale,
  fmtDay,
  fmtTime,
  isTime,
  joinRide,
  leaveRide,
  localDate,
  offerRide,
  removePassenger,
  rideChatId,
  rideFormTimes,
  rideHint,
  type RideSummary,
  updateRide,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useAllTerms } from '../club-config';
import { type OccurrenceRow, ridePassengers, type RideRow, usePlaces, useRides } from '../data';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { TimeField } from './date-field';
import { useChanged } from './back';
import { FAMILY, FS } from './fonts';
import { Car, type IconType, MessageCircle, Minus, Plus, X } from './icons';
import { Avatar, Body, Button, Chip, Group, IconButton, ListRow, SwitchRow, Tag, Text, TextField, useTextScale } from './kit';
import { FoldRow } from './occurrence/rows';
import { PlaceMap } from './route-map';
import { Sheet } from './sheet';
import { INPUT_RADIUS, onFill, useTheme } from './theme';

/** Hinweis in der Terminliste (F-RIDE-02 AK5/AK6): eigene Mitfahrt, eigene Fahrt oder freie Plätze. */
export function RideHint({ o }: { o: RideSummary & { id: string } }) {
  const t = useTheme();
  const { locale } = useI18n();
  const hint = rideHint(o, locale);
  if (!hint) return null;
  const { text, mine } = hint;
  return (
    <View testID={`occ-ride-${o.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ flexShrink: 0 }}>
        <Car size={14} color={mine ? onFill(t).bg : t.muted} strokeWidth={2} />
      </View>
      <Text style={{ flexShrink: 1, fontSize: FS.sm, color: mine ? t.text : t.muted, fontWeight: mine ? '700' : '400' }}>{text}</Text>
    </View>
  );
}

type RideForm = { mode: 'offer' } | { mode: 'edit'; ride: RideRow } | { mode: 'cancel'; ride: RideRow };

/** So viele Fahrten stehen ohne „Alle ansehen“ in der Fläche. */
const SHOWN = 3;
/** Mehr freie Plätze nimmt der Server nicht an. */
const MAX_SEATS = 8;

/** Noch keine Fahrt: nur ein schlichter Link zum Anbieten; vorbei oder abgesagt nichts. */
export function RideOffer({ o, onOffered }: { o: OccurrenceRow; onOffered: () => void }) {
  const { t: tr } = useI18n();
  const [sheet, setSheet] = useState(false);
  if (!ridesOpen(o)) return null;
  return (
    <View testID="rides" style={{ alignSelf: 'flex-start' }}>
      <Button testID="ride-offer" kind="ghost" icon={Car} label={tr('rides.offer')} onPress={() => (onOffered(), setSheet(true))} />
      {sheet ? <RideSheet o={o} sheet={{ mode: 'offer' }} onClose={() => setSheet(false)} /> : null}
    </View>
  );
}

const ridesOpen = (o: OccurrenceRow) => !o.cancelled_at && new Date(o.end_at).getTime() > Date.now();

/** „Mitfahrten“ am Termin: eine Zeile mit der eigenen Fahrt oder den freien Plätzen, aufgeklappt alle Fahrten mit ihren Knöpfen. */
export function RidesSection({ o, open: startOpen }: { o: OccurrenceRow; open: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const me = useMe();
  const db = usePowerSync();
  const { data: rides, isLoading } = useRides(o.id);
  const [sheet, setSheet] = useState<RideForm | null>(null);
  const [all, setAll] = useState(false);
  const active = rides.filter((r) => r.status === 'active');
  const drivingId = active.find((r) => r.driver_id === me)?.id;
  const ridingId = active.find((r) => r.i_ride)?.id;
  const open = ridesOpen(o);
  // Eigene Fahrt und eigene Mitfahrt zuerst, damit sie auch bei vielen Fahrten ohne „Alle ansehen“ zu sehen sind
  const sorted = [...rides].sort((a, b) => Number(b.id === drivingId || b.id === ridingId) - Number(a.id === drivingId || a.id === ridingId));
  const shown = all ? sorted : sorted.slice(0, SHOWN);
  const hint = rideHint(o, locale);

  const free = active.reduce((n, r) => n + Math.max(0, r.seats - r.taken), 0);
  const summary = hint?.mine
    ? hint.text
    : active.length
      ? `${tr('rides.rideCount', { count: active.length })}, ${free ? tr('rides.freeSeats', { count: free }) : tr('rides.allFull')}`
      : tr('rides.none');

  return (
    <FoldRow
      testID="rides"
      icon={Car}
      title={tr('rides.title')}
      subtitle={<Text testID={hint?.mine ? 'ride-status' : undefined} style={{ fontSize: FS.sm, fontWeight: hint?.mine ? '700' : '400', color: hint?.mine ? t.text : t.muted }}>{summary}</Text>}
      startOpen={startOpen}
    >
      {rides.length > SHOWN ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="rides-all" kind="ghost" label={all ? tr('rides.seeLess') : tr('rides.seeAll')} onPress={() => setAll(!all)} />
        </View>
      ) : null}
      {isLoading ? null : rides.length === 0 ? <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{tr('rides.empty')}</Text> : (
        <View testID="ride-list">
          {shown.map((r, i) => (
            <View key={r.id} style={i > 0 ? { borderTopWidth: 1, borderTopColor: t.divider, marginTop: 8, paddingTop: 8 } : undefined}>
              <RideItem
                r={r}
                me={me}
                open={open}
                busy={(!!drivingId && drivingId !== r.id) || (!!ridingId && ridingId !== r.id)}
                onJoin={() => void joinRide(db, me, r.id)}
                onLeave={() => void leaveRide(db, me, r.id)}
                onRemove={(m) => void removePassenger(db, r.id, m)}
                onEdit={() => setSheet({ mode: 'edit', ride: r })}
                onCancel={() => setSheet({ mode: 'cancel', ride: r })}
              />
            </View>
          ))}
        </View>
      )}
      {open && !isLoading && !drivingId && !ridingId ? (
        <Button testID="ride-offer" kind="secondary" icon={Plus} label={tr('rides.offer')} onPress={() => setSheet({ mode: 'offer' })} style={{ alignSelf: 'stretch' }} />
      ) : null}
      {sheet ? <RideSheet o={o} sheet={sheet} onClose={() => setSheet(null)} /> : null}
    </FoldRow>
  );
}

/** Belegung als Quadrate (Entwurf „Mitfahrt“): gefüllt besetzt, umrandet frei; nur Bild, der Text steht daneben. */
function Seats({ seats, taken }: { seats: number; taken: number }) {
  const t = useTheme();
  const c = t.text;
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ flexDirection: 'row', gap: 4 }}>
      {Array.from({ length: Math.min(seats, 8) }, (_, i) => (
        <View key={i} style={{ width: 14, height: 14, borderRadius: 3, ...(i < taken ? { backgroundColor: c } : { borderWidth: 2, borderColor: c }) }} />
      ))}
    </View>
  );
}

function RideItem(props: {
  r: RideRow;
  me: string;
  open: boolean;
  busy: boolean;
  onJoin: () => void;
  onLeave: () => void;
  onRemove: (memberId: string) => void;
  onEdit: () => void;
  onCancel: () => void;
}) {
  const { r, me, open, busy } = props;
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const E = useAllTerms().event;
  const mine = r.driver_id === me;
  const active = r.status === 'active';
  const full = r.taken >= r.seats;
  const people = ridePassengers(r);
  const [showPlace, setShowPlace] = useState(false);
  const hasPlace = r.place_lat !== null && r.place_lon !== null;
  const dl = dateLocale(locale);
  let state: string | null = null;
  if (r.status === 'cancelled') state = r.cancel_reason ? tr('rides.cancelledReason', { reason: r.cancel_reason }) : tr('rides.cancelled');
  else if (r.status === 'event_cancelled') state = tr('rides.eventCancelled', { event: E.one });
  const where = r.place_name && r.place_name !== r.meeting_point ? `${r.meeting_point} (${r.place_name})` : r.meeting_point;
  const extra = [r.note, r.return_at ? tr('rides.returnAt', { time: fmtTime(r.return_at, dl) }) : null].filter(Boolean).join(', ');
  // Große Schrift: Uhrzeit, Name und Belegung untereinander, der Rest ohne Einzug
  const stack = useTextScale() >= 1.5;
  const inset = stack ? 0 : 72;
  const names = people.map((p) => (p.id === me ? tr('rides.you') : (p.name ?? tr('rides.former'))));
  return (
    <View testID={`ride-${r.id}`} style={{ gap: 8, opacity: active ? 1 : 0.7 }}>
      <View style={stack ? { gap: 4 } : { flexDirection: 'row', alignItems: 'flex-start', gap: 12, minHeight: 48 }}>
        <Text
          style={{
            width: stack ? undefined : 60,
            fontFamily: FAMILY.display,
            fontSize: 24,
            lineHeight: 28,
            fontVariant: ['tabular-nums'],
            color: active ? t.text : t.muted,
            textDecorationLine: active ? 'none' : 'line-through',
          }}
        >
          {fmtTime(r.depart_at, dl)}
        </Text>
        <View style={[{ minWidth: 0, gap: 1 }, !stack && { flex: 1 }]}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{mine ? tr('rides.youDrive') : (r.driver_name ?? tr('rides.former'))}</Text>
          {state ? (
            <Text testID={`ride-state-${r.id}`} style={{ fontSize: FS.sm, color: t.muted }}>
              {state}
            </Text>
          ) : null}
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('rides.from', { point: where })}</Text>
          {extra ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{extra}</Text> : null}
        </View>
        {r.pending > 0 ? (
          <Tag testID={`ride-pending-${r.id}`} tone="muted" label={tr('rides.pending')} />
        ) : active ? (
          <Text testID={`ride-occupancy-${r.id}`} style={{ fontSize: FS.sm, fontWeight: full ? '400' : '700', color: full ? t.muted : t.text, paddingTop: 4 }}>
            {full ? tr('rides.full') : tr('rides.occupancy.free', { free: r.seats - r.taken, seats: r.seats })}
          </Text>
        ) : null}
      </View>
      {active ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: inset }}>
          <Seats seats={r.seats} taken={r.taken} />
          {people.length === 0 ? <Text style={{ flex: 1, fontSize: FS.sm, color: t.muted }}>{mine ? tr('rides.nobody') : ''}</Text> : null}
        </View>
      ) : null}
      {people.length ? (
        mine && active ? (
          <View testID={`ride-passengers-${r.id}`} style={{ gap: 2, paddingLeft: inset }}>
            {people.map((p) => (
              <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Avatar name={p.name} color={p.color} id={p.id} size={24} />
                <Text style={{ flex: 1, fontSize: FS.sm, color: t.text }}>{p.id === me ? tr('rides.you') : (p.name ?? tr('rides.former'))}</Text>
                <IconButton testID={`ride-remove-${p.id}`} icon={X} size={16} label={tr('rides.remove', { name: p.name ?? tr('rides.person') })} onPress={() => props.onRemove(p.id)} />
              </View>
            ))}
          </View>
        ) : (
          <Text testID={`ride-passengers-${r.id}`} style={{ fontSize: FS.sm, color: t.muted, paddingLeft: inset }}>
            {tr('rides.riders', { count: names.length, names: names.join(', ') })}
          </Text>
        )
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: inset }}>
        {active && open && !mine && !r.i_ride ? (
          <Button testID={`ride-join-${r.id}`} kind="secondary" label={full ? tr('rides.full') : tr('rides.join')} disabled={full || busy} onPress={props.onJoin} />
        ) : null}
        {r.i_ride ? <Button testID={`ride-leave-${r.id}`} kind="secondary" label={tr('rides.leave')} onPress={props.onLeave} /> : null}
        {mine || r.i_ride ? (
          <Button
            testID={`ride-chat-${r.id}`}
            kind="secondary"
            icon={MessageCircle}
            label={tr('rides.chat')}
            a11yLabel={tr('chat.rideChat')}
            onPress={() => router.push(`/chats/${rideChatId(r.id)}?ride=${r.id}`)}
          />
        ) : null}
        {mine && active ? <Button testID={`ride-edit-${r.id}`} kind="secondary" label={tr('common.edit')} onPress={props.onEdit} /> : null}
        {mine && r.status !== 'cancelled' ? <Button testID={`ride-cancel-${r.id}`} kind="ghost" color={t.danger} label={tr('rides.cancel')} onPress={props.onCancel} /> : null}
        {hasPlace && active ? (
          <Button testID={`ride-show-place-${r.id}`} kind="ghost" label={showPlace ? tr('rides.hidePlace') : tr('rides.showPlace')} onPress={() => setShowPlace(!showPlace)} />
        ) : null}
      </View>
      {hasPlace && showPlace ? <PlaceMap name={r.place_name || r.meeting_point} lat={r.place_lat as number} lon={r.place_lon as number} testID={`ride-place-map-${r.id}`} /> : null}
    </View>
  );
}

/** So viele Orte des Vereins stehen als Vorschlag unter dem Treffpunkt. */
const PLACES_SHOWN = 6;

/** Sheet: anbieten bzw. bearbeiten (F-RIDE-01 AK1, F-RIDE-03 AK1) oder absagen mit optionalem Grund (AK2). */
function RideSheet({ o, sheet, onClose }: { o: OccurrenceRow; sheet: RideForm; onClose: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { data: places } = usePlaces();
  const ride = sheet.mode === 'offer' ? null : sheet.ride;
  const times = rideFormTimes(o, ride);
  const [time, setTime] = useState(times.departTime);
  const [point, setPoint] = useState(ride?.meeting_point ?? '');
  const [placeId, setPlaceId] = useState<string | null>(ride?.place_id ?? null);
  const [seats, setSeats] = useState(ride?.seats ?? 3);
  const [note, setNote] = useState(ride?.note ?? '');
  const [noteOpen, setNoteOpen] = useState(!!ride?.note);
  const [back, setBack] = useState(!!ride?.return_at);
  const [backTime, setBackTime] = useState(times.returnTime);
  const [commit, setCommit] = useState(o.my_status !== 'going');
  const [reason, setReason] = useState('');
  const dirty = useChanged({ time, point, placeId, seats, note, back, backTime, commit, reason });
  const minSeats = Math.max(1, ride?.taken ?? 1);
  // Tag steht fest (rideFormTimes), gewählt wird nur die Uhrzeit; die Rückfahrt muss nach der Abfahrt liegen
  const backEarly = back && isTime(time) && isTime(backTime) && berlinToIso(times.returnDay, backTime) <= berlinToIso(times.departDay, time);
  const valid = isTime(time) && point.trim().length > 0 && (!back || isTime(backTime)) && !backEarly;
  const dl = dateLocale(locale);
  const stack = useTextScale() >= 1.5;
  // Vorschläge passend zum Getippten; ein gewählter Ort bleibt stehen
  const typed = point.trim().toLocaleLowerCase();
  const isPlace = places.some((p) => p.name.toLocaleLowerCase() === typed);
  const matching = places.filter((p) => p.id === placeId || !typed || isPlace || p.name.toLocaleLowerCase().includes(typed));
  const suggested = [...matching].sort((a, b) => Number(b.id === placeId) - Number(a.id === placeId)).slice(0, PLACES_SHOWN);
  const pickPlace = (p: { id: string; name: string }) => {
    const on = placeId !== p.id;
    setPlaceId(on ? p.id : null);
    if (on && (!typed || isPlace)) setPoint(p.name);
    else if (!on && typed === p.name.toLocaleLowerCase()) setPoint('');
  };

  const submit = () => {
    if (sheet.mode === 'cancel') {
      void cancelRide(db, sheet.ride.id, reason.trim() || null);
      onClose();
      return;
    }
    if (!valid) return;
    const fields = {
      depart_at: berlinToIso(times.departDay, time),
      meeting_point: point.trim(),
      place_id: placeId,
      seats,
      note: note.trim() || null,
      return_at: back ? berlinToIso(times.returnDay, backTime) : null,
    };
    if (sheet.mode === 'edit') void updateRide(db, { ride_id: sheet.ride.id, ...fields });
    else void offerRide(db, me, o.id, fields, commit && o.my_status !== 'going');
    onClose();
  };

  let title = tr('rides.cancelTitle');
  if (sheet.mode === 'offer') title = tr('rides.offer');
  else if (sheet.mode === 'edit') title = tr('rides.editTitle');
  let submitLabel = tr('rides.offerSeats', { count: seats });
  if (sheet.mode === 'cancel') submitLabel = tr('rides.cancelTitle');
  else if (sheet.mode === 'edit') submitLabel = tr('common.save');
  return (
    <Sheet
      testID="ride-sheet"
      dirty={dirty}
      onClose={onClose}
      title={title}
      footer={
        <Button
          testID="ride-submit"
          kind={sheet.mode === 'cancel' ? 'danger' : 'primary'}
          disabled={sheet.mode !== 'cancel' && !valid}
          label={submitLabel}
          onPress={submit}
          style={{ alignSelf: 'stretch', minHeight: 52 }}
        />
      }
    >
      <Text style={{ fontSize: FS.md, color: t.muted }}>{`${o.title}, ${fmtDay(o.start_at, dl)}, ${fmtTime(o.start_at, dl)}`}</Text>
      {sheet.mode === 'cancel' ? (
        <>
          <Body>{tr('rides.cancelBody')}</Body>
          <TextField testID="ride-cancel-reason" label={tr('rides.reason')} value={reason} onChangeText={setReason} maxLength={200} />
        </>
      ) : (
        <>
          <View style={{ flexDirection: stack ? 'column' : 'row', gap: 12 }}>
            <View style={stack ? undefined : styles.half}>
              <TimeField testID="ride-time" bare label={tr('rides.depart')} help={times.departDay === localDate(o.start_at) ? undefined : tr('rides.onDay', { date: fmtDay(berlinToIso(times.departDay, '12:00'), dl) })} value={time} onChange={setTime} />
            </View>
            <View style={stack ? undefined : styles.half}>
              <SeatsField value={seats} min={minSeats} onChange={setSeats} />
            </View>
          </View>
          {ride && ride.taken > 1 ? <Text style={{ fontSize: FS.sm, color: t.muted, marginTop: -8 }}>{tr('rides.already', { count: ride.taken })}</Text> : null}
          <TextField testID="ride-point" label={tr('rides.point')} value={point} onChangeText={setPoint} maxLength={200} placeholder={tr('rides.pointPlaceholder')} />
          {suggested.length ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: -4 }}>
              {suggested.map((p) => (
                <Chip key={p.id} testID={`ride-place-${p.id}`} label={p.name} selected={placeId === p.id} onPress={() => pickPlace(p)} />
              ))}
            </View>
          ) : null}
          <Group>
            <View>
              <SwitchRow testID="ride-return" label={tr('rides.return')} help={tr('rides.returnHelp')} value={back} onChange={setBack} />
              {back ? (
                <View style={{ paddingHorizontal: 14, paddingBottom: 14 }}>
                  <TimeField
                    testID="ride-return-time"
                    bare
                    label={tr('rides.returnAround')}
                    help={times.returnDay === times.departDay ? undefined : tr('rides.onDay', { date: fmtDay(berlinToIso(times.returnDay, '12:00'), dl) })}
                    value={backTime}
                    onChange={setBackTime}
                    error={backEarly ? tr('rides.returnEarly') : null}
                  />
                </View>
              ) : null}
            </View>
            {sheet.mode === 'offer' && o.my_status !== 'going' ? (
              <SwitchRow testID="ride-commit" label={tr('rides.commit')} help={tr('rides.commitHelp')} value={commit} onChange={setCommit} />
            ) : null}
            {noteOpen ? (
              <View style={{ padding: 14 }}>
                <TextField testID="ride-note" label={tr('rides.note')} value={note} onChangeText={setNote} maxLength={300} multiline autoFocus={!ride?.note} placeholder={tr('rides.notePlaceholder')} />
              </View>
            ) : (
              <ListRow testID="ride-note-open" title={tr('rides.addNote')} titleStyle={{ fontSize: FS.md }} trailing={<Plus size={18} color={t.muted} strokeWidth={2.2} />} chevron={false} onPress={() => setNoteOpen(true)} />
            )}
          </Group>
        </>
      )}
    </Sheet>
  );
}

/** Freie Plätze als Feld mit − und +, so hoch wie die Uhrzeit daneben. */
function SeatsField({ value, min, onChange }: { value: number; min: number; onChange: (n: number) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const step = (to: number, icon: IconType, label: string, testID: string) => (
    <IconButton testID={testID} icon={icon} size={18} label={label} disabled={to < min || to > MAX_SEATS} onPress={() => onChange(to)} />
  );
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('rides.seats')}</Text>
      <View style={[styles.seats, { borderColor: t.border, backgroundColor: t.surface }]}>
        {step(value - 1, Minus, tr('rides.seatLess'), 'ride-seats-minus')}
        <Text testID="ride-seats" accessibilityLiveRegion="polite" style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text, fontVariant: ['tabular-nums'] }}>
          {value}
        </Text>
        {step(value + 1, Plus, tr('rides.seatMore'), 'ride-seats-plus')}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  half: { flex: 1, minWidth: 0 },
  seats: { minHeight: 48, borderWidth: 1, borderRadius: INPUT_RADIUS, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});
