/** Textfeld für Markdown mit Knöpfen für fett, Liste und Link, damit niemand die Zeichen kennen muss. */
import { applyMarkdown, type MarkdownMark, type TextRange } from '@clubforge/core';
import { type ComponentProps, useRef, useState } from 'react';
import { Platform, View } from 'react-native';

import { useI18n } from '../i18n';
import { Hint } from './admin';
import { Button, TextField } from './kit';

const MARKS: MarkdownMark[] = ['bold', 'list', 'link'];

export function MarkdownField({ value, onChange, testID, ...field }: Omit<ComponentProps<typeof TextField>, 'value' | 'onChange' | 'onChangeText'> & { value: string; onChange: (v: string) => void; testID: string }) {
  const { t: tr } = useI18n();
  const at = useRef<TextRange>({ start: value.length, end: value.length });
  // Nur bis zur nächsten Bewegung vorgeben, danach führt wieder das Feld selbst
  const [forced, setForced] = useState<TextRange | undefined>();
  // Im Web kennt nur das Feld selbst die Auswahl sicher: Am Handy meldet react-native-web das Ziehen der Griffe nicht
  const el = useRef<HTMLTextAreaElement | null>(null);
  const apply = (mark: MarkdownMark) => {
    const sel = el.current?.isConnected ? { start: el.current.selectionStart, end: el.current.selectionEnd } : at.current;
    const r = applyMarkdown(value, sel, mark, { text: tr('admin.content.markText'), url: 'https://' });
    if (field.maxLength && r.text.length > field.maxLength) return;
    onChange(r.text);
    at.current = r.selection;
    setForced(r.selection);
    el.current?.focus();
  };
  return (
    <View style={{ gap: 10 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {MARKS.map((m) => (
          <Button key={m} testID={`${testID}-${m}`} kind="secondary" label={tr(`admin.content.mark.${m}`)} onPress={() => apply(m)} />
        ))}
      </View>
      <TextField
        {...field}
        testID={testID}
        value={value}
        onChangeText={(v) => (setForced(undefined), onChange(v))}
        selection={forced}
        onSelectionChange={(e) => {
          at.current = e.nativeEvent.selection;
          if (forced) setForced(undefined);
        }}
        onFocus={(e) => {
          if (Platform.OS === 'web') el.current = e.target as unknown as HTMLTextAreaElement;
        }}
        multiline
      />
      <Hint>{tr('admin.content.markdown')}</Hint>
    </View>
  );
}
