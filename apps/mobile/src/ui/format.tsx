/** Formatieren beim Schreiben: Leiste mit Knöpfen für Nachrichten und lange Texte, dazu das Textfeld für lange Texte. */
import { insertLink, type TextEdit, toggleLines, toggleMark } from '@clubforge/core';
import { useLayoutEffect, useRef } from 'react';
import { Platform, Pressable, type StyleProp, type TextInput as RNTextInput, View, type ViewStyle } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from './fonts';
import { BoldIcon, HeadingIcon, type IconType, ItalicIcon, LinkIcon, ListIcon, QuoteIcon, StrikeIcon } from './icons';
import { Text, TextInput } from './kit';
import { focusRing, INPUT_RADIUS, RADIUS, useTheme } from './theme';

export type Format = (text: string, start: number, end: number) => TextEdit;
export interface FormatDef {
  id: string;
  label: string;
  icon: IconType;
  apply: Format;
}

const BOLD: FormatDef = { id: 'bold', label: 'chat.format.bold', icon: BoldIcon, apply: (x, s, e) => toggleMark(x, s, e, '*') };
const ITALIC: FormatDef = { id: 'italic', label: 'chat.format.italic', icon: ItalicIcon, apply: (x, s, e) => toggleMark(x, s, e, '_') };
const LIST: FormatDef = { id: 'list', label: 'chat.format.list', icon: ListIcon, apply: (x, s, e) => toggleLines(x, s, e, '- ') };
export const CHAT_FORMATS: FormatDef[] = [
  BOLD,
  ITALIC,
  { id: 'strike', label: 'chat.format.strike', icon: StrikeIcon, apply: (x, s, e) => toggleMark(x, s, e, '~') },
  LIST,
  { id: 'quote', label: 'chat.format.quote', icon: QuoteIcon, apply: (x, s, e) => toggleLines(x, s, e, '> ') },
];
/** Überschrift und Link mit eigenem Text gibt es nur in langen Texten (`parseMarkdown`). */
export const LONG_FORMATS: FormatDef[] = [
  BOLD,
  ITALIC,
  { id: 'heading', label: 'chat.format.heading', icon: HeadingIcon, apply: (x, s, e) => toggleLines(x, s, e, '# ') },
  LIST,
  { id: 'link', label: 'chat.format.link', icon: LinkIcon, apply: insertLink },
];

/** Web: Der Klick auf einen Format-Knopf nimmt dem Feld nicht den Fokus, sonst klappte am Handy die Tastatur weg. */
export const KEEP_FOCUS = (Platform.OS === 'web' ? { onMouseDown: (e: MouseEvent) => e.preventDefault() } : {}) as object;

/** Web: setzt den Text wie getippt ein, damit Strg+Z ihn zurücknimmt (ein neuer `value` leert den Verlauf des Felds).
 * `false`, wenn der Browser das nicht kann. */
export function typeText(el: HTMLTextAreaElement, text: string): boolean {
  const old = el.value;
  let from = 0;
  while (from < old.length && old[from] === text[from]) from++;
  let tail = 0;
  while (tail < Math.min(old.length, text.length) - from && old[old.length - 1 - tail] === text[text.length - 1 - tail]) tail++;
  el.focus();
  el.setSelectionRange(from, old.length - tail);
  const typed = text.slice(from, text.length - tail);
  return document.execCommand(typed ? 'insertText' : 'delete', false, typed);
}

export function FormatBar({ formats, onFormat, style }: { formats: FormatDef[]; onFormat: (f: Format) => void; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View testID="format-bar" accessibilityRole="toolbar" accessibilityLabel={tr('chat.format.open')} style={[{ flexDirection: 'row' }, style]}>
      {formats.map((f) => (
        <Pressable
          key={f.id}
          testID={`format-${f.id}`}
          accessibilityRole="button"
          accessibilityLabel={tr(f.label)}
          {...KEEP_FOCUS}
          onPress={() => onFormat(f.apply)}
          style={({ pressed, ...st }) => [
            { width: 44, height: 44, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
            (st as { focused?: boolean }).focused && focusRing(t),
            pressed && { backgroundColor: t.surface2 },
          ]}
        >
          <f.icon size={20} color={t.text} strokeWidth={2} />
        </Pressable>
      ))}
    </View>
  );
}

/** Langer Text mit Formatleiste im selben Rahmen. */
export function FormattedField({ testID, label, help, value, onChangeText, maxLength, minHeight }: { testID: string; label: string; help?: string; value: string; onChangeText: (x: string) => void; maxLength: number; minHeight: number }) {
  const t = useTheme();
  const input = useRef<RNTextInput>(null);
  const selection = useRef({ start: 0, end: 0 }); // nativ; im Web steht sie im Feld selbst
  const next = useRef<{ start: number; end: number } | null>(null);
  const format = (apply: Format) => {
    const el = Platform.OS === 'web' ? (input.current as unknown as HTMLTextAreaElement | null) : null;
    const { start, end } = el ? { start: el.selectionStart, end: el.selectionEnd } : selection.current;
    const e = apply(value, Math.min(start, value.length), Math.min(end, value.length));
    if (e.text === value || e.text.length > maxLength) return;
    next.current = { start: e.start, end: e.end };
    if (!el || !typeText(el, e.text)) onChangeText(e.text);
    input.current?.focus();
  };
  useLayoutEffect(() => {
    const sel = next.current;
    next.current = null;
    if (!sel || !input.current) return;
    if (Platform.OS === 'web') (input.current as unknown as HTMLTextAreaElement).setSelectionRange(sel.start, sel.end);
    else input.current.setSelection(sel.start, sel.end);
  }, [value]);
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{label}</Text>
      <View style={{ borderWidth: 1, borderColor: t.border, borderRadius: INPUT_RADIUS, backgroundColor: t.surface }}>
        <FormatBar formats={LONG_FORMATS} onFormat={format} style={{ borderBottomWidth: 1, borderBottomColor: t.divider, paddingHorizontal: 4 }} />
        <TextInput
          ref={input}
          testID={testID}
          accessibilityLabel={label}
          accessibilityHint={help}
          value={value}
          onChangeText={onChangeText}
          onSelectionChange={(e) => {
            selection.current = e.nativeEvent.selection;
          }}
          multiline
          maxLength={maxLength}
          style={{ minHeight, padding: 12, fontSize: FS.md, lineHeight: 23, color: t.text, textAlignVertical: 'top' }}
        />
      </View>
      {help ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text> : null}
    </View>
  );
}
