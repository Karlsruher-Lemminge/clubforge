/** Eigenes Profil (F-MEM-02…05): Anzeigename, Felder mit Freigabe pro Feld, Daten aus der Mitgliederverwaltung. */
import {
  ABOUT_MAX,
  type Birthday,
  clearProfileField,
  disciplinesOf,
  FIELD_LABEL,
  type FieldInput,
  formatBirthday,
  PROFILE_FIELDS,
  profileFieldsOf,
  PROFILE_VISIBILITIES,
  type ProfileField,
  type ProfileVisibility,
  setDisplayName,
  setProfileField,
  setProfileVisibility,
  validateField,
  VISIBILITY_LABEL,
  fmtTerms,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useEffect, useState } from 'react';
import { type TextInputProps, View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { type MyFieldRow, useMyConsentLog, useMyProfileFields, useProfile } from '../../src/data';
import { useMe } from '../../src/session';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Avatar, Button, Card, Chip, DetailScreen, Group, ListRow, Loading, Section, Segmented, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { ProfilePhoto } from '../../src/ui/profile-photo';
import { useTheme } from '../../src/ui/theme';

const PLACEHOLDER: Partial<Record<ProfileField, string>> = {
  phone: '+49 170 1234567',
  contact_email: 'name@example.org',
  city: 'Ort oder Stadtteil',
  strava: 'strava.com/athletes/…',
  instagram: '@name',
};

/** Passende Tastatur je Feld; Großschreibung und Autokorrektur nur, wo sie helfen */
const KEYBOARD: Partial<Record<ProfileField, TextInputProps>> = {
  phone: { keyboardType: 'phone-pad', inputMode: 'tel', autoComplete: 'tel', autoCapitalize: 'none', autoCorrect: false },
  contact_email: { keyboardType: 'email-address', inputMode: 'email', autoComplete: 'email', autoCapitalize: 'none', autoCorrect: false },
  city: { autoCapitalize: 'words' },
  strava: { keyboardType: 'url', inputMode: 'url', autoCapitalize: 'none', autoCorrect: false },
  instagram: { autoCapitalize: 'none', autoCorrect: false },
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
  const g = useTerms();
  const db = usePowerSync();
  const disciplines = disciplinesOf(useClubConfig());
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
    const problem = validateField(field, value, disciplines);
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

  const numeric = { keyboardType: 'number-pad', inputMode: 'numeric' } as const;
  return (
    <Card testID={`pf-${field}`}>
      {field === 'disciplines' ? (
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{FIELD_LABEL[field]}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {disciplines.map((d) => (
              <Chip
                key={d.id}
                testID={`pf-${field}-${d.id}`}
                selected={picked.includes(d.id)}
                label={d.label}
                onPress={() => edit(setPicked)(picked.includes(d.id) ? picked.filter((x) => x !== d.id) : [...picked, d.id])}
              />
            ))}
          </View>
        </View>
      ) : field === 'birthday' ? (
        <View style={{ gap: 8 }}>
          <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{FIELD_LABEL[field]}</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ width: 80 }}>
              <TextField testID="pf-birthday-day" label="Tag" value={bday.day} onChangeText={(v) => edit(setBday)({ ...bday, day: v.replace(/\D/g, '') })} {...numeric} maxLength={2} />
            </View>
            <View style={{ width: 80 }}>
              <TextField testID="pf-birthday-month" label="Monat" value={bday.month} onChangeText={(v) => edit(setBday)({ ...bday, month: v.replace(/\D/g, '') })} {...numeric} maxLength={2} />
            </View>
            <View style={{ width: 130 }}>
              <TextField testID="pf-birthday-year" label="Jahr" help="Optional" value={bday.year} onChangeText={(v) => edit(setBday)({ ...bday, year: v.replace(/\D/g, '') })} {...numeric} maxLength={4} />
            </View>
          </View>
          <SwitchRow testID="pf-birthday-dayonly" label="Andere sehen nur Tag und Monat" value={bday.onlyDayMonth || !bday.year} onChange={() => edit(setBday)({ ...bday, onlyDayMonth: !bday.onlyDayMonth })} />
          {row ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{`Gespeichert: ${formatBirthday(JSON.parse(row.value))}`}</Text> : null}
        </View>
      ) : (
        <TextField
          testID={`pf-${field}-input`}
          label={FIELD_LABEL[field]}
          value={text}
          onChangeText={edit(setText)}
          multiline={field === 'about'}
          maxLength={field === 'about' ? ABOUT_MAX : 200}
          placeholder={PLACEHOLDER[field]}
          {...KEYBOARD[field]}
          help={field === 'about' ? `${text.length} / ${ABOUT_MAX}` : undefined}
        />
      )}
      <Text style={{ fontSize: FS.sm, color: t.muted, marginTop: 4 }}>Wer darf das sehen?</Text>
      <Segmented value={visibility} onChange={chooseVisibility} options={PROFILE_VISIBILITIES.map((v) => ({ key: v, label: fmtTerms(VISIBILITY_LABEL[v], g), testID: `pf-${field}-vis-${v}` }))} />
      {error ? <Text testID={`pf-${field}-error`} style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Button testID={`pf-${field}-save`} kind="secondary" label="Speichern" onPress={() => void save()} />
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
        {done ? <Text testID={`pf-${field}-saved`} style={{ fontSize: FS.sm, color: t.going }}>Gespeichert</Text> : null}
      </View>
    </Card>
  );
}

export default function EditProfile() {
  const t = useTheme();
  const g = useTerms();
  const terms = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const { row } = useProfile(me);
  const fields = useMyProfileFields();
  const log = useMyConsentLog();
  // angebotene Felder des Vereins; ohne Sportarten keine „Disziplinen“ (Vereinskonfiguration)
  const offered = profileFieldsOf(useClubConfig(), PROFILE_FIELDS);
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
    <DetailScreen
      testID="profile-edit"
      title="Mein Profil"
      subtitle={`Andere sehen Anzeigenamen, Namen, ${terms.department.other} und Rollen. Alles Weitere teilst du nur, wenn du es freigibst. Standard ist „Niemand“.`}
      back="/profil"
    >
      <View style={{ maxWidth: 720, gap: 16 }}>
        <Card testID="profile-easyverein">
          <Text style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: t.text }}>Aus der Mitgliederverwaltung</Text>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <Avatar id={me} name={row?.display_name} color={row?.avatar_color} size={48} />
            <View style={{ flex: 1 }}>
              <Text testID="profile-ev-name" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{row ? `${row.first_name} ${row.last_name}` : ''}</Text>
              {row?.departments ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{`${terms.department.other}: ${row.departments}`}</Text> : null}
              {row?.joined_year ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{`${terms.member.one} seit ${row.joined_year}`}</Text> : null}
            </View>
          </View>
          <Text testID="profile-ev-hint" style={{ fontSize: FS.sm, color: t.muted }}>Änderungen bitte an die Mitgliederverwaltung.</Text>
        </Card>

        <ProfilePhoto name={row?.display_name} color={row?.avatar_color} />

        <Card testID="pf-display-name">
          <TextField testID="pf-display-name-input" label="Anzeigename" value={name} onChangeText={setName} maxLength={40} error={nameError} errorTestID="pf-display-name-error" />
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="pf-display-name-save" label="Speichern" onPress={() => void saveName()} />
          </View>
        </Card>

        {/* erst nach dem ersten Lesen der gespeicherten Felder, sonst überschreiben sie die Eingabe */}
        {fields.isLoading ? <Loading /> : offered.map((f) => <FieldCard key={f} field={f} me={me} row={fields.data.find((r) => r.field === f)} />)}

        <Section title="Nachweis deiner Freigaben" testID="consent-log">
          <Text style={{ fontSize: FS.sm, color: t.muted }}>Jede Änderung einer Freigabe wird mit Zeitpunkt festgehalten.</Text>
          {log.data.length === 0 ? <Text testID="consent-empty" style={{ fontSize: FS.md, color: t.muted }}>Noch keine Änderungen.</Text> : null}
          {log.data.length ? (
            <Group>
              {log.data.slice(0, 10).map((e) => (
                <ListRow
                  key={e.id}
                  testID="consent-entry"
                  title={`${FIELD_LABEL[e.field as ProfileField] ?? e.field}: ${fmtTerms(VISIBILITY_LABEL[e.old_visibility], g)} → ${fmtTerms(VISIBILITY_LABEL[e.new_visibility], g)}`}
                  titleStyle={{ fontSize: FS.sm }}
                  subtitle={new Date(e.at).toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })}
                />
              ))}
            </Group>
          ) : null}
        </Section>
      </View>
    </DetailScreen>
  );
}
