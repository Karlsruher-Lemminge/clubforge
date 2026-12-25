/**
 * Felder und Rahmen der Plugin-Bausteine (`ui.form`, `ui.table`). Alle Texte aus dem Manifest sind fremd: Sie erscheinen
 * nur als reiner Text, nie als Markdown oder Link.
 */
import { type FormKind, type PluginFormField, pluginText } from '@clubforge/core';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { AccessibilityInfo, type KeyboardTypeOptions, Platform, Pressable, View } from 'react-native';

import { useCalm } from '../display';
import { useI18n } from '../i18n';
import { DateField } from './date-field';
import { FAMILY, FS } from './fonts';
import { Check, ChevronDown, ChevronUp, X } from './icons';
import { IconButton, Text, TextField } from './kit';
import { CARD_RADIUS, choiceLook, focusRing, INPUT_RADIUS, markInk, PatchTheme, type Theme, useSectionSurface, useTheme } from './theme';

/** Personen aus der lokalen Datenbank; als Schnittstelle, damit die Bausteine ohne Sitzung laufen. */
export interface MemberLookup {
  search: (q: string) => Promise<{ id: string; name: string }[]>;
  names: (ids: string[]) => Promise<ReadonlyMap<string, string>>;
}

/** Fokus auf das erste Bedienelement im Feld, ohne eines auf die Fläche selbst (Web) bzw. den Vorlesefokus auf das Feld (App). */
export function focusWithin(node: View | null, scroll?: (n: View | null) => void) {
  if (!node) return;
  if (Platform.OS !== 'web') {
    scroll?.(node);
    AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    return;
  }
  const el = node as unknown as HTMLElement;
  if (scroll) el.scrollIntoView({ block: 'center' });
  (el.querySelector<HTMLElement>('input, textarea, [tabindex="0"], button') ?? el).focus({ preventScroll: true });
}

/** Fläche eines Bausteins mit Titel: Karte im Standard, in „Minimalistisch“ nur eine Linie. */
export function PluginFrame({ title, children, testID, maxWidth }: { title: string; children: ReactNode; testID?: string; maxWidth?: number }) {
  const t = useTheme();
  const calm = useCalm();
  const surface = useSectionSurface();
  return (
    <View testID={testID} style={[surface, { gap: 16 }]}>
      <Text accessibilityRole="header" {...({ 'aria-level': 2 } as object)} style={calm ? { fontSize: FS.md, fontWeight: '900', color: t.text } : { fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}>
        {title}
      </Text>
      {/* Felder zeichnen dunkel nur ihre Fläche (`surface`), auf der gleichfarbigen Karte wären sie unsichtbar */}
      <PatchTheme patch={t.dark && !calm ? { surface: t.bg } : null}>
        <View style={{ gap: 16, maxWidth }}>{children}</View>
      </PatchTheme>
    </View>
  );
}

export interface FieldProps {
  field: PluginFormField;
  value: string;
  onChange: (v: string) => void;
  required: boolean;
  error: string | null;
  members: MemberLookup;
  /** Tastatur für Zahlen */
  signed: boolean;
  integer: boolean;
  testID: string;
}

const pressed = (t: Theme) => (s: { pressed: boolean }) => [(s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }];

/** iOS zeigt auf den Zifferntastaturen kein Minus. */
const numberKeyboard = (signed: boolean, integer: boolean): KeyboardTypeOptions =>
  signed ? (Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'numeric') : integer ? 'number-pad' : 'decimal-pad';

export function PluginField(p: FieldProps) {
  const { t: tr, locale } = useI18n();
  const { field: f, value, onChange, error, testID } = p;
  const name = pluginText(f.label, locale);
  const label = p.required ? `${name} (${tr('pluginBlocks.required')})` : name;
  const help = f.help && pluginText(f.help, locale);
  const kind: FormKind = f.kind;

  if (kind === 'date')
    return <DateField testID={testID} label={label} value={value} onChange={onChange} help={help} error={error} clearLabel={p.required ? undefined : tr('pluginBlocks.clear')} />;
  if (kind === 'boolean' || kind === 'select') {
    const options = kind === 'boolean' ? ['true', 'false'].map((v) => ({ value: v, label: tr(v === 'true' ? 'pluginBlocks.yes' : 'pluginBlocks.no') })) : f.options!.map((o) => ({ value: o.value, label: pluginText(o.label, locale) }));
    return <ChoiceField label={label} help={help} error={error} value={value} onChange={onChange} required={p.required} options={options} testID={testID} />;
  }
  if (kind === 'member') return <MemberField label={label} help={help} error={error} value={value} onChange={onChange} members={p.members} testID={testID} />;
  return (
    <TextField
      testID={testID}
      errorTestID={`${testID}-error`}
      label={label}
      help={help}
      error={error}
      value={value}
      onChangeText={onChange}
      multiline={kind === 'multiline'}
      keyboardType={kind === 'number' ? numberKeyboard(p.signed, p.integer) : undefined}
      {...({ 'aria-required': p.required || undefined } as object)}
    />
  );
}

/** Beschriftung, Inhalt, Hilfe oder Fehler; der Inhalt bekommt die ID der Zeile darunter (`aria-describedby`). */
function Labelled({ label, help, error, testID, children }: { label: string; help?: string; error: string | null; testID: string; children: (noteId: string | undefined) => ReactNode }) {
  const t = useTheme();
  const id = useId();
  const note = error || help;
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{label}</Text>
      {children(note ? id : undefined)}
      {note ? (
        <Text nativeID={id} testID={error ? `${testID}-error` : undefined} style={{ fontSize: FS.sm, color: error ? t.danger : t.muted }}>
          {note}
        </Text>
      ) : null}
    </View>
  );
}

/** So viele Möglichkeiten stehen offen nebeneinander, mehr klappt ein Feld auf. */
const OPEN_CHOICES = 6;

function ChoiceField({
  label, help, error, value, onChange, required, options, testID,
}: {
  label: string;
  help?: string;
  error: string | null;
  value: string;
  onChange: (v: string) => void;
  required: boolean;
  options: { value: string; label: string }[];
  testID: string;
}) {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr } = useI18n();
  const [open, setOpen] = useState(false);
  const collapsed = options.length > OPEN_CHOICES;
  // Ohne diese Wahl käme man von einer freiwilligen Antwort nicht mehr weg
  const shown = required ? options : [{ value: '', label: tr('pluginBlocks.none') }, ...options];
  const current = shown.find((o) => o.value === value);
  const Chevron = open ? ChevronUp : ChevronDown;
  const box = useRef<View>(null);
  const pick = (v: string) => {
    onChange(v);
    // Mit der Liste verschwände auch der Fokus
    if (collapsed) focusWithin(box.current);
    setOpen(false);
  };
  // Tastatur im Web wie bei Optionsfeldern üblich: ein Halt je Gruppe, Pfeile wechseln, Leertaste wählt. In der Klappliste
  // bewegen die Pfeile nur, sonst schlösse der erste Druck sie wieder. react-native-web kennt hier nur die Eingabetaste
  const onKeyDown = (e: { key: string; target: unknown; currentTarget: unknown; preventDefault: () => void }) => {
    const items = Array.from((e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="radio"]'));
    const at = items.indexOf(e.target as HTMLElement);
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (at < 0 || (!step && e.key !== ' ')) return;
    e.preventDefault();
    const next = (at + (step ?? 0) + items.length) % items.length;
    items[next].focus();
    if (!step || !collapsed) pick(shown[next].value);
  };
  const stop = Math.max(0, shown.findIndex((o) => o.value === value));
  const group = (noteId: string | undefined) => (
    <View
      {...((Platform.OS === 'web' ? { onKeyDown } : {}) as object)}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      {...({ 'aria-describedby': noteId, 'aria-invalid': error ? true : undefined, 'aria-required': required || undefined } as object)}
      style={collapsed ? { borderTopWidth: 1, borderColor: t.divider } : { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
    >
      {shown.map((o, i) => {
        const on = o.value === value;
        // „Keine Angabe“ ist keine Antwort und bekommt nicht die Vereinsfarbe
        const look = choiceLook(t, on, calm || !o.value);
        const ink = collapsed ? t.text : look.ink;
        return (
          <Pressable
            key={o.value}
            testID={`${testID}-${o.value || 'none'}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            aria-checked={on}
            // Nur im Web: Android machte aus -1 „nicht fokussierbar“
            tabIndex={Platform.OS === 'web' ? (i === stop ? 0 : -1) : undefined}
            onPress={() => pick(o.value)}
            style={(s) => [
              { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' },
              collapsed ? { borderBottomWidth: 1, borderColor: t.divider } : [{ paddingHorizontal: 14, paddingVertical: 8, borderWidth: 1, borderRadius: CARD_RADIUS }, look.box, error && !on ? { borderColor: t.danger } : null],
              pressed(t)(s),
            ]}
          >
            <Text style={{ flexShrink: 1, flexGrow: collapsed ? 1 : 0, fontSize: FS.md, fontWeight: on ? '700' : '400', color: ink }}>{o.label}</Text>
            {on ? <Check size={16} color={ink} strokeWidth={3} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
  return (
    <Labelled label={label} help={help} error={error} testID={testID}>
      {(noteId) =>
        !collapsed ? (
          group(noteId)
        ) : (
          <View ref={box}>
            <Pressable
              testID={testID}
              accessibilityRole="button"
              accessibilityLabel={`${label}: ${current?.label ?? tr('pluginBlocks.pick')}`}
              accessibilityState={{ expanded: open }}
              aria-expanded={open}
              {...({ 'aria-describedby': noteId } as object)}
              onPress={() => setOpen((o) => !o)}
              style={(s) => [
                { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderWidth: 1, borderRadius: CARD_RADIUS, backgroundColor: t.surface },
                { borderColor: error ? t.danger : open ? markInk(t) : t.dark ? t.surface : t.border },
                pressed(t)(s),
              ]}
            >
              <Text style={{ flex: 1, fontSize: FS.md, color: value ? t.text : t.muted }}>{current?.label ?? tr('pluginBlocks.pick')}</Text>
              <Chevron size={18} color={t.muted} strokeWidth={2.2} />
            </Pressable>
            {open ? group(noteId) : null}
          </View>
        )
      }
    </Labelled>
  );
}

function MemberField({ label, help, error, value, onChange, members, testID }: { label: string; help?: string; error: string | null; value: string; onChange: (v: string) => void; members: MemberLookup; testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ q: string; people: { id: string; name: string }[] } | null>(null);
  const [name, setName] = useState<string | null>(null);
  // Suche und gewählte Person ersetzen einander: Der Fokus geht mit
  const box = useRef<View>(null);
  const moved = useRef(false);
  const change = (v: string) => {
    moved.current = true;
    onChange(v);
  };
  useEffect(() => {
    if (moved.current) focusWithin(box.current);
    moved.current = false;
  }, [value]);

  useEffect(() => {
    let stale = false;
    setName(null);
    if (value) void members.names([value]).then((m) => !stale && setName(m.get(value) ?? tr('pluginBlocks.table.unknownMember')));
    return () => {
      stale = true;
    };
  }, [value, members, tr]);
  useEffect(() => {
    const term = q.trim();
    if (!term) return setFound(null);
    let stale = false;
    const id = setTimeout(() => void members.search(term).then((people) => !stale && setFound({ q: term, people })), 150);
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [q, members]);

  if (value)
    return (
      <Labelled label={label} help={help} error={error} testID={testID}>
        {() => (
          <View ref={box} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48, paddingLeft: 14, borderWidth: 1, borderRadius: INPUT_RADIUS, borderColor: error ? t.danger : t.border, backgroundColor: t.surface }}>
            <Text testID={`${testID}-selected`} accessibilityLabel={tr('pluginBlocks.member.selected', { name: name ?? '' })} style={{ flex: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>
              {name ?? tr('common.loading')}
            </Text>
            <IconButton testID={`${testID}-remove`} icon={X} size={18} label={tr('pluginBlocks.member.remove', { name: name ?? '' })} onPress={() => change('')} />
          </View>
        )}
      </Labelled>
    );
  return (
    <View ref={box} style={{ gap: 4 }}>
      <TextField testID={testID} errorTestID={`${testID}-error`} label={label} help={help} error={error} value={q} onChangeText={setQ} placeholder={tr('pluginBlocks.member.search')} autoCorrect={false} />
      <Text accessibilityLiveRegion="polite" testID={`${testID}-status`} style={{ fontSize: FS.sm, color: t.muted, display: found ? 'flex' : 'none' }}>
        {found ? (found.people.length ? tr('pluginBlocks.member.results', { count: found.people.length }) : tr('pluginBlocks.member.empty')) : ''}
      </Text>
      {found?.people.map((m) => (
        <Pressable
          key={m.id}
          testID={`${testID}-${m.id}`}
          accessibilityRole="button"
          onPress={() => {
            setQ('');
            change(m.id);
          }}
          style={(s) => [{ minHeight: 44, justifyContent: 'center', borderBottomWidth: 1, borderColor: t.divider }, pressed(t)(s)]}
        >
          <Text style={{ fontSize: FS.md, color: t.text }}>{m.name}</Text>
        </Pressable>
      ))}
    </View>
  );
}
