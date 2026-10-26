/**
 * Gäste zur Zusage (F-RSVP-04): eigene Gäste im Termin hinzufügen und entfernen (AK1), Gäste in der Teilnehmerliste als
 * „Gast von Jana“ (AK2). Ob Platz ist, entscheidet der Server; ohne „Dabei“ entfallen die Gäste (AK3).
 */
import { setGuests, statusLabel } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { type ReactNode, useState } from 'react';
import { Pressable, View } from 'react-native';

import { useCalm } from '../display';
import { type OccurrenceRow, useGuests } from '../data';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { X } from './icons';
import { Avatar, Button, IconButton, Tag, Text, TextField } from './kit';
import { focusRing, RADIUS, useTheme } from './theme';

/**
 * Zeile der Teilnehmerliste (Entwurf „Startblock“): quadratischer Avatar, Name, Zusatz, Marke rechts; Trenner unten.
 * Auch für die Teilnehmenden im Termin-Detail.
 */
export function PersonRow({ avatar, name, note, trailing, testID }: { avatar: ReactNode; name: string; note?: string | null; trailing?: ReactNode; testID?: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, minHeight: 52, borderBottomWidth: 1, borderBottomColor: t.divider }}>
      {avatar}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
          {name}
        </Text>
        {note ? (
          <Text numberOfLines={2} style={{ fontSize: FS.sm - 1, color: t.muted }}>
            {note}
          </Text>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

/**
 * Eigene Gäste: nur mit „Dabei“ bzw. Warteliste, wenn der Termin Gäste erlaubt. `aside` (Anmeldefrist) steht in einer
 * Zeile mit „Gast mitbringen“ und erscheint auch, wenn keine Gäste möglich sind.
 */
export function MyGuests({ o, aside }: { o: OccurrenceRow; aside?: ReactNode }) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { data } = useGuests(o.id);
  const mine = data.filter((g) => g.host_member_id === me);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const max = o.max_guests ?? 1;
  const asideRow = aside ? <View style={{ flex: 1, minWidth: 140 }}>{aside}</View> : null;
  if (!o.allow_guests || o.cancelled_at || (o.my_status !== 'going' && o.my_status !== 'waitlist')) return asideRow;
  const list = mine.map((g) => ({ name: g.name, note: g.note }));
  const add = () => {
    if (!name.trim()) return;
    void setGuests(db, me, o.id, [...list, { name: name.trim(), note: note.trim() || null }]);
    setName('');
    setNote('');
    setOpen(false);
  };
  return (
    <View testID="my-guests" style={{ gap: 8 }}>
      {mine.map((g, i) => (
        <View key={g.id} testID={`my-guest-${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ flex: 1, fontSize: FS.md, color: t.text }}>
            {`+ ${g.name}`}
            {g.note ? <Text style={{ color: t.muted }}>{` · ${g.note}`}</Text> : null}
          </Text>
          <IconButton testID={`my-guest-remove-${i}`} icon={X} size={16} label={tr('guests.remove', { name: g.name })} onPress={() => void setGuests(db, me, o.id, list.filter((_, j) => j !== i))} />
        </View>
      ))}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        {asideRow}
        {open ? null : mine.length < max ? (
          <Pressable
            testID="guest-open"
            accessibilityRole="button"
            onPress={() => setOpen(true)}
            style={({ pressed, ...st }) => [
              { minHeight: 44, paddingHorizontal: 12, borderRadius: RADIUS, borderWidth: 1, borderStyle: 'dashed', borderColor: t.border, alignItems: 'center', justifyContent: 'center' },
              // „Minimalistisch“: Textknopf ohne Kasten
              calm && { borderColor: 'transparent', paddingHorizontal: 4 },
              (st as { focused?: boolean }).focused && focusRing(t),
              pressed && { opacity: 0.8 },
            ]}
          >
            <Text style={{ fontSize: FS.md - 1, color: t.text, fontWeight: calm ? '700' : '400' }}>{tr('guests.addShort')}</Text>
          </Pressable>
        ) : (
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('guests.limit', { count: max })}</Text>
        )}
      </View>
      {open ? (
        <View style={{ gap: 8 }}>
          <TextField testID="guest-name" label={tr('guests.name')} value={name} onChangeText={setName} maxLength={80} autoFocus />
          <TextField testID="guest-note" label={tr('guests.note')} value={note} onChangeText={setNote} maxLength={140} placeholder={tr('guests.notePlaceholder')} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button testID="guest-add" label={tr('guests.add')} disabled={!name.trim()} onPress={add} />
            <Button kind="ghost" label={tr('common.cancel')} onPress={() => setOpen(false)} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** Gäste in der Teilnehmerliste (AK2); die anderer kommen nur, wenn die Liste sichtbar ist. */
export function GuestList({ occurrenceId }: { occurrenceId: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { data } = useGuests(occurrenceId);
  const shown = data.filter((g) => g.host_status === 'going' || g.host_status === 'waitlist');
  if (shown.length === 0) return null;
  return (
    <View testID="guests">
      {shown.map((g) => (
        <PersonRow
          key={g.id}
          testID={`guest-${g.id}`}
          avatar={<Avatar name={g.name} size={36} />}
          name={g.name}
          note={`${tr('guests.of', { host: g.host_name ?? tr('guests.formerMember') })}${g.host_status === 'waitlist' ? `, ${statusLabel('waitlist', locale)}` : ''}${g.note ? `, ${g.note}` : ''}`}
          trailing={<Tag tone="outline" label={tr('guests.tag')} />}
        />
      ))}
      <Text style={{ fontSize: FS.xs, color: t.muted, paddingTop: 6 }}>{tr('guests.count', { count: shown.length })}</Text>
    </View>
  );
}
