/** Eigenes Profil (F-MEM-02…05): Anzeigename, Felder mit Freigabe pro Feld, Daten aus der Mitgliederverwaltung. */
import {
  ABOUT_MAX,
  type Birthday,
  clearProfileField,
  DISCIPLINES,
  FIELD_LABEL,
  type FieldInput,
  formatBirthday,
  PROFILE_FIELDS,
  PROFILE_VISIBILITIES,
  type ProfileField,
  type ProfileVisibility,
  setDisplayName,
  setProfileField,
  setProfileVisibility,
  validateField,
  VISIBILITY_LABEL,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';

import { type MyFieldRow, useMyConsentLog, useMyProfileFields, useProfile } from '../../src/data';
import { useMe } from '../../src/session';
import { Avatar, Body, Button, Card, Loading, Muted, Row, Screen, Title } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const PLACEHOLDER: Partial<Record<ProfileField, string>> = {
  phone: '+49 170 1234567',
  contact_email: 'name@example.org',
  city: 'Ort oder Stadtteil',
  strava: 'strava.com/athletes/…',
  instagram: '@name',
};

const emptyBirthday = { day: '', month: '', year: '', onlyDayMonth: true };

function savedInput(field: ProfileField, row: MyFieldRow | undefined): FieldInput {
  if (!row) return field === 'disciplines' ? [] : '';
  const v = JSON.parse(row.value);
  if (field === 'instagram') return `@${v}`;
  return v;
}

/** Ein Feld mit Eingabe, Speichern/Entfernen und dem Schalter für die Freigabe. */
function FieldCard({ field, row, me }: { field: ProfileField; row: MyFieldRow | undefined; me: string }) {
  const t = useTheme();
  const db = usePowerSync();
  const saved = row ? JSON.stringify(savedInput(field, row)) : '';
  const [text, setText] = useState(() => (typeof savedInput(field, row) === 'string' ? (savedInput(field, row) as string) : ''));
  const [picked, setPicked] = useState<string[]>(() => (field === 'disciplines' ? (savedInput(field, row) as string[]) : []));
  const [bday, setBday] = useState(() => {
    const b = field === 'birthday' && row ? (JSON.parse(row.value) as Birthday) : null;
    return b ? { day: String(b.day), month: String(b.month), year: b.year ? String(b.year) : '', onlyDayMonth: b.day_month_only } : emptyBirthday;
  });
  const [pendingVis, setPendingVis] = useState<ProfileVisibility>('nobody');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [dirty, setDirty] = useState(false);
  const visibility = row?.visibility ?? pendingVis;
  const input = { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: t.text, borderColor: t.border, backgroundColor: t.surface };

  // Neuer Stand vom Server (z. B. von einem anderen Gerät): Eingabe nachziehen, solange nichts getippt wurde
  useEffect(() => {
    if (dirty) return;
    const v = savedInput(field, row);
    if (typeof v === 'string') setText(v);
    else if (Array.isArray(v)) setPicked(v);
    else if (field === 'birthday') {
      const b = v as unknown as Birthday;
      setBday({ day: String(b.day), month: String(b.month), year: b.year ? String(b.year) : '', onlyDayMonth: b.day_month_only });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    setDirty(true);
    set(v);
  };

  const current = (): FieldInput => {
    if (field === 'disciplines') return picked;
    if (field === 'birthday') {
      const b: Birthday = { day: Number(bday.day), month: Number(bday.month), day_month_only: bday.onlyDayMonth || !bday.year };
      if (bday.year) b.year = Number(bday.year);
      return b;
    }
    return text;
  };

  const save = async () => {
    const value = current();
    const problem = validateField(field, value);
    setDone(false);
    if (problem) return setError(problem);
    setError(null);
    await setProfileField(db, me, field, value, row ? undefined : pendingVis);
    setDirty(false);
    setDone(true);
  };
  const chooseVisibility = (v: ProfileVisibility) => {
    setDone(false);
    if (row) void setProfileVisibility(db, me, field, v);
    else setPendingVis(v);
  };

  return (
    <Card testID={`pf-${field}`}>
      <Body style={{ fontWeight: '700' }}>{FIELD_LABEL[field]}</Body>
      {field === 'disciplines' ? (
        <Row style={{ flexWrap: 'wrap' }}>
          {DISCIPLINES.map((d) => (
            <Button
              key={d.id}
              kind="toggle"
              testID={`pf-${field}-${d.id}`}
              active={picked.includes(d.id)}
              label={d.label}
              onPress={() => edit(setPicked)(picked.includes(d.id) ? picked.filter((x) => x !== d.id) : [...picked, d.id])}
            />
          ))}
        </Row>
      ) : field === 'birthday' ? (
        <View style={{ gap: 8 }}>
          <Row>
            <TextInput testID="pf-birthday-day" value={bday.day} onChangeText={(v) => edit(setBday)({ ...bday, day: v.replace(/\D/g, '') })} placeholder="Tag" placeholderTextColor={t.muted} keyboardType="number-pad" maxLength={2} style={[input, { width: 70 }]} />
            <TextInput testID="pf-birthday-month" value={bday.month} onChangeText={(v) => edit(setBday)({ ...bday, month: v.replace(/\D/g, '') })} placeholder="Monat" placeholderTextColor={t.muted} keyboardType="number-pad" maxLength={2} style={[input, { width: 80 }]} />
            <TextInput testID="pf-birthday-year" value={bday.year} onChangeText={(v) => edit(setBday)({ ...bday, year: v.replace(/\D/g, '') })} placeholder="Jahr (optional)" placeholderTextColor={t.muted} keyboardType="number-pad" maxLength={4} style={[input, { width: 140 }]} />
          </Row>
          <Button kind="toggle" testID="pf-birthday-dayonly" active={bday.onlyDayMonth || !bday.year} label="Andere sehen nur Tag und Monat" onPress={() => edit(setBday)({ ...bday, onlyDayMonth: !bday.onlyDayMonth })} />
          {row ? <Muted>{`Gespeichert: ${formatBirthday(JSON.parse(row.value))}`}</Muted> : null}
        </View>
      ) : (
        <View style={{ gap: 4 }}>
          <TextInput
            testID={`pf-${field}-input`}
            value={text}
            onChangeText={edit(setText)}
            multiline={field === 'about'}
            maxLength={field === 'about' ? ABOUT_MAX : 200}
            placeholder={PLACEHOLDER[field]}
            placeholderTextColor={t.muted}
            autoCapitalize="none"
            style={[input, field === 'about' ? { minHeight: 90, textAlignVertical: 'top' } : null]}
          />
          {field === 'about' ? <Muted>{`${text.length} / ${ABOUT_MAX}`}</Muted> : null}
        </View>
      )}
      <Muted>Wer darf das sehen?</Muted>
      <Row style={{ flexWrap: 'wrap' }}>
        {PROFILE_VISIBILITIES.map((v) => (
          <Button key={v} kind="toggle" testID={`pf-${field}-vis-${v}`} active={visibility === v} label={VISIBILITY_LABEL[v]} onPress={() => chooseVisibility(v)} />
        ))}
      </Row>
      {error ? <Muted testID={`pf-${field}-error`} style={{ color: t.danger }}>{error}</Muted> : null}
      <Row>
        <Button testID={`pf-${field}-save`} label="Speichern" onPress={() => void save()} />
        {row ? (
          <Button
            kind="secondary"
            testID={`pf-${field}-clear`}
            label="Entfernen"
            onPress={() => {
              void clearProfileField(db, me, field);
              setDone(false);
              setDirty(false);
              setText('');
              setPicked([]);
              setBday(emptyBirthday);
            }}
          />
        ) : null}
        {done ? <Muted testID={`pf-${field}-saved`}>Gespeichert</Muted> : null}
      </Row>
    </Card>
  );
}

export default function EditProfile() {
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { row } = useProfile(me);
  const fields = useMyProfileFields();
  const log = useMyConsentLog();
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  useEffect(() => {
    if (row?.display_name) setName(row.display_name);
  }, [row?.display_name]);

  const saveName = async () => {
    const n = name.trim();
    if (n.length < 2 || n.length > 40) return setNameError('Der Anzeigename braucht 2 bis 40 Zeichen.');
    setNameError(null);
    await setDisplayName(db, me, n);
  };

  return (
    <Screen testID="profile-edit">
      <Row>
        <Button kind="secondary" label="‹ Zurück" onPress={() => (router.canGoBack() ? router.back() : router.replace('/profil'))} />
      </Row>
      <Row style={{ gap: 12 }}>
        <Avatar id={me} name={row?.display_name} color={row?.avatar_color} size={56} />
        <Title>Mein Profil</Title>
      </Row>
      <Muted>
        Andere Mitglieder sehen deinen Anzeigenamen, deinen Namen, deine Abteilungen und Rollen. Alles weitere teilst du nur, wenn du es unten freigibst. Standard ist „Niemand“.
      </Muted>

      <Card testID="profile-easyverein">
        <Body style={{ fontWeight: '700' }}>Aus der Mitgliederverwaltung</Body>
        <Body testID="profile-ev-name">{row ? `${row.first_name} ${row.last_name}` : ''}</Body>
        {row?.departments ? <Body>{`Abteilungen: ${row.departments}`}</Body> : null}
        {row?.joined_year ? <Body>{`Mitglied seit ${row.joined_year}`}</Body> : null}
        <Muted testID="profile-ev-hint">Änderungen bitte an die Mitgliederverwaltung.</Muted>
      </Card>

      <Card testID="pf-display-name">
        <Body style={{ fontWeight: '700' }}>Anzeigename</Body>
        <TextInput
          testID="pf-display-name-input"
          value={name}
          onChangeText={setName}
          maxLength={40}
          style={{ borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: t.text, borderColor: t.border, backgroundColor: t.surface }}
        />
        {nameError ? <Muted testID="pf-display-name-error" style={{ color: t.danger }}>{nameError}</Muted> : null}
        <Button testID="pf-display-name-save" label="Speichern" onPress={() => void saveName()} />
      </Card>

      {/* erst nach dem ersten Lesen der gespeicherten Felder, sonst überschreiben sie die Eingabe */}
      {fields.isLoading ? <Loading /> : PROFILE_FIELDS.map((f) => <FieldCard key={f} field={f} me={me} row={fields.data.find((r) => r.field === f)} />)}

      <Card testID="consent-log">
        <Body style={{ fontWeight: '700' }}>Nachweis deiner Freigaben</Body>
        <Muted>Jede Änderung einer Freigabe wird mit Zeitpunkt festgehalten.</Muted>
        {log.data.length === 0 ? <Muted testID="consent-empty">Noch keine Änderungen.</Muted> : null}
        {log.data.slice(0, 10).map((e) => (
          <Muted key={e.id} testID="consent-entry">
            {`${new Date(e.at).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })} · ${FIELD_LABEL[e.field as ProfileField] ?? e.field}: ${VISIBILITY_LABEL[e.old_visibility]} → ${VISIBILITY_LABEL[e.new_visibility]}`}
          </Muted>
        ))}
      </Card>
    </Screen>
  );
}
