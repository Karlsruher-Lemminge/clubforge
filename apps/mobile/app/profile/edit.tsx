/** Eigenes Profil (F-MEM-02…05): Anzeigename, Felder mit Freigabe pro Feld, Daten aus der Mitgliederverwaltung. */
import {
  ADDRESS_MAX,
  type Address,
  formatAddress,
  ABOUT_MAX,
  type AnyProfileField,
  isOwn,
  type Msg,
  OWN_MAX,
  type OwnField,
  ownFieldsOf,
  ownKey,
  ownText,
  validateOwn,
  type Birthday,
  clearProfileField,
  dateLocale,
  disciplinesOf,
  type FieldInput,
  formatBirthday,
  PROFILE_FIELDS,
  profileFieldsOf,
  type ProfileVisibility,
  nameIsFixed,
  setDisplayName,
  setProfileField,
  setProfileVisibility,
  validateField,
  fmtDateValue,
  fmtTerms,
  fmtWhen,
  type GroupTerms,
  officeUrl,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useEffect, useState } from 'react';
import { Pressable, type TextInputProps, View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { type MyFieldRow, useMyProfileFields, useProfile } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { useLeaveGuard } from '../../src/ui/back';
import { FS } from '../../src/ui/fonts';
import { ChevronUp, Globe, History, type IconType, Lock, Pencil, Users } from '../../src/ui/icons';
import { DateField } from '../../src/ui/date-field';
import { Button, Chip, DetailScreen, Group, ListRow, Section, SwitchRow, Text, TextField, TextInput } from '../../src/ui/kit';
import { OfficeText } from '../../src/ui/office-text';
import { ProfilePhoto } from '../../src/ui/profile-photo';
import { ChoiceGrid, Panel } from '../../src/ui/profile-kit';
import { focusRing, INPUT_RADIUS, useTheme } from '../../src/ui/theme';

/** Von eng nach weit, wie im Entwurf. */
const VIS_ORDER: ProfileVisibility[] = ['nobody', 'my_rudel', 'members'];

type Tr = ReturnType<typeof useI18n>['t'];

const PLACEHOLDER: Partial<Record<AnyProfileField, string>> = {
  phone: '+49 170 1234567',
  contact_email: 'name@example.org',
  strava: 'strava.com/athletes/…',
  instagram: '@name',
};

/** Passende Tastatur je Feld; Großschreibung und Autokorrektur nur, wo sie helfen */
const KEYBOARD: Partial<Record<AnyProfileField, TextInputProps>> = {
  phone: { keyboardType: 'phone-pad', inputMode: 'tel', autoComplete: 'tel', autoCapitalize: 'none', autoCorrect: false },
  contact_email: { keyboardType: 'email-address', inputMode: 'email', autoComplete: 'email', autoCapitalize: 'none', autoCorrect: false },
  city: { autoCapitalize: 'words' },
  strava: { keyboardType: 'url', inputMode: 'url', autoCapitalize: 'none', autoCorrect: false },
  instagram: { autoCapitalize: 'none', autoCorrect: false },
};

/** Länger wird ein Wert in der Zeile gekürzt, damit die Freigabe dahinter sichtbar bleibt. */
const VALUE_MAX = 80;

const emptyAddress = { street: '', zip: '', city: '', country: '' };

const emptyBirthday = { day: '', month: '', year: '', onlyDayMonth: true };

export function fieldLabel(tr: Tr, field: string, own: readonly OwnField[]): string {
  if (isOwn(field)) return own.find((f) => ownKey(f) === field)?.label ?? tr('profile.edit.removedField');
  return tr(`profile.field.${field}`, undefined, field);
}

export function visibilityLabel(tr: Tr, visibility: string, g: GroupTerms): string {
  return fmtTerms(tr(`profile.visibility.${visibility}`, undefined, visibility), g);
}

const VIS_ICON: Record<ProfileVisibility, IconType> = { nobody: Lock, my_rudel: Users, members: Globe };

/** Wer die Angabe sieht, rechts neben der Bezeichnung: dieselben Worte wie in der Auswahl darunter. */
function VisibilityTag({ testID, visibility }: { testID: string; visibility: ProfileVisibility }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const Icon = VIS_ICON[visibility] ?? Lock;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0 }}>
      <Icon size={14} color={t.muted} strokeWidth={2} />
      <Text testID={testID} style={{ fontSize: FS.sm, color: t.muted }}>{visibilityLabel(tr, visibility, g)}</Text>
    </View>
  );
}

function placeholderFor(tr: Tr, field: AnyProfileField): string | undefined {
  if (field === 'city') return tr('profile.field.cityPlaceholder');
  return PLACEHOLDER[field];
}

function savedInput(field: AnyProfileField, row: MyFieldRow | undefined): FieldInput {
  if (!row) return field === 'disciplines' ? [] : '';
  const v = JSON.parse(row.value);
  if (field === 'instagram') return `@${v}`;
  return v;
}

/** Der gespeicherte Wert, wie ihn die Zeile zeigt; leer, wenn nichts eingetragen ist. */
function rowValue(field: AnyProfileField, row: MyFieldRow | undefined, own: OwnField | undefined, disciplines: { id: string; label: string }[], dl: string): string {
  if (!row) return '';
  if (own) return ownText(own, JSON.parse(row.value), (d) => fmtDateValue(d, dl));
  if (field === 'birthday') return formatBirthday(JSON.parse(row.value), dl);
  if (field === 'address') return formatAddress(JSON.parse(row.value), ', ');
  const v = savedInput(field, row);
  return Array.isArray(v) ? v.map((id) => disciplines.find((d) => d.id === id)?.label ?? id).join(', ') : String(v);
}

/** Zeile mit Bezeichnung, Wert und Freigabe; ein Tipp klappt die Eingabe darunter auf. Zugeklappt bleibt Getipptes stehen. */
function EditRow({ testID, label, value, visibility, unsaved, start = false, onClose, children }: { testID: string; label: string; value: string; visibility?: ProfileVisibility; /** Getipptes wartet noch auf „Speichern“ */ unsaved?: boolean; /** gleich offen */ start?: boolean; onClose?: () => void; children: ReactNode }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [open, setOpen] = useState(start);
  const [used, setUsed] = useState(start);
  const muted = { fontSize: FS.sm, color: t.muted };
  return (
    <View testID={testID}>
      <Pressable
        testID={`${testID}-open`}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => {
          setUsed(true);
          setOpen(!open);
          if (open) onClose?.();
        }}
        style={(s) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 10, paddingHorizontal: 14 }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12 }}>
            <Text style={{ flexGrow: 1, flexShrink: 1, fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{label}</Text>
            {visibility ? <VisibilityTag testID={`${testID}-vis-tag`} visibility={visibility} /> : null}
          </View>
          {value ? (
            <Text testID={`${testID}-value`} style={muted}>{open || value.length <= VALUE_MAX ? value : `${value.slice(0, VALUE_MAX).trimEnd()} …`}</Text>
          ) : null}
          {unsaved && !open ? <Text testID={`${testID}-unsaved`} style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{tr('profile.unsaved')}</Text> : null}
        </View>
        {open ? <ChevronUp size={20} color={t.muted} strokeWidth={2} /> : <Pencil size={18} color={t.muted} strokeWidth={2} />}
      </Pressable>
      {used ? <View style={[{ gap: 10, paddingHorizontal: 14, paddingBottom: 16 }, !open && { display: 'none' }]}>{children}</View> : null}
    </View>
  );
}

type Entry = { key: AnyProfileField; own?: OwnField; label: string; row: MyFieldRow | undefined };

/** Ein Feld als Zeile, mit eigenem Zustand der Eingabe erst nach dem Öffnen. `onGone`: Es steht nichts (mehr) darin. */
function FieldRow({ field: { key, own, label, row }, me, start, onGone }: { field: Entry; me: string; start: boolean; onGone: () => void }) {
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const disciplines = disciplinesOf(useClubConfig());
  const [unsaved, setUnsaved] = useState(false);
  return (
    <EditRow
      testID={`pf-${key}`}
      label={label}
      value={rowValue(key, row, own, disciplines, dateLocale(locale))}
      visibility={row?.visibility as ProfileVisibility | undefined}
      unsaved={unsaved}
      start={start}
      onClose={row || unsaved ? undefined : onGone}
    >
      <FieldCard field={key} own={own} row={row} me={me} focus={start} onDirty={setUnsaved} onCleared={onGone} />
    </EditRow>
  );
}

/** Eingabe, Freigabe, Speichern und Entfernen eines Feldes. */
function FieldCard({ field, own, row, me, focus, onDirty, onCleared }: { field: AnyProfileField; own?: OwnField; row: MyFieldRow | undefined; me: string; focus: boolean; onDirty: (dirty: boolean) => void; onCleared: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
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
  const [home, setHome] = useState(() => ({ ...emptyAddress, ...(field === 'address' && row ? (JSON.parse(row.value) as Address) : null) }));
  const [pendingVis, setPendingVis] = useState<ProfileVisibility>('nobody');
  const [error, setError] = useState<Msg | null>(null);
  const [done, setDone] = useState(false);
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty);
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const [focused, setFocused] = useState(false);
  const visibility = row?.visibility ?? pendingVis;
  const fixed = row?.origin === 'source';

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
    else if (field === 'address') setHome({ ...emptyAddress, ...(v as Address) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved]);
  const edit = <T,>(set: (v: T) => void) => (v: T) => {
    setDirty(true);
    set(v);
  };

  const current = (): FieldInput => {
    if (field === 'disciplines') return picked;
    if (field === 'address') return home;
    if (field === 'birthday') {
      const b: Birthday = { day: Number(bday.day), month: Number(bday.month), day_month_only: bday.onlyDayMonth || !bday.year };
      if (bday.year) b.year = Number(bday.year);
      return b;
    }
    return text;
  };

  const save = async () => {
    const value = current();
    const problem = own ? validateOwn(own, text) : isOwn(field) ? null : validateField(field, value, disciplines);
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
  const label = own?.label ?? fieldLabel(tr, field, []);
  return (
    <>
      {own?.kind === 'select' ? (
        <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {/* eine umbenannte Möglichkeit bleibt stehen, bis die Person neu wählt */}
          {[...new Set([...(own.options ?? []), ...(row && text ? [text] : [])])].map((o) => (
            <Chip key={o} testID={`pf-${field}-${o}`} selected={text === o} label={o} onPress={() => edit(setText)(o)} />
          ))}
        </View>
      ) : own?.kind === 'date' ? (
        <View style={{ gap: 6 }}>
          <DateField testID={`pf-${field}-input`} label={label} value={text} onChange={edit(setText)} />
          {row ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.edit.savedValue', { value: ownText(own, JSON.parse(row.value), (d) => fmtDateValue(d, dateLocale(locale))) })}</Text> : null}
        </View>
      ) : fixed ? (
        <View style={{ gap: 8 }}>
          <OfficeText testID={`pf-${field}-fixed`} style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 21 }}>{tr(field === 'address' ? 'profile.edit.addressFixed' : field === 'birthday' ? 'profile.edit.birthdayFixed' : 'profile.edit.phoneFixed')}</OfficeText>
          {field === 'birthday' ? (
            <>
              <Text testID="pf-birthday-value" style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{formatBirthday({ ...(JSON.parse(row!.value) as Birthday), day_month_only: false }, dateLocale(locale))}</Text>
              <SwitchRow
                testID="pf-birthday-dayonly"
                label={tr('profile.edit.dayMonthOnly')}
                value={bday.onlyDayMonth}
                onChange={(v) => void setProfileField(db, me, field, { ...(JSON.parse(row!.value) as Birthday), day_month_only: v })}
              />
            </>
          ) : null}
        </View>
      ) : field === 'address' ? (
        <View style={{ gap: 8 }}>
          <TextField testID="pf-address-street" label={tr('profile.edit.street')} value={home.street} onChangeText={(street) => edit(setHome)({ ...home, street })} maxLength={ADDRESS_MAX.street} autoComplete="street-address" autoCapitalize="words" />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <View style={{ flexGrow: 1, flexBasis: 110 }}>
              <TextField testID="pf-address-zip" label={tr('profile.edit.zip')} value={home.zip} onChangeText={(zip) => edit(setHome)({ ...home, zip })} maxLength={ADDRESS_MAX.zip} autoComplete="postal-code" autoCapitalize="characters" />
            </View>
            <View style={{ flexGrow: 3, flexBasis: 180 }}>
              <TextField testID="pf-address-city" label={tr('profile.edit.town')} value={home.city} onChangeText={(city) => edit(setHome)({ ...home, city })} maxLength={ADDRESS_MAX.city} autoCapitalize="words" />
            </View>
          </View>
          <TextField testID="pf-address-country" label={tr('profile.edit.country')} help={tr('profile.edit.optional')} value={home.country} onChangeText={(country) => edit(setHome)({ ...home, country })} maxLength={ADDRESS_MAX.country} autoComplete="country" autoCapitalize="words" />
        </View>
      ) : field === 'disciplines' ? (
        <View style={{ gap: 8 }}>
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
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ width: 80 }}>
              <TextField testID="pf-birthday-day" label={tr('profile.edit.day')} value={bday.day} onChangeText={(v) => edit(setBday)({ ...bday, day: v.replace(/\D/g, '') })} {...numeric} maxLength={2} />
            </View>
            <View style={{ width: 80 }}>
              <TextField testID="pf-birthday-month" label={tr('profile.edit.month')} value={bday.month} onChangeText={(v) => edit(setBday)({ ...bday, month: v.replace(/\D/g, '') })} {...numeric} maxLength={2} />
            </View>
            <View style={{ width: 130 }}>
              <TextField testID="pf-birthday-year" label={tr('profile.edit.year')} help={tr('profile.edit.optional')} value={bday.year} onChangeText={(v) => edit(setBday)({ ...bday, year: v.replace(/\D/g, '') })} {...numeric} maxLength={4} />
            </View>
          </View>
          <SwitchRow testID="pf-birthday-dayonly" label={tr('profile.edit.dayMonthOnly')} value={bday.onlyDayMonth || !bday.year} onChange={() => edit(setBday)({ ...bday, onlyDayMonth: !bday.onlyDayMonth })} />
          {row ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.edit.savedValue', { value: formatBirthday(JSON.parse(row.value), dateLocale(locale)) })}</Text> : null}
        </View>
      ) : (
        <View style={{ gap: 6 }}>
          <TextInput
            testID={`pf-${field}-input`}
            autoFocus={focus}
            accessibilityLabel={label}
            value={text}
            onChangeText={edit(setText)}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            multiline={field === 'about'}
            maxLength={field === 'about' ? ABOUT_MAX : OWN_MAX}
            placeholder={placeholderFor(tr, field)}
            placeholderTextColor={t.faint}
            {...KEYBOARD[field]}
            style={[
              {
                minHeight: 46,
                borderRadius: INPUT_RADIUS,
                borderWidth: 1,
                borderColor: error ? t.danger : focused ? t.text : t.border,
                backgroundColor: t.surface,
                color: t.text,
                paddingHorizontal: 12,
                fontSize: FS.lg - 1,
              },
              field === 'about' && { minHeight: 96, textAlignVertical: 'top', paddingTop: 10, fontSize: FS.md },
              focused && focusRing(t),
            ]}
          />
          {field === 'about' ? <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{`${text.length} / ${ABOUT_MAX}`}</Text> : null}
        </View>
      )}
      <View style={{ gap: 8, paddingTop: 4 }}>
      <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.text }}>{tr('profile.edit.who')}</Text>
      <ChoiceGrid
        label={tr('profile.edit.who')}
        value={visibility}
        onChange={chooseVisibility}
        options={VIS_ORDER.map((v) => ({ key: v, label: visibilityLabel(tr, v, g), testID: `pf-${field}-vis-${v}` }))}
      />
      </View>
      {error ? <Text testID={`pf-${field}-error`} style={{ fontSize: FS.sm, color: t.danger }}>{tr(error.key, error.vars)}</Text> : null}
      {fixed ? null : <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <Button testID={`pf-${field}-save`} kind={dirty ? 'primary' : 'secondary'} label={tr('common.save')} onPress={() => void save()} />
        {row ? (
          <Button
            kind="ghost"
            testID={`pf-${field}-clear`}
            label={tr('profile.remove')}
            onPress={() => {
              void clearProfileField(db, me, field).then(onCleared);
              setDone(false);
              setDirty(false);
              setText('');
              setPicked([]);
              setBday(emptyBirthday);
              setHome(emptyAddress);
            }}
          />
        ) : null}
        {done ? <Text testID={`pf-${field}-saved`} style={{ fontSize: FS.sm, color: t.going }}>{tr('profile.saved')}</Text> : null}
      </View>}
    </>
  );
}

export default function EditProfile() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const { row } = useProfile(me);
  const fields = useMyProfileFields();
  // angebotene Felder des Vereins; ohne Sportarten keine „Disziplinen“ (Vereinskonfiguration)
  const cfg = useClubConfig();
  const offered = profileFieldsOf(cfg, PROFILE_FIELDS);
  const own = ownFieldsOf(cfg);
  const fixed = nameIsFixed(cfg, row);
  // Eben angetippte leere Felder stehen unten in der Liste und bleiben dort, auch wenn sie gespeichert sind
  const [adding, setAdding] = useState<AnyProfileField[]>([]);
  // `null`: nichts getippt, es gilt der gespeicherte Name, auch wenn er erst später geladen ist
  const [typed, setName] = useState<string | null>(null);
  const name = typed ?? row?.display_name ?? '';
  const [nameError, setNameError] = useState(false);
  const dl = dateLocale(locale);
  const nameDirty = !fixed && !!row && typed !== null && typed.trim() !== row.display_name;
  useLeaveGuard(nameDirty);

  const entries: Entry[] = [
    ...offered.map((key) => ({ key: key as AnyProfileField, label: fieldLabel(tr, key, []) })),
    ...own.map((f) => ({ key: ownKey(f), own: f, label: f.label })),
  ].map((e) => ({ ...e, row: fields.data.find((r) => r.field === e.key) }));
  const shown = [...entries.filter((e) => e.row && !adding.includes(e.key)), ...adding.flatMap((k) => entries.filter((e) => e.key === k))];
  const empty = entries.filter((e) => !shown.includes(e));

  const saveName = async () => {
    const n = name.trim();
    if (n.length < 2 || n.length > 40) return setNameError(true);
    setNameError(false);
    await setDisplayName(db, me, n);
    setName(null);
  };

  return (
    <DetailScreen testID="profile-edit" title={tr('profile.edit.title')} back="/profile">
      <View style={{ maxWidth: 800, width: '100%', gap: 24 }}>
        <ProfilePhoto name={row?.display_name} color={row?.avatar_color} />

        <Section title={tr('profile.edit.share')}>
          <Group>
        <EditRow testID="pf-display-name" label={tr('profile.edit.displayName')} value={row?.display_name ?? ''} visibility="members" unsaved={nameDirty}>
          {fixed ? <OfficeText testID="pf-display-name-fixed" style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 21 }}>{tr('profile.edit.nameFixed')}</OfficeText> : (
          <>
          <TextField
            testID="pf-display-name-input"
            label={tr('profile.edit.displayName')}
            help={tr('profile.edit.nameHelp')}
            value={name}
            onChangeText={setName}
            maxLength={40}
            error={nameError ? tr('profile.edit.nameError') : null}
            errorTestID="pf-display-name-error"
          />
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="pf-display-name-save" kind="secondary" label={tr('common.save')} onPress={() => void saveName()} />
          </View>
          </>
          )}
        </EditRow>
            {/* erst nach dem ersten Lesen der gespeicherten Felder, sonst überschreiben sie die Eingabe */}
            {fields.isLoading ? null : shown.map((e) => <FieldRow key={`${e.key}-${e.own?.kind ?? ''}`} field={e} me={me} start={adding.includes(e.key)} onGone={() => setAdding((a) => a.filter((k) => k !== e.key))} />)}
          </Group>
          <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{fmtTerms(tr('profile.edit.subtitle'), g, terms)}</Text>
        </Section>

        {!fields.isLoading && empty.length ? (
          <Section title={tr('profile.edit.moreTitle')} testID="profile-more-fields">
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {empty.map((e) => (
                <Chip key={e.key} testID={`pf-${e.key}-open`} label={`+ ${e.label}`} onPress={() => setAdding((a) => [...a, e.key])} />
              ))}
            </View>
          </Section>
        ) : null}

        <Panel dashed testID="profile-easyverein" style={{ padding: 14, gap: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Lock size={15} color={t.muted} strokeWidth={2.2} />
            <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.muted }}>
              {tr('profile.edit.fromSource')}
            </Text>
          </View>
          <Text testID="profile-ev-name" style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{row ? `${row.first_name} ${row.last_name}` : ''}</Text>
          {row?.departments ? <Text style={{ fontSize: FS.md - 1, color: t.text }}>{fmtTerms(tr('profile.edit.departments', { list: row.departments }), g, terms)}</Text> : null}
          {row?.joined_year ? <Text style={{ fontSize: FS.md - 1, color: t.text }}>{fmtTerms(tr('profile.edit.memberSince', { year: row.joined_year }), g, terms)}</Text> : null}
          <OfficeText testID="profile-ev-hint" style={{ fontSize: FS.sm, color: t.muted }}>{tr(officeUrl(cfg) ? 'profile.edit.sourceSelf' : 'profile.edit.sourceHint')}</OfficeText>
        </Panel>

        <Group>
          <ListRow testID="consent-open" icon={History} title={tr('profile.edit.consent')} onPress={() => router.push('/profile/consents' as never)} />
        </Group>
      </View>
    </DetailScreen>
  );
}
