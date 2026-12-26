/** Eigenes Profil (F-MEM-02…05): Anzeigename, Felder mit Freigabe pro Feld, Daten aus der Mitgliederverwaltung. */
import {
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
  type ProfileField,
  type ProfileVisibility,
  setDisplayName,
  setProfileField,
  setProfileVisibility,
  validateField,
  fmtDateValue,
  fmtDay,
  fmtTerms,
  fmtTime,
  type GroupTerms,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import * as L from 'lucide-react-native';
import { type ReactNode, useEffect, useState } from 'react';
import { Pressable, type TextInputProps, View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { type MyFieldRow, useMyConsentLog, useMyProfileFields, useProfile } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { FAMILY, FS } from '../../src/ui/fonts';
import { ChevronUp, type IconType, Pencil } from '../../src/ui/icons';
import { DateField } from '../../src/ui/date-field';
import { Button, Chip, DetailScreen, Loading, SwitchRow, Text, TextField, TextInput } from '../../src/ui/kit';
import { ProfilePhoto } from '../../src/ui/profile-photo';
import { ChoiceGrid, Panel } from '../../src/ui/profile-kit';
import { accentText, focusRing, INPUT_RADIUS, useTheme } from '../../src/ui/theme';

const Lock = L.Lock as unknown as IconType;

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

const emptyBirthday = { day: '', month: '', year: '', onlyDayMonth: true };

function fieldLabel(tr: Tr, field: string, own: readonly OwnField[]): string {
  if (isOwn(field)) return own.find((f) => ownKey(f) === field)?.label ?? tr('profile.edit.removedField');
  return tr(`profile.field.${field}`, undefined, field);
}

function visibilityLabel(tr: Tr, visibility: string, g: GroupTerms): string {
  return fmtTerms(tr(`profile.visibility.${visibility}`, undefined, visibility), g);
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
  if (field === 'birthday') return formatBirthday(JSON.parse(row.value));
  const v = savedInput(field, row);
  return Array.isArray(v) ? v.map((id) => disciplines.find((d) => d.id === id)?.label ?? id).join(', ') : String(v);
}

/** Zeile mit Bezeichnung, Wert und Freigabe; ein Tipp klappt die Eingabe darunter auf. Zugeklappt bleibt Getipptes stehen. */
function EditRow({ testID, label, value, note, children }: { testID: string; label: string; value: string; note?: string; children: ReactNode }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [open, setOpen] = useState(false);
  const [used, setUsed] = useState(false);
  return (
    <View testID={testID} style={{ borderBottomWidth: 1, borderBottomColor: t.divider }}>
      <Pressable
        testID={`${testID}-open`}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => {
          setUsed(true);
          setOpen((o) => !o);
        }}
        style={(s) => [{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 10 }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{label}</Text>
          {value ? (
            <Text testID={`${testID}-value`} numberOfLines={open ? undefined : 2} style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>
              {value}
            </Text>
          ) : (
            <Text style={{ fontSize: FS.md, fontWeight: '700', color: accentText(t) }}>{tr('profile.edit.add')}</Text>
          )}
          {note ? (
            <Text testID={`${testID}-vis-tag`} style={{ fontSize: FS.sm, color: t.muted }}>
              {note}
            </Text>
          ) : null}
        </View>
        {open ? <ChevronUp size={20} color={t.muted} strokeWidth={2} /> : <Pencil size={18} color={t.muted} strokeWidth={2} />}
      </Pressable>
      {used ? <View style={[{ gap: 10, paddingBottom: 16 }, !open && { display: 'none' }]}>{children}</View> : null}
    </View>
  );
}

/** Ein Feld als Zeile, mit eigenem Zustand der Eingabe erst nach dem Öffnen. */
function FieldRow({ field, own, row, me }: { field: AnyProfileField; own?: OwnField; row: MyFieldRow | undefined; me: string }) {
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const disciplines = disciplinesOf(useClubConfig());
  return (
    <EditRow
      testID={`pf-${field}`}
      label={own?.label ?? fieldLabel(tr, field, [])}
      value={rowValue(field, row, own, disciplines, dateLocale(locale))}
      note={row ? fmtTerms(tr(`profile.visibilityShort.${row.visibility}`), g) : undefined}
    >
      <FieldCard field={field} own={own} row={row} me={me} />
    </EditRow>
  );
}

/** Eingabe, Freigabe, Speichern und Entfernen eines Feldes. */
function FieldCard({ field, own, row, me }: { field: AnyProfileField; own?: OwnField; row: MyFieldRow | undefined; me: string }) {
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
  const [pendingVis, setPendingVis] = useState<ProfileVisibility>('nobody');
  const [error, setError] = useState<Msg | null>(null);
  const [done, setDone] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [focused, setFocused] = useState(false);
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
          {row ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.edit.savedValue', { value: formatBirthday(JSON.parse(row.value)) })}</Text> : null}
        </View>
      ) : (
        <View style={{ gap: 6 }}>
          <TextInput
            testID={`pf-${field}-input`}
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
      <ChoiceGrid
        compact
        label={tr('profile.edit.who')}
        value={visibility}
        onChange={chooseVisibility}
        options={VIS_ORDER.map((v) => ({ key: v, label: visibilityLabel(tr, v, g), testID: `pf-${field}-vis-${v}` }))}
      />
      {error ? <Text testID={`pf-${field}-error`} style={{ fontSize: FS.sm, color: t.danger }}>{tr(error.key, error.vars)}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <Button testID={`pf-${field}-save`} kind="secondary" label={tr('common.save')} onPress={() => void save()} />
        {row ? (
          <Button
            kind="secondary"
            testID={`pf-${field}-clear`}
            label={tr('profile.remove')}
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
        {done ? <Text testID={`pf-${field}-saved`} style={{ fontSize: FS.sm, color: t.going }}>{tr('profile.saved')}</Text> : null}
      </View>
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
  const log = useMyConsentLog();
  // angebotene Felder des Vereins; ohne Sportarten keine „Disziplinen“ (Vereinskonfiguration)
  const cfg = useClubConfig();
  const offered = profileFieldsOf(cfg, PROFILE_FIELDS);
  const own = ownFieldsOf(cfg);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState(false);
  const dl = dateLocale(locale);
  useEffect(() => {
    if (row?.display_name) setName(row.display_name);
  }, [row?.display_name]);

  const saveName = async () => {
    const n = name.trim();
    if (n.length < 2 || n.length > 40) return setNameError(true);
    setNameError(false);
    await setDisplayName(db, me, n);
  };

  return (
    <DetailScreen testID="profile-edit" title={tr('profile.edit.title')} back="/profil">
      <View style={{ maxWidth: 720, width: '100%', gap: 18 }}>
        <Text style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 21 }}>{fmtTerms(tr('profile.edit.subtitle'), g, terms)}</Text>

        <ProfilePhoto name={row?.display_name} color={row?.avatar_color} />

        <EditRow testID="pf-display-name" label={tr('profile.edit.displayName')} value={row?.display_name ?? ''}>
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
        </EditRow>

        <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: t.text, marginTop: 4 }}>
          {tr('profile.edit.share')}
        </Text>

        <View>
        {/* erst nach dem ersten Lesen der gespeicherten Felder, sonst überschreiben sie die Eingabe */}
        {fields.isLoading ? <Loading /> : offered.map((f) => <FieldRow key={f} field={f} me={me} row={fields.data.find((r) => r.field === f)} />)}
        {fields.isLoading ? null : own.map((f) => <FieldRow key={`${ownKey(f)}-${f.kind}`} field={ownKey(f)} own={f} me={me} row={fields.data.find((r) => r.field === ownKey(f))} />)}
        </View>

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
          <Text testID="profile-ev-hint" style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.edit.sourceHint')}</Text>
        </Panel>

        <View testID="consent-log" style={{ gap: 6, borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 12 }}>
          <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
            {tr('profile.edit.consent')}
          </Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.edit.consentHint')}</Text>
          {log.data.length === 0 ? <Text testID="consent-empty" style={{ fontSize: FS.md - 1, color: t.muted }}>{tr('profile.edit.consentEmpty')}</Text> : null}
          {log.data.slice(0, 10).map((e) => (
            <View key={e.id} testID="consent-entry" style={{ paddingVertical: 4 }}>
              <Text style={{ fontSize: FS.sm, color: t.text }}>
                {`${fieldLabel(tr, e.field, own)}: ${visibilityLabel(tr, e.old_visibility, g)} → ${visibilityLabel(tr, e.new_visibility, g)}`}
              </Text>
              <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{tr('profile.edit.stamp', { day: fmtDay(e.at, dl), time: fmtTime(e.at, dl) })}</Text>
            </View>
          ))}
        </View>
      </View>
    </DetailScreen>
  );
}
