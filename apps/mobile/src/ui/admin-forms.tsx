/**
 * Gemeinsame Formular-Bausteine der Verwaltung: Speicherleiste am unteren Rand, eine Gruppenauswahl mit Suche, Anlegen
 * erst auf Knopfdruck und der Schalter für ein ausgeschaltetes Modul direkt auf seiner Seite.
 */
import { cap, matchesWords, type ModuleKey, sameValue } from '@clubforge/core';
import { type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, View } from 'react-native';

import { useClubConfig, useModules } from '../club-config';
import { useTerms } from '../clubs/branding';
import { useI18n } from '../i18n';
import { type AdminAction, Hint } from './admin';
import { useLeaveGuard } from './back';
import { FS } from './fonts';
import { Check, ChevronDown, ChevronRight, ChevronUp, type IconType, Plus, X } from './icons';
import { Button, CONTROL_TEXT_MAX, IconButton, ScreenFooter, SwitchRow, Text, TextField, useTextScale } from './kit';
import { Panel } from './profile-kit';
import { CARD_RADIUS, focusRing, useTheme } from './theme';

/**
 * Entwurf über einem gespeicherten Wert: Ohne eigene Änderung gilt der gespeicherte, auch wenn er sich gerade erst durch
 * den Sync ändert. `reset` nach dem Speichern und beim Verwerfen.
 */
export function useDraft<T>(saved: T): { value: T; set: (v: T | ((cur: T) => T)) => void; dirty: boolean; reset: () => void } {
  const [draft, setDraft] = useState<{ v: T } | null>(null);
  return {
    value: draft ? draft.v : saved,
    set: (v) => setDraft((d) => ({ v: typeof v === 'function' ? (v as (cur: T) => T)(d ? d.v : saved) : v })),
    dirty: !!draft && !sameValue(draft.v, saved),
    reset: () => setDraft(null),
  };
}

/** Fester Fuß der Seite, bei großer Schrift am Ende des Inhalts (`DetailScreen`). Je Seite höchstens einer. */
export function StickyFooter({ children }: { children: ReactNode }) {
  const setFooter = useContext(ScreenFooter);
  // Ohne Abhängigkeiten: Der Inhalt wechselt mit jeder Eingabe; der Rahmen zeichnet diese Komponente dabei nicht neu
  useEffect(() => setFooter?.(children));
  useEffect(() => (setFooter ? () => setFooter(null) : undefined), [setFooter]);
  return setFooter ? null : <>{children}</>;
}

const bar = { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 } as const;

/**
 * Speichern bleibt sichtbar: sagt, ob etwas offen ist, und sperrt beide Knöpfe, solange nichts geändert ist. Wer die Seite
 * mit offenen Änderungen verlässt, wird gefragt.
 */
export function UnsavedBar({ dirty, busy, invalid, onSave, onDiscard, testID }: { dirty: boolean; busy: boolean; invalid?: boolean; onSave: () => void; onDiscard: () => void; testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  useLeaveGuard(dirty);
  return (
    <StickyFooter>
      <View style={bar}>
        <Text testID={`${testID}-state`} accessibilityLiveRegion="polite" style={{ flexGrow: 1, flexShrink: 1, fontSize: FS.md, fontWeight: dirty ? '700' : '400', color: dirty ? t.text : t.muted }}>
          {tr(dirty ? 'admin.form.unsaved' : 'admin.form.allSaved')}
        </Text>
        <View style={{ flexDirection: 'row', gap: 10, marginLeft: 'auto' }}>
          <Button testID={`${testID}-discard`} kind="ghost" label={tr('admin.form.discard')} disabled={!dirty || busy} onPress={onDiscard} />
          <Button testID={testID} label={tr('common.save')} disabled={!dirty || busy || invalid} onPress={onSave} />
        </View>
      </View>
    </StickyFooter>
  );
}

/** Fuß für eine Auswahl aus einer Liste: links, was gewählt ist, rechts, was damit geschehen soll. */
export function SelectionBar({ text, children, testID }: { text: string; children: ReactNode; testID: string }) {
  const t = useTheme();
  return (
    <StickyFooter>
      <View testID={testID} style={bar}>
        <Text accessibilityLiveRegion="polite" style={{ flexGrow: 1, flexShrink: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>{text}</Text>
        {children}
      </View>
    </StickyFooter>
  );
}

/** Nur das Kästchen, für Zeilen, die selbst die Rolle tragen. */
export function CheckFace({ checked, disabled, round }: { checked: boolean; disabled?: boolean; round?: boolean }) {
  const t = useTheme();
  // Wahl in einem Formular: dunkel gefüllt wie `choiceLook`, Grün bleibt „an“ und „dabei“
  const on = { bg: t.text, fg: t.bg };
  return (
    <View style={{ width: 24, height: 24, borderRadius: round ? 12 : 5, borderWidth: 2, alignItems: 'center', justifyContent: 'center', borderColor: checked ? on.bg : t.muted, backgroundColor: checked ? on.bg : 'transparent', opacity: disabled ? 0.4 : 1 }}>
      {checked ? <Check size={16} color={on.fg} strokeWidth={3} /> : null}
    </View>
  );
}

/** Ankreuzbare Zeile; die ganze Zeile trifft. */
export function CheckRow({ label, sub, dot, leading, checked, onChange, disabled, single, testID }: {
  label: string;
  sub?: string;
  /** Gruppenfarbe; leer zeigt einen neutralen Punkt */
  dot?: string | null;
  /** Bild vor dem Namen statt des Farbpunkts */
  leading?: ReactNode;
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  /** Nur eine Wahl möglich: Screenreader hören ein Optionsfeld */
  single?: boolean;
  testID?: string;
}) {
  const t = useTheme();
  // react-native-web löst die Leertaste nur bei der Rolle „button“ aus (wie `Switch`)
  const keys = Platform.OS === 'web' ? { onKeyDown: (e: { key: string; preventDefault: () => void }) => e.key === ' ' && !disabled && (e.preventDefault(), onChange(!checked)) } : {};
  return (
    <Pressable
      testID={testID}
      role={single ? 'radio' : 'checkbox'}
      aria-checked={checked}
      aria-disabled={!!disabled}
      accessibilityLabel={sub ? `${label}, ${sub}` : label}
      disabled={disabled}
      onPress={() => onChange(!checked)}
      {...(keys as object)}
      style={(s) => [
        { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 8, paddingHorizontal: 14, opacity: s.pressed ? 0.8 : 1 },
        (s as { focused?: boolean }).focused ? focusRing(t) : null,
      ]}
    >
      <CheckFace checked={checked} disabled={disabled} round={single} />
      {leading}
      {dot === undefined ? null : <View style={{ width: 10, height: 10, borderRadius: 2, backgroundColor: dot && /^#[0-9a-f]{6}$/i.test(dot) ? dot : t.muted }} />}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontSize: FS.md, color: disabled ? t.muted : t.text }}>{label}</Text>
        {sub ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{sub}</Text> : null}
      </View>
    </Pressable>
  );
}

export interface PickItem {
  id: string;
  name: string;
  color?: string | null;
  sub?: string;
}

// ab so vielen Einträgen lohnt ein Suchfeld und die Liste scrollt in sich
const SEARCH_FROM = 8;

/**
 * Gruppen auswählen: suchen und ankreuzen. Auch für andere Listen (Abteilungen), dann mit eigenem `label`. Zeilen tragen
 * `${itemTestID}-<id>`.
 */
export function GroupPicker({ groups, value, onChange, single, max, label, testID, itemTestID, none }: {
  groups: PickItem[];
  value: string[];
  onChange: (ids: string[]) => void;
  single?: boolean;
  max?: number;
  label?: string;
  testID: string;
  itemTestID: string;
  /** Text der Zusammenfassung, wenn nichts gewählt ist */
  none?: string;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const big = useTextScale() >= 1.5;
  const [q, setQ] = useState('');
  const shown = groups.filter((r) => matchesWords(`${r.name} ${r.sub ?? ''}`, q));
  const picked = groups.filter((r) => value.includes(r.id));
  const full = !single && max !== undefined && value.length >= max;
  const flip = (id: string) => onChange(single ? (value.includes(id) ? [] : [id]) : value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const long = groups.length > SEARCH_FROM;
  return (
    <View testID={testID} style={{ gap: 8 }}>
      {long ? (
        <TextField testID={`${testID}-search`} label={label ?? tr('admin.form.searchGroups', { groups: cap(g.other) })} value={q} onChangeText={setQ} placeholder={tr('admin.form.searchPlaceholder')} autoCapitalize="none" autoCorrect={false} />
      ) : label ? (
        <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{label}</Text>
      ) : null}
      <View style={{ borderWidth: 1, borderColor: t.border, borderRadius: CARD_RADIUS, overflow: 'hidden', backgroundColor: t.surface }}>
        <ScrollView style={{ maxHeight: long && !big ? 296 : undefined }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
          {shown.map((r, i) => {
            const on = value.includes(r.id);
            return (
              <View key={r.id} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: t.divider }}>
                <CheckRow testID={`${itemTestID}-${r.id}`} label={r.name} sub={r.sub} dot={r.color} checked={on} single={single} disabled={!on && full} onChange={() => flip(r.id)} />
              </View>
            );
          })}
          {shown.length ? null : <View style={{ padding: 14 }}><Hint>{tr('admin.form.noHits')}</Hint></View>}
        </ScrollView>
      </View>
      <Text testID={`${testID}-picked`} accessibilityLiveRegion="polite" style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>
        {picked.length ? tr('admin.form.picked', { names: picked.map((r) => r.name).join(', ') }) : (none ?? tr('admin.form.nonePicked'))}
        {full ? ` ${tr('admin.form.max', { count: max })}` : ''}
      </Text>
    </View>
  );
}

/** Anlegen erst auf Knopfdruck: zu ist nur der ruhige Knopf da, offen das Formular; das X schließt es. */
export function AddPanel({ label, title, open, onOpen, testID, children }: { label: string; title?: string; open: boolean; onOpen: (v: boolean) => void; testID: string; children: ReactNode }) {
  if (!open)
    return (
      <View style={{ alignSelf: 'flex-start' }}>
        <Button testID={testID} kind="secondary" icon={Plus} label={label} onPress={() => onOpen(true)} />
      </View>
    );
  return (
    <ClosablePanel testID={`${testID}-panel`} closeID={`${testID}-cancel`} title={title ?? label} onClose={() => onOpen(false)}>
      {children}
    </ClosablePanel>
  );
}

/** Formular in der Seite mit Überschrift und X. */
export function ClosablePanel({ title, onClose, testID, closeID, children }: { title: string; onClose: () => void; testID?: string; closeID?: string; children: ReactNode }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <Panel testID={testID}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: -6, marginRight: -8 }}>
        <Text accessibilityRole="header" style={{ flex: 1, minWidth: 0, fontSize: FS.lg, fontWeight: '700', color: t.text }}>{title}</Text>
        <IconButton testID={closeID} icon={X} label={tr('admin.structure.close')} onPress={onClose} />
      </View>
      {children}
    </Panel>
  );
}

/** Seite eines ausgeschalteten Moduls: Der Schalter sitzt hier, nicht erst unter „Module“. `onDone` lädt nach. */
export function ModuleOff({ module, text, action, testID, onDone }: { module: ModuleKey; text: string; action: AdminAction; testID?: string; onDone?: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const on = useModules();
  const save = (v: boolean) => void action.save('modules', { ...cfg.modules, [module]: v }, tr(v ? 'admin.enabledDone' : 'admin.disabledDone')).then((ok) => ok && onDone?.());
  return (
    <Panel testID={testID} dashed>
      <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23 }}>{text}</Text>
      <SwitchRow testID={`module-on-${module}`} label={tr('admin.form.moduleOn', { name: tr(`admin.modules.item.${module}.label`) })} value={on[module]} disabled={action.busy} onChange={save} />
    </Panel>
  );
}

/**
 * Ein Thema als Zeile: Name und Kurzfassung, die ganze Zeile klappt es auf. `trailing` (ein Schalter) bleibt ein eigenes
 * Ziel daneben. `leads`: Der Tipp führt weiter, statt aufzuklappen (Pfeil nach rechts).
 */
export function Topic({ title, sub, open, onToggle, testID, toggleID = testID && `${testID}-toggle`, subID = testID && `${testID}-sub`, children, leads, arrow, leading, trailing }: { title: string; sub?: string; open: boolean; onToggle: () => void; testID?: string; toggleID?: string; subID?: string; children?: ReactNode; leads?: boolean; /** statt des Pfeils, solange zu */ arrow?: IconType; leading?: ReactNode; trailing?: ReactNode }) {
  const t = useTheme();
  const Arrow = leads ? ChevronRight : open ? ChevronUp : (arrow ?? ChevronDown);
  const face = (
    <>
      {leading}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{title}</Text>
        {sub ? <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} testID={subID} style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{sub}</Text> : null}
      </View>
    </>
  );
  const box = { flex: 1, minWidth: 0, minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 14 } as const;
  return (
    <View testID={testID}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingRight: trailing ? 14 : 0 }}>
        {children === undefined && !leads ? (
          <View style={box}>{face}</View>
        ) : (
          <Pressable
            testID={toggleID}
            accessibilityRole="button"
            accessibilityLabel={sub ? `${title}, ${sub}` : title}
            accessibilityState={leads ? undefined : { expanded: open }}
            aria-expanded={leads ? undefined : open}
            onPress={onToggle}
            style={(s) => [box, { opacity: s.pressed ? 0.8 : 1 }, (s as { focused?: boolean }).focused ? focusRing(t) : null]}
          >
            {face}
            <Arrow size={18} color={t.muted} strokeWidth={2.2} />
          </Pressable>
        )}
        {trailing}
      </View>
      {open && children ? <View style={{ paddingHorizontal: 14, paddingTop: 4, paddingBottom: 16, gap: 14 }}>{children}</View> : null}
    </View>
  );
}

/**
 * Schalter und Auswahlen, die sofort gelten: zeigt die Wahl gleich an und schickt sie der Reihe nach, damit schnelles
 * Tippen nichts verschluckt. Scheitert es, gilt wieder der gespeicherte Stand.
 */
export function useInstant<T>(saved: T, send: (v: T) => Promise<boolean>): [T, (change: (cur: T) => T) => void] {
  const [shown, setShown] = useState<{ v: T } | null>(null);
  const latest = useRef<{ v: T } | null>(null);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const change = (f: (cur: T) => T) => {
    const next = { v: f(latest.current ? latest.current.v : saved) };
    latest.current = next;
    setShown(next);
    const done = (ok: boolean) => {
      if (ok && latest.current !== next) return;
      latest.current = null;
      setShown(null);
    };
    // Was nach einem Fehler noch wartet, baute auf dem gescheiterten Stand auf
    chain.current = chain.current.then(() => (latest.current ? send(next.v).then(done) : undefined));
  };
  return [shown ? shown.v : saved, change];
}
