/**
 * Gäste zur Zusage (F-RSVP-04): eigene Gäste im Termin hinzufügen und entfernen (AK1), Gäste in der Teilnehmerliste als
 * „Gast von Jana“ (AK2). Ob Platz ist, entscheidet der Server; ohne „Dabei“ entfallen die Gäste (AK3).
 */
import { setGuests, statusLabel } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { type ReactNode, useState } from 'react';
import { View } from 'react-native';

import { useModule } from '../club-config';
import { type OccurrenceRow, useGuests } from '../data';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { Plus, X } from './icons';
import { Avatar, Button, IconButton, Tag, Text, TextField } from './kit';
import { Sheet } from './sheet';
import { useTheme } from './theme';

/**
 * Zeile der Teilnehmerliste (Entwurf „Startblock“): Avatar, Name, Zusatz, Marke rechts; Trenner unten.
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

/** Eigene Gäste (F-RSVP-04): nur mit „Dabei“ bzw. Warteliste, wenn der Termin Gäste erlaubt. */
export function useMyGuests(o: OccurrenceRow) {
  const db = usePowerSync();
  const me = useMe();
  const { data } = useGuests(o.id);
  const allowed = useModule('guests') && !!o.allow_guests && !o.cancelled_at && (o.my_status === 'going' || o.my_status === 'waitlist');
  const mine = allowed ? data.filter((g) => g.host_member_id === me) : [];
  const list = mine.map((g) => ({ name: g.name, note: g.note }));
  const max = o.max_guests ?? 1;
  return {
    mine,
    max,
    /** Darf noch jemand mit? */
    more: allowed && mine.length < max,
    add: (name: string, note: string) => void setGuests(db, me, o.id, [...list, { name: name.trim(), note: note.trim() || null }]),
    remove: (index: number) => void setGuests(db, me, o.id, list.filter((_, j) => j !== index)),
  };
}

/** Eigene Gäste unter „Wer kommt“, je mit X zum Entfernen. */
export function MyGuests({ guests }: { guests: ReturnType<typeof useMyGuests> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View testID="my-guests" style={{ paddingLeft: 14, paddingRight: 6, paddingVertical: 4 }}>
      {guests.mine.map((g, i) => (
        <View key={g.id} testID={`my-guest-${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ flex: 1, fontSize: FS.md, color: t.text }}>
            {tr('guests.yours', { name: g.name })}
            {g.note ? <Text style={{ color: t.muted }}>{`, ${g.note}`}</Text> : null}
          </Text>
          <IconButton testID={`my-guest-remove-${i}`} icon={X} size={16} label={tr('guests.remove', { name: g.name })} onPress={() => guests.remove(i)} />
        </View>
      ))}
    </View>
  );
}

/** „+ Gast“ neben „Deine Antwort“; fehlt, wenn niemand (mehr) mitkommen darf. */
export function AddGuest({ o }: { o: OccurrenceRow }) {
  const { t: tr } = useI18n();
  const guests = useMyGuests(o);
  const [open, setOpen] = useState(false);
  if (!guests.more && !open) return null;
  return (
    <>
      <Button testID="guest-open" kind="secondary" icon={Plus} label={tr('guests.addShort')} a11yLabel={tr('guests.add')} onPress={() => setOpen(true)} style={{ paddingHorizontal: 12 }} />
      {open ? <GuestSheet max={guests.max} onAdd={guests.add} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

function GuestSheet({ max, onAdd, onClose }: { max: number; onAdd: (name: string, note: string) => void; onClose: () => void }) {
  const { t: tr } = useI18n();
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const add = () => {
    if (!name.trim()) return;
    onAdd(name, note);
    onClose();
  };
  return (
    <Sheet testID="guest-sheet" title={tr('guests.sheet')} dirty={!!(name.trim() || note.trim())} onClose={onClose} footer={<Button testID="guest-add" label={tr('guests.add')} disabled={!name.trim()} onPress={add} style={{ alignSelf: 'stretch', minHeight: 52 }} />}>
      <TextField testID="guest-name" label={tr('guests.name')} help={tr('guests.limit', { count: max })} value={name} onChangeText={setName} maxLength={80} autoFocus returnKeyType="done" onSubmitEditing={add} />
      <TextField testID="guest-note" label={tr('guests.note')} value={note} onChangeText={setNote} maxLength={140} placeholder={tr('guests.notePlaceholder')} />
    </Sheet>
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
