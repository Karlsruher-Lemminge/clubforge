/**
 * Anwesenheit am Termin (F-RSVP-06, Modul `attendance`): Verantwortliche und Vereins-Admins haken ab, wer da war, auch
 * ohne Netz. Gedacht für den Beckenrand: große Tasten am rechten Rand, eine Person je Zeile, nichts springt beim
 * Tippen. Wer zugesagt hat, steht schon in der Liste, gilt aber erst mit einem Eintrag als da. Vor dem Zeitfenster fehlt
 * der Abschnitt, danach steht er nur noch zum Lesen da.
 */
import { attendanceClosesAt, attendanceCounts, attendancePhase, dateLocale, fmtDay, setAttendance, statusLabel } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { type AttendanceRow, type OccurrenceRow, useAttendance, useAttendanceCandidates, useIsClubAdmin, useMyAttendance, useNowIso } from '../data';
import { useCalm } from '../display';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { PersonRow } from './guests';
import { Check, type IconType, X } from './icons';
import { Avatar, Chip, Tag, Text, TextField } from './kit';
import { choiceLook, focusRing, RADIUS, useSectionSurface, useTheme } from './theme';

export function AttendanceSection({ o }: { o: OccurrenceRow }) {
  const admin = useIsClubAdmin();
  const phase = attendancePhase(o.start_at, o.end_at, useNowIso());
  if (phase === 'early' || o.cancelled_at || !(admin || o.i_am_responsible)) return null;
  return <AttendanceList o={o} open={phase === 'open'} />;
}

function AttendanceList({ o, open }: { o: OccurrenceRow; open: boolean }) {
  const t = useTheme();
  const calm = useCalm();
  const surface = useSectionSurface();
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { data: rows } = useAttendance(o.id);
  const counts = attendanceCounts(rows);
  const mark = (memberId: string, present: boolean | null) => void setAttendance(db, me, o.id, memberId, present);
  return (
    <View testID="attendance" style={[surface, { gap: 8 }]}>
      <Text accessibilityRole="header" style={{ fontSize: calm ? FS.md : FS.lg - 1, fontWeight: calm ? '900' : '700', color: t.text }}>
        {tr('attendance.title')}
      </Text>
      <Text testID="attendance-summary" accessibilityLiveRegion="polite" style={{ fontSize: FS.md, fontWeight: '700', color: t.text, fontVariant: ['tabular-nums'] }}>
        {tr('attendance.summary', counts)}
      </Text>
      {o.guests ? (
        <Text testID="attendance-guests" style={{ fontSize: FS.md - 1, color: t.muted }}>
          {tr('attendance.guests', { count: o.guests })}
        </Text>
      ) : null}
      <Text style={{ fontSize: FS.sm, color: t.muted }}>
        {tr('attendance.intro')} {open ? tr('attendance.until', { day: fmtDay(attendanceClosesAt(o.end_at), dateLocale(locale)) }) : tr('attendance.closed')}
      </Text>
      {rows.length ? (
        <View>
          {rows.map((r) => (
            <AttendanceLine key={r.member_id} r={r} open={open} onMark={mark} />
          ))}
        </View>
      ) : (
        <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{tr('attendance.empty')}</Text>
      )}
      {open ? <AddPerson occurrenceId={o.id} onAdd={(id) => mark(id, true)} /> : null}
    </View>
  );
}

function AttendanceLine({ r, open, onMark }: { r: AttendanceRow; open: boolean; onMark: (memberId: string, present: boolean | null) => void }) {
  const { t: tr, locale } = useI18n();
  const name = r.display_name ?? tr('calendar.formerMember');
  const note = r.status === null ? tr('attendance.added') : r.status === 'going' ? null : statusLabel(r.status, locale);
  const present = r.present === 1;
  const absent = r.present === 0;
  // Noch einmal tippen nimmt den Eintrag zurück (Fehlgriff)
  const trailing = open ? (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      <MarkButton testID={`attendance-absent-${r.member_id}`} icon={X} label={tr('attendance.markAbsent', { name })} selected={absent} onPress={() => onMark(r.member_id, absent ? null : false)} />
      <MarkButton testID={`attendance-present-${r.member_id}`} icon={Check} label={tr('attendance.markPresent', { name })} selected={present} onPress={() => onMark(r.member_id, present ? null : true)} />
    </View>
  ) : r.present === null ? null : (
    <Tag tone={present ? 'chip' : 'outline'} label={tr(present ? 'attendance.present' : 'attendance.absent')} />
  );
  return <PersonRow testID={`attendance-row-${r.member_id}`} avatar={<Avatar id={r.member_id} name={r.display_name} color={r.avatar_color} size={36} />} name={name} note={note} trailing={trailing} />;
}

/** 56 × 52: mit dem Daumen zu treffen, auch mit nassen Händen. „Da“ sitzt außen am Rand. */
function MarkButton({ icon: Icon, label, selected, onPress, testID }: { icon: IconType; label: string; selected: boolean; onPress: () => void; testID: string }) {
  const t = useTheme();
  const look = choiceLook(t, selected, useCalm());
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed, ...st }) => [
        { width: 56, height: 52, borderRadius: RADIUS, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
        look.box,
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.8 },
      ]}
    >
      <Icon size={24} color={look.ink} strokeWidth={selected ? 3 : 2} />
    </Pressable>
  );
}

function AddPerson({ occurrenceId, onAdd }: { occurrenceId: string; onAdd: (memberId: string) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [q, setQ] = useState('');
  const { data: hits, isLoading } = useAttendanceCandidates(occurrenceId, q.trim());
  return (
    <View style={{ gap: 8, marginTop: 4 }}>
      <TextField testID="attendance-search" label={tr('attendance.add')} placeholder={tr('attendance.addPlaceholder')} value={q} onChangeText={setQ} autoCorrect={false} />
      {hits.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {hits.map((m) => (
            <Chip key={m.id} testID={`attendance-add-${m.id}`} label={tr('attendance.addName', { name: m.display_name })} onPress={() => (onAdd(m.id), setQ(''))} />
          ))}
        </View>
      ) : q.trim() && !isLoading ? (
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('attendance.noHit')}</Text>
      ) : null}
    </View>
  );
}

/** Der eigene Eintrag unter „Deine Antwort“: Was über mich eingetragen ist, sehe ich auch. */
export function MyAttendance({ occurrenceId }: { occurrenceId: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { data } = useMyAttendance(occurrenceId);
  if (!data.length) return null;
  return (
    <Text testID="my-attendance" style={{ fontSize: FS.md - 1, color: t.text }}>
      {tr(data[0].present ? 'attendance.minePresent' : 'attendance.mineAbsent')}
    </Text>
  );
}
