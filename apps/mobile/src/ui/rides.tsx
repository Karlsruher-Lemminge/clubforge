/**
 * Mitfahrten im Termin-Detail (F-RIDE-01…04, Mockup „Mitfahrt“): Liste der Fahrten mit Belegung und Mitfahrenden,
 * Mitfahren/Aussteigen, für die Person, die fährt, Bearbeiten, Absagen und Entfernen; Formular als Bottom Sheet.
 * Alles geht offline über die Command-Queue; Plätze vergibt der Server.
 */
import {
  berlinToIso,
  cancelRide,
  dateLocale,
  fmtDateValue,
  fmtTime,
  isTime,
  joinRide,
  leaveRide,
  offerRide,
  parseMyRide,
  removePassenger,
  rideChatId,
  rideFormTimes,
  type RideSummary,
  updateRide,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAllTerms } from '../club-config';
import { type OccurrenceRow, ridePassengers, type RideRow, usePlaces, useRides } from '../data';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { TimeField } from './date-field';
import { FAMILY, FS } from './fonts';
import { Car, MessageCircle, X } from './icons';
import { Avatar, Body, Button, Chip, Group, IconButton, StatusPill, SwitchRow, Text, TextField } from './kit';
import { PlaceMap } from './route-map';
import { useTheme } from './theme';

/** Hinweis in der Terminliste (F-RIDE-02 AK5/AK6): eigene Mitfahrt, eigene Fahrt oder freie Plätze. */
export function RideHint({ o }: { o: RideSummary & { id: string } }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const mineRide = parseMyRide(o.my_ride);
  let text: string | null = null;
  let mine = false;
  if (mineRide) {
    text = tr('rides.hint.with', {
      driver: mineRide.driver ?? tr('rides.hint.someone'),
      time: fmtTime(mineRide.depart_at, dateLocale(locale)),
      point: mineRide.point,
    });
    mine = true;
  } else if (o.my_ride_passengers !== null && o.my_ride_passengers !== undefined) {
    const n = o.my_ride_passengers;
    text = n === 0 ? tr('rides.hint.noneYet') : tr('rides.hint.passengers', { count: n });
    mine = true;
  } else if (o.rides) {
    text = o.ride_free ? tr('rides.hint.free', { count: o.ride_free }) : tr('rides.hint.full');
  }
  if (!text) return null;
  return (
    <View testID={`occ-ride-${o.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Car size={14} color={mine ? t.primary : t.muted} strokeWidth={2} />
      <Text style={{ fontSize: FS.sm, color: mine ? t.text : t.muted, fontWeight: mine ? '700' : '400' }}>{text}</Text>
    </View>
  );
}

type Sheet = { mode: 'offer' } | { mode: 'edit'; ride: RideRow } | { mode: 'cancel'; ride: RideRow };

export function RidesSection({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const me = useMe();
  const db = usePowerSync();
  const { data: rides, isLoading } = useRides(o.id);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const active = rides.filter((r) => r.status === 'active');
  const drivingId = active.find((r) => r.driver_id === me)?.id;
  const ridingId = active.find((r) => r.i_ride)?.id;
  const open = !o.cancelled_at && new Date(o.end_at).getTime() > Date.now();

  return (
    <View testID="rides" style={{ gap: 8 }}>
      <View style={styles.head}>
        <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: t.text, flex: 1 }}>
          {active.length ? tr('rides.titleCount', { count: active.length }) : tr('rides.title')}
        </Text>
        {open && !isLoading && !drivingId && !ridingId ? <Button testID="ride-offer" kind="secondary" label={tr('rides.offer')} onPress={() => setSheet({ mode: 'offer' })} /> : null}
      </View>
      {isLoading ? null : rides.length === 0 ? (
        <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('rides.empty')}</Text>
      ) : (
        <Group testID="ride-list">
          {rides.map((r) => (
            <RideCard
              key={r.id}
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
          ))}
        </Group>
      )}
      {sheet ? <RideSheet o={o} sheet={sheet} onClose={() => setSheet(null)} /> : null}
    </View>
  );
}

function RideCard(props: {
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
  const occupancy = full ? tr('rides.occupancy.full') : tr('rides.occupancy.free', { free: r.seats - r.taken, seats: r.seats });
  return (
    <View testID={`ride-${r.id}`} style={{ padding: 14, gap: 10, opacity: active ? 1 : 0.7 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Avatar name={r.driver_name} color={r.driver_color} id={r.driver_id} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text, textDecorationLine: active ? 'none' : 'line-through' }}>
            {mine ? tr('rides.youDrive') : (r.driver_name ?? tr('rides.former'))}
          </Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>
            {tr('rides.departLine', { time: fmtTime(r.depart_at, dl), where })}
          </Text>
        </View>
        {r.pending > 0 ? (
          <StatusPill testID={`ride-pending-${r.id}`} label={tr('rides.pending')} color={t.declined} />
        ) : state ? (
          <StatusPill testID={`ride-state-${r.id}`} label={state} color={t.danger} />
        ) : (
          <StatusPill testID={`ride-occupancy-${r.id}`} label={occupancy} color={full ? t.declined : t.going} />
        )}
      </View>
      {r.note ? <Body>{r.note}</Body> : null}
      {r.return_at ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('rides.returnAt', { time: fmtTime(r.return_at, dl) })}</Text> : null}
      {people.length ? (
        <View testID={`ride-passengers-${r.id}`} style={{ gap: 6 }}>
          {people.map((p) => (
            <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Avatar name={p.name} color={p.color} id={p.id} size={24} />
              <Text style={{ flex: 1, fontSize: FS.sm, color: t.text }}>{p.id === me ? tr('rides.you') : (p.name ?? tr('rides.former'))}</Text>
              {mine && active ? <IconButton testID={`ride-remove-${p.id}`} icon={X} size={16} label={tr('rides.remove', { name: p.name ?? tr('rides.person') })} onPress={() => props.onRemove(p.id)} /> : null}
            </View>
          ))}
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {active && open && !mine && !r.i_ride ? (
          <Button testID={`ride-join-${r.id}`} label={full ? tr('rides.full') : tr('rides.join')} disabled={full || busy} onPress={props.onJoin} />
        ) : null}
        {r.i_ride ? <Button testID={`ride-leave-${r.id}`} kind="secondary" label={tr('rides.leave')} onPress={props.onLeave} /> : null}
        {mine && active ? <Button testID={`ride-edit-${r.id}`} kind="secondary" label={tr('common.edit')} onPress={props.onEdit} /> : null}
        {mine && r.status !== 'cancelled' ? <Button testID={`ride-cancel-${r.id}`} kind="ghost" color={t.danger} label={tr('rides.cancel')} onPress={props.onCancel} /> : null}
        {hasPlace && active ? (
          <Button testID={`ride-show-place-${r.id}`} kind="ghost" label={showPlace ? tr('rides.hidePlace') : tr('rides.showPlace')} onPress={() => setShowPlace(!showPlace)} />
        ) : null}
        {mine || r.i_ride ? (
          <IconButton testID={`ride-chat-${r.id}`} icon={MessageCircle} label={tr('chat.rideChat')} onPress={() => router.push(`/chats/${rideChatId(r.id)}?ride=${r.id}`)} />
        ) : null}
      </View>
      {hasPlace && showPlace ? <PlaceMap name={r.place_name || r.meeting_point} lat={r.place_lat as number} lon={r.place_lon as number} testID={`ride-place-map-${r.id}`} /> : null}
    </View>
  );
}

/** Bottom Sheet: anbieten bzw. bearbeiten (F-RIDE-01 AK1, F-RIDE-03 AK1) oder absagen mit optionalem Grund (AK2). */
function RideSheet({ o, sheet, onClose }: { o: OccurrenceRow; sheet: Sheet; onClose: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const insets = useSafeAreaInsets();
  const { data: places } = usePlaces();
  const ride = sheet.mode === 'offer' ? null : sheet.ride;
  const times = rideFormTimes(o, ride);
  const [time, setTime] = useState(times.departTime);
  const [point, setPoint] = useState(ride?.meeting_point ?? '');
  const [placeId, setPlaceId] = useState<string | null>(ride?.place_id ?? null);
  const [seats, setSeats] = useState(ride?.seats ?? 3);
  const [note, setNote] = useState(ride?.note ?? '');
  const [back, setBack] = useState(!!ride?.return_at);
  const [backTime, setBackTime] = useState(times.returnTime);
  const [commit, setCommit] = useState(o.my_status !== 'going');
  const [reason, setReason] = useState('');
  const minSeats = Math.max(1, ride?.taken ?? 1);
  // Tag steht fest (rideFormTimes), gewählt wird nur die Uhrzeit; die Rückfahrt muss nach der Abfahrt liegen
  const backEarly = back && isTime(time) && isTime(backTime) && berlinToIso(times.returnDay, backTime) <= berlinToIso(times.departDay, time);
  const valid = isTime(time) && point.trim().length > 0 && (!back || isTime(backTime)) && !backEarly;
  const dl = dateLocale(locale);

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
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={tr('common.close')} accessibilityRole="button" />
      <View testID="ride-sheet" style={[styles.sheet, { backgroundColor: t.surface, paddingBottom: Math.max(insets.bottom, 16) }]}>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled">
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Car size={22} color={t.primary} strokeWidth={1.8} />
            <View style={{ flex: 1 }}>
              <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}>
                {title}
              </Text>
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{o.title}</Text>
            </View>
          </View>
          {sheet.mode === 'cancel' ? (
            <>
              <Text style={{ fontSize: FS.md, color: t.text }}>{tr('rides.cancelBody')}</Text>
              <TextField testID="ride-cancel-reason" label={tr('rides.reason')} value={reason} onChangeText={setReason} maxLength={200} />
            </>
          ) : (
            <>
              <TimeField testID="ride-time" label={tr('rides.depart')} help={tr('rides.onDay', { date: fmtDateValue(times.departDay, dl) })} value={time} onChange={setTime} />
              <TextField testID="ride-point" label={tr('rides.point')} value={point} onChangeText={setPoint} maxLength={200} placeholder={tr('rides.pointPlaceholder')} />
              {places.length ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {places.map((p) => (
                    <Chip
                      key={p.id}
                      testID={`ride-place-${p.id}`}
                      label={p.name}
                      selected={placeId === p.id}
                      onPress={() => {
                        const on = placeId !== p.id;
                        setPlaceId(on ? p.id : null);
                        if (on && !point.trim()) setPoint(p.name);
                      }}
                    />
                  ))}
                </View>
              ) : null}
              <View style={{ gap: 4 }}>
                <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('rides.seats')}</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
                  <Button testID="ride-seats-minus" kind="secondary" label="−" disabled={seats <= minSeats} onPress={() => setSeats(Math.max(minSeats, seats - 1))} />
                  <Text testID="ride-seats" style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text, minWidth: 24, textAlign: 'center' }}>
                    {seats}
                  </Text>
                  <Button testID="ride-seats-plus" kind="secondary" label="+" disabled={seats >= 8} onPress={() => setSeats(Math.min(8, seats + 1))} />
                </View>
                {ride && ride.taken > 1 ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('rides.already', { count: ride.taken })}</Text> : null}
              </View>
              <TextField testID="ride-note" label={tr('rides.note')} value={note} onChangeText={setNote} maxLength={300} multiline placeholder={tr('rides.notePlaceholder')} />
              <SwitchRow testID="ride-return" label={tr('rides.return')} help={tr('rides.returnHelp')} value={back} onChange={setBack} />
              {back ? (
                <TimeField
                  testID="ride-return-time"
                  label={tr('rides.returnAround')}
                  help={tr('rides.onDay', { date: fmtDateValue(times.returnDay, dl) })}
                  value={backTime}
                  onChange={setBackTime}
                  error={backEarly ? tr('rides.returnEarly') : null}
                />
              ) : null}
              {sheet.mode === 'offer' && o.my_status !== 'going' ? (
                <SwitchRow testID="ride-commit" label={tr('rides.commit')} help={tr('rides.commitHelp')} value={commit} onChange={setCommit} />
              ) : null}
            </>
          )}
          <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
            <Button kind="ghost" label={tr('common.back')} onPress={onClose} />
            <Button
              testID="ride-submit"
              kind={sheet.mode === 'cancel' ? 'danger' : 'primary'}
              disabled={sheet.mode !== 'cancel' && !valid}
              label={submitLabel}
              onPress={submit}
            />
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 },
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, width: '100%', maxWidth: 560, alignSelf: 'center', maxHeight: '90%' },
});
