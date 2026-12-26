/** Datum und Uhrzeit im Web: echte `<input type="date|time">` mit der Auswahl des Browsers, in den Farben des Themas. */
import { dateLocale, fmtDateValue, fmtTimeValue } from '@clubforge/core';
import { useState } from 'react';

import { useBranding } from '../clubs/branding';
import { READABLE_SCALE, useDisplay } from '../display';
import { useI18n } from '../i18n';
import { type DateFieldProps, FieldFrame, type TimeFieldProps } from './date-field-frame';
import { FAMILY, FS, resolveFont, useFaces } from './fonts';
import { browserTextScale } from './kit';
import { INPUT_RADIUS, markInk, useTheme } from './theme';

export type { DateFieldProps, TimeFieldProps };

function Input({ type, p, min, max, describedBy }: { type: 'date' | 'time'; p: TimeFieldProps; min?: string; max?: string; describedBy: string }) {
  const t = useTheme();
  const { locale } = useI18n();
  const [focused, setFocused] = useState(false);
  // Das rohe <input> geht nicht über Text/TextInput aus kit: Schrift des Vereins und „Gut lesbar“ hier selbst auflösen
  const { font, customFont } = useBranding();
  const { readable } = useDisplay().prefs;
  const faces = useFaces(readable ? 'readable' : font, customFont);
  // Uhrzeiten groß in der Titel-Schrift (Entwurf „Startblock“), Tage in der Textschrift
  const face = resolveFont({ fontFamily: type === 'time' ? FAMILY.display : FAMILY.regular, fontSize: type === 'time' ? FS.xl : FS.md }, faces, (readable ? READABLE_SCALE : 1) * browserTextScale(), false);
  return (
    <input
      type={type}
      lang={locale}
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
        borderRadius: INPUT_RADIUS,
        borderWidth: 1,
        borderStyle: 'solid',
        // wie TextField: im Dunkeln ohne sichtbaren Rahmen, Fokus im Akzent
        borderColor: p.error ? t.danger : focused ? markInk(t) : t.border,
        backgroundColor: t.surface,
        color: t.text,
        paddingLeft: 14,
        paddingRight: 14,
        fontSize: face?.fontSize,
        fontFamily: face?.fontFamily,
        fontVariantNumeric: 'tabular-nums',
        // sonst zeichnet Chrome Symbol und Auswahl hell auf dunklem Thema
        colorScheme: t.dark ? 'dark' : 'light',
        outline: focused ? `2px solid ${markInk(t)}` : 'none',
        outlineOffset: 2,
      }}
    />
  );
}

export function DateField(p: DateFieldProps) {
  const { t: tr, locale } = useI18n();
  return (
    <FieldFrame p={p} shown={fmtDateValue(p.value, dateLocale(locale))} empty={tr('calendar.noDate')}>
      {(id) => <Input type="date" p={p} min={p.min} max={p.max} describedBy={id} />}
    </FieldFrame>
  );
}

export function TimeField(p: TimeFieldProps) {
  const { t: tr, locale } = useI18n();
  return (
    <FieldFrame p={p} shown={fmtTimeValue(p.value, dateLocale(locale))} empty={tr('calendar.noTime')}>
      {(id) => <Input type="time" p={p} describedBy={id} />}
    </FieldFrame>
  );
}
