/** Datum und Uhrzeit im Web: echte `<input type="date|time">` mit der Auswahl des Browsers, in den Farben des Themas. */
import { fmtDateValue, fmtTimeValue } from '@clubforge/core';
import { useState } from 'react';

import { type DateFieldProps, FieldFrame, type TimeFieldProps } from './date-field-frame';
import { FAMILY, FS } from './fonts';
import { useTheme } from './theme';

export type { DateFieldProps, TimeFieldProps };

function Input({ type, p, min, max, describedBy }: { type: 'date' | 'time'; p: TimeFieldProps; min?: string; max?: string; describedBy: string }) {
  const t = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <input
      type={type}
      lang="de"
      data-testid={p.testID}
      aria-label={p.label}
      aria-describedby={describedBy}
      aria-invalid={p.error ? true : undefined}
      value={p.value}
      min={min}
      max={max}
      onChange={(e) => p.onChange(e.currentTarget.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={{
        boxSizing: 'border-box',
        width: '100%',
        minHeight: 48,
        borderRadius: 10,
        borderWidth: 1.5,
        borderStyle: 'solid',
        borderColor: p.error ? t.danger : focused ? t.primary : t.border,
        backgroundColor: t.surface,
        color: t.text,
        paddingLeft: 14,
        paddingRight: 14,
        fontSize: FS.md,
        fontFamily: FAMILY.regular,
        // sonst zeichnet Chrome Symbol und Auswahl hell auf dunklem Thema
        colorScheme: t.dark ? 'dark' : 'light',
        outline: focused ? `2px solid ${t.dark ? t.accent : t.primary}` : 'none',
        outlineOffset: 2,
      }}
    />
  );
}

export function DateField(p: DateFieldProps) {
  return (
    <FieldFrame p={p} shown={fmtDateValue(p.value)} empty="Kein Datum">
      {(id) => <Input type="date" p={p} min={p.min} max={p.max} describedBy={id} />}
    </FieldFrame>
  );
}

export function TimeField(p: TimeFieldProps) {
  return (
    <FieldFrame p={p} shown={fmtTimeValue(p.value)} empty="Keine Uhrzeit">
      {(id) => <Input type="time" p={p} describedBy={id} />}
    </FieldFrame>
  );
}
