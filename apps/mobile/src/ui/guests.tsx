/**
 * Gäste zur Zusage (F-RSVP-04): eigene Gäste im Termin hinzufügen und entfernen (AK1), Gäste in der Teilnehmerliste als
 * „Gast von Jana“ (AK2). Ob Platz ist, entscheidet der Server; ohne „Dabei“ entfallen die Gäste (AK3).
 */
import { setGuests, statusLabel } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useState } from 'react';
import { View } from 'react-native';

import { type OccurrenceRow, useGuests } from '../data';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { X } from './icons';
import { Avatar, Button, Group, IconButton, ListRow, Text, TextField } from './kit';
import { useTheme } from './theme';

/** Eigene Gäste: nur mit „Dabei“ bzw. Warteliste, wenn der Termin Gäste erlaubt. */
export function MyGuests({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { data } = useGuests(o.id);
  const mine = data.filter((g) => g.host_member_id === me);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const max = o.max_guests ?? 1;
  if (!o.allow_guests || o.cancelled_at || (o.my_status !== 'going' && o.my_status !== 'waitlist')) return null;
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
      {open ? (
        <View style={{ gap: 8 }}>
          <TextField testID="guest-name" label={tr('guests.name')} value={name} onChangeText={setName} maxLength={80} autoFocus />
          <TextField testID="guest-note" label={tr('guests.note')} value={note} onChangeText={setNote} maxLength={140} placeholder={tr('guests.notePlaceholder')} />
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button testID="guest-add" label={tr('guests.add')} disabled={!name.trim()} onPress={add} />
            <Button kind="ghost" label={tr('common.cancel')} onPress={() => setOpen(false)} />
          </View>
        </View>
      ) : mine.length < max ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="guest-open" kind="secondary" label={tr('guests.addShort')} onPress={() => setOpen(true)} />
        </View>
      ) : (
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('guests.limit', { count: max })}</Text>
      )}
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
    <Group testID="guests">
      {shown.map((g) => (
        <ListRow
          key={g.id}
          testID={`guest-${g.id}`}
          leading={<Avatar name={g.name} size={32} />}
          title={g.name}
          subtitle={`${tr('guests.of', { host: g.host_name ?? tr('guests.formerMember') })}${g.host_status === 'waitlist' ? `, ${statusLabel('waitlist', locale)}` : ''}${g.note ? ` · ${g.note}` : ''}`}
          chevron={false}
        />
      ))}
      <View style={{ paddingHorizontal: 14, paddingBottom: 8 }}>
        <Text style={{ fontSize: FS.xs, color: t.muted }}>{tr('guests.count', { count: shown.length })}</Text>
      </View>
    </Group>
  );
}
