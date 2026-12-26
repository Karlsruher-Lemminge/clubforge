/**
 * Mitfahrten im Termin-Detail (F-RIDE-01…04, Entwürfe „Termin“ und „Mitfahrt“ aus „Startblock“): Fläche mit den Fahrten
 * (Abfahrt groß, Fahrer:in, Treffpunkt, freie Plätze), Mitfahren/Aussteigen, Fahrt-Chat, für die Person, die fährt,
 * Bearbeiten, Absagen und Entfernen; Formular als Sheet. Alles geht offline über die Command-Queue; Plätze vergibt der
 * Server. Aktionen stehen direkt an jeder Fahrt (nicht erst nach „Alle ansehen“), damit niemand suchen muss.
 */
import {
  berlinToIso,
  cancelRide,
  dateLocale,
  fmtDateValue,
  fmtDay,
  fmtTime,
  isTime,
  joinRide,
  leaveRide,
  offerRide,
  placeLabel,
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
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useCalm } from '../display';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAllTerms } from '../club-config';
import { type OccurrenceRow, ridePassengers, type RideRow, usePlaces, useRides } from '../data';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { TimeField } from './date-field';
import { FAMILY, FS } from './fonts';
import { Car, MessageCircle, Plus, X } from './icons';
import { Avatar, Body, Button, Chip, IconButton, KeyboardRoom, KEYBOARD_SCROLL, SwitchRow, Tag, Text, TextField } from './kit';
import { FoldRow } from './occurrence/rows';
import { PlaceMap } from './route-map';
import { FONT, onFill, RADIUS, useTheme } from './theme';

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

type Sheet = { mode: 'offer' } | { mode: 'edit'; ride: RideRow } | { mode: 'cancel'; ride: RideRow };

/** So viele Fahrten stehen ohne „Alle ansehen“ in der Fläche. */
const SHOWN = 3;

/** „Mitfahren“ am Termin: eine Zeile mit der eigenen Fahrt oder den freien Plätzen, aufgeklappt alle Fahrten mit ihren Knöpfen. */
export function RidesSection({ o, open: startOpen }: { o: OccurrenceRow; open: boolean }) {
  const t = useTheme();
  // „Minimalistisch“: ohne Erklärsatz bei leerer Liste, „Mitfahrt anbieten“ so breit wie der Text
  const calm = useCalm();
  const { t: tr, locale } = useI18n();
  const me = useMe();
  const db = usePowerSync();
  const { data: rides, isLoading } = useRides(o.id);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [all, setAll] = useState(false);
  const active = rides.filter((r) => r.status === 'active');
  const drivingId = active.find((r) => r.driver_id === me)?.id;
  const ridingId = active.find((r) => r.i_ride)?.id;
  const open = !o.cancelled_at && new Date(o.end_at).getTime() > Date.now();
  // Eigene Fahrt und eigene Mitfahrt zuerst, damit sie auch bei vielen Fahrten ohne „Alle ansehen“ zu sehen sind
  const sorted = [...rides].sort((a, b) => Number(b.id === drivingId || b.id === ridingId) - Number(a.id === drivingId || a.id === ridingId));
  const shown = all ? sorted : sorted.slice(0, SHOWN);
  const hint = rideHint(o, locale);

  const free = active.reduce((n, r) => n + Math.max(0, r.seats - r.taken), 0);
  const summary = hint?.mine ? hint.text : !active.length ? tr('rides.none') : free ? tr('rides.freeSeats', { count: free }) : tr('rides.hint.full');

  return (
    <FoldRow
      testID="rides"
      icon={Car}
      title={active.length ? tr('rides.titleCount', { count: active.length }) : tr('rides.title')}
      subtitle={<Text testID={hint?.mine ? 'ride-status' : undefined} style={{ fontSize: FS.sm, fontWeight: hint?.mine ? '700' : '400', color: hint?.mine ? t.text : t.muted }}>{summary}</Text>}
      startOpen={startOpen}
    >
      {rides.length > SHOWN ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="rides-all" kind="ghost" label={all ? tr('rides.seeLess') : tr('rides.seeAll')} onPress={() => setAll(!all)} />
        </View>
      ) : null}
      {isLoading ? null : rides.length === 0 ? (
        calm ? null : <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{tr('rides.empty')}</Text>
      ) : (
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
        <Button testID="ride-offer" kind="secondary" icon={Plus} label={tr('rides.offer')} onPress={() => setSheet({ mode: 'offer' })} style={{ alignSelf: calm ? 'flex-start' : 'stretch' }} />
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
  const names = people.map((p) => (p.id === me ? tr('rides.you') : (p.name ?? tr('rides.former'))));
  return (
    <View testID={`ride-${r.id}`} style={{ gap: 8, opacity: active ? 1 : 0.7 }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12, minHeight: 48 }}>
        <Text
          style={{
            width: 60,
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
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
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
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 72 }}>
          <Seats seats={r.seats} taken={r.taken} />
          {people.length === 0 ? <Text style={{ flex: 1, fontSize: FS.sm, color: t.muted }}>{mine ? tr('rides.nobody') : ''}</Text> : null}
        </View>
      ) : null}
      {people.length ? (
        mine && active ? (
          <View testID={`ride-passengers-${r.id}`} style={{ gap: 2, paddingLeft: 72 }}>
            {people.map((p) => (
              <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Avatar name={p.name} color={p.color} id={p.id} size={24} />
                <Text style={{ flex: 1, fontSize: FS.sm, color: t.text }}>{p.id === me ? tr('rides.you') : (p.name ?? tr('rides.former'))}</Text>
                <IconButton testID={`ride-remove-${p.id}`} icon={X} size={16} label={tr('rides.remove', { name: p.name ?? tr('rides.person') })} onPress={() => props.onRemove(p.id)} />
              </View>
            ))}
          </View>
        ) : (
          <Text testID={`ride-passengers-${r.id}`} style={{ fontSize: FS.sm, color: t.muted, paddingLeft: 72 }}>
            {tr('rides.riders', { count: names.length, names: names.join(', ') })}
          </Text>
        )
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: 72 }}>
        {active && open && !mine && !r.i_ride ? (
          <Button testID={`ride-join-${r.id}`} label={full ? tr('rides.full') : tr('rides.join')} disabled={full || busy} onPress={props.onJoin} />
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

/**
 * Sheet: anbieten bzw. bearbeiten (F-RIDE-01 AK1, F-RIDE-03 AK1) oder absagen mit optionalem Grund (AK2). Aufbau nach
 * dem Entwurf „Mitfahrt“: Schließen und Titel oben, der Termin als Fläche, Plätze mit −/+, Hauptknopf unten.
 */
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
  const surface = { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1, borderRadius: RADIUS };
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardRoom>
        <Pressable style={styles.backdrop} onPress={onClose} accessibilityLabel={tr('common.close')} accessibilityRole="button" />
        <View testID="ride-sheet" style={[styles.sheet, { backgroundColor: t.bg, paddingBottom: Math.max(insets.bottom, 12) }]}>
          <View style={styles.sheetHead}>
            <IconButton icon={X} label={tr('common.close')} onPress={onClose} />
            <Text accessibilityRole="header" numberOfLines={1} style={[FONT.title, { flex: 1, fontSize: 26, lineHeight: 30, color: t.text }]}>
              {title}
            </Text>
          </View>
          <View style={[surface, { marginHorizontal: 16, paddingVertical: 10, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }]}>
            <View style={{ width: 56, alignItems: 'center' }}>
              <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{fmtDay(o.start_at, dl)}</Text>
              <Text style={{ fontFamily: FAMILY.display, fontSize: 26, lineHeight: 28, color: t.text, fontVariant: ['tabular-nums'] }}>{fmtTime(o.start_at, dl)}</Text>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text numberOfLines={2} style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>
                {o.title}
              </Text>
              {placeLabel(o, tr('calendar.video.name')) || o.place_name ? (
                <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
                  {placeLabel(o, tr('calendar.video.name')) || o.place_name}
                </Text>
              ) : null}
            </View>
          </View>
          <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }} {...KEYBOARD_SCROLL}>
            {sheet.mode === 'cancel' ? (
              <>
                <Body>{tr('rides.cancelBody')}</Body>
                <TextField testID="ride-cancel-reason" label={tr('rides.reason')} value={reason} onChangeText={setReason} maxLength={200} />
              </>
            ) : (
              <>
                {sheet.mode === 'offer' ? (
                  <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: t.text }}>{tr('rides.offerHeading')}</Text>
                ) : null}
                <TimeField testID="ride-time" label={tr('rides.depart')} help={tr('rides.onDay', { date: fmtDateValue(times.departDay, dl) })} value={time} onChange={setTime} />
                <TextField testID="ride-point" label={tr('rides.point')} value={point} onChangeText={setPoint} maxLength={200} placeholder={tr('rides.pointPlaceholder')} />
                {places.length ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: -8 }}>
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
                <View style={[surface, { paddingVertical: 12, paddingHorizontal: 14, gap: 4 }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <Text style={{ flex: 1, fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{tr('rides.seats')}</Text>
                    <Button
                      testID="ride-seats-minus"
                      kind="secondary"
                      label="−"
                      a11yLabel={tr('rides.seatLess')}
                      disabled={seats <= minSeats}
                      onPress={() => setSeats(Math.max(minSeats, seats - 1))}
                      style={styles.stepper}
                    />
                    <Text testID="ride-seats" style={{ fontFamily: FAMILY.display, fontSize: 28, lineHeight: 32, color: t.text, minWidth: 40, textAlign: 'center' }}>
                      {seats}
                    </Text>
                    <Button
                      testID="ride-seats-plus"
                      kind="secondary"
                      label="+"
                      a11yLabel={tr('rides.seatMore')}
                      disabled={seats >= 8}
                      onPress={() => setSeats(Math.min(8, seats + 1))}
                      style={styles.stepper}
                    />
                  </View>
                  {ride && ride.taken > 1 ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('rides.already', { count: ride.taken })}</Text> : null}
                </View>
                <TextField testID="ride-note" label={tr('rides.note')} value={note} onChangeText={setNote} maxLength={300} multiline placeholder={tr('rides.notePlaceholder')} />
                <View style={surface}>
                  <SwitchRow testID="ride-return" label={tr('rides.return')} help={tr('rides.returnHelp')} value={back} onChange={setBack} />
                </View>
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
                  <View style={surface}>
                    <SwitchRow testID="ride-commit" label={tr('rides.commit')} help={tr('rides.commitHelp')} value={commit} onChange={setCommit} />
                  </View>
                ) : null}
                {sheet.mode === 'offer' ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('rides.offerHint')}</Text> : null}
              </>
            )}
          </ScrollView>
          <View style={[styles.footer, { borderTopColor: t.divider }]}>
            <Button
              testID="ride-submit"
              kind={sheet.mode === 'cancel' ? 'danger' : 'primary'}
              disabled={sheet.mode !== 'cancel' && !valid}
              label={submitLabel}
              onPress={submit}
              style={{ alignSelf: 'stretch', minHeight: 52 }}
            />
          </View>
        </View>
      </KeyboardRoom>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)' },
  sheet: { borderTopLeftRadius: RADIUS, borderTopRightRadius: RADIUS, width: '100%', maxWidth: 560, alignSelf: 'center', maxHeight: '94%' },
  sheetHead: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 8, paddingRight: 12, paddingBottom: 6, paddingLeft: 4 },
  footer: { paddingTop: 12, paddingHorizontal: 16, borderTopWidth: 1 },
  stepper: { width: 44, paddingHorizontal: 0 },
});
