/**
 * Datum und Uhrzeit auf dem Handy: ein Feld zeigt den Wert lesbar, ein Tippen öffnet die Auswahl des Systems
 * (Android als Dialog, iOS als Blatt von unten mit „Fertig“). Umgerechnet wird über die lokalen Teile des `Date`, nie über
 * UTC: der Wert ist Wandzeit des Vereins und darf sich auf einem Gerät in anderer Zeitzone nicht verschieben.
 */
import { dateLocale, fmtDateValue, fmtTimeValue } from '@clubforge/core';
import DateTimePicker, { DateTimePickerAndroid, type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { useState } from 'react';
import { Platform, Pressable, View } from 'react-native';

import { useI18n } from '../i18n';
import { type DateFieldProps, FieldFrame, type TimeFieldProps } from './date-field-frame';
import { FAMILY, FS } from './fonts';
import { Button, Text } from './kit';
import { Sheet } from './sheet';
import { CARD_RADIUS, markInk, useTheme } from './theme';

export type { DateFieldProps, TimeFieldProps };

const pad = (n: number) => String(n).padStart(2, '0');

function toDate(mode: 'date' | 'time', value: string): Date {
  const now = new Date();
  if (mode === 'date') {
    const [y, m, d] = value.split('-').map(Number);
    return value ? new Date(y, m - 1, d, 12) : now;
  }
  const [h, mi] = value.split(':').map(Number);
  return value ? new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, mi) : now;
}

const fromDate = (mode: 'date' | 'time', d: Date) =>
  mode === 'date' ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` : `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function Picker({ mode, p, min, max, shown, describedBy }: { mode: 'date' | 'time'; p: TimeFieldProps; min?: string; max?: string; shown: string; describedBy: string }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const limits = { minimumDate: min ? toDate('date', min) : undefined, maximumDate: max ? toDate('date', max) : undefined };
  const pick = (e: DateTimePickerEvent, d?: Date) => {
    if (e.type === 'set' && d) p.onChange(fromDate(mode, d));
  };
  const press = () => {
    if (Platform.OS === 'android') DateTimePickerAndroid.open({ value: toDate(mode, p.value), mode, is24Hour: locale !== 'en', onChange: pick, ...limits });
    else setOpen(true);
  };
  const close = () => setOpen(false);
  return (
    <View style={{ gap: 8 }}>
      <Pressable
        testID={p.testID}
        accessibilityRole="button"
        accessibilityLabel={`${p.label}: ${shown || tr('calendar.notSet')}`}
        accessibilityHint={tr('calendar.opensPicker')}
        aria-describedby={describedBy}
        onPress={press}
        style={{ minHeight: 48, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: p.error ? t.danger : open ? markInk(t) : t.border, backgroundColor: t.surface, paddingHorizontal: 14, justifyContent: 'center' }}
      >
        <Text style={[{ fontSize: FS.md, color: shown ? t.text : t.muted }, mode === 'time' && shown ? { fontFamily: FAMILY.display, fontSize: FS.xl, fontVariant: ['tabular-nums'] } : null]}>{shown || (mode === 'date' ? tr('calendar.chooseDate') : tr('calendar.chooseTime'))}</Text>
      </Pressable>
      {open && Platform.OS === 'ios' ? (
        // Eigene Fläche statt unter dem Feld: Rad und Monatsblatt sind mindestens 320 pt breit, neben einem zweiten Feld
        // standen die Minuten außerhalb des Bildschirms
        <Sheet testID={`${p.testID}-sheet`} onClose={close} title={p.label} dragContent={false} footer={<Button testID={`${p.testID}-done`} label={tr('common.done')} onPress={close} />}>
          <DateTimePicker
            value={toDate(mode, p.value)}
            mode={mode}
            display={mode === 'date' ? 'inline' : 'spinner'}
            locale={dateLocale(locale)}
            accentColor={markInk(t)}
            themeVariant={t.dark ? 'dark' : 'light'}
            onChange={(_, d) => d && p.onChange(fromDate(mode, d))}
            style={{ alignSelf: 'center' }}
            {...limits}
          />
        </Sheet>
      ) : null}
    </View>
  );
}

export function DateField(p: DateFieldProps) {
  const { t: tr, locale } = useI18n();
  const shown = fmtDateValue(p.value, dateLocale(locale));
  return (
    <FieldFrame p={p} shown={shown} empty={tr('calendar.noDate')} echo={false}>
      {(id) => <Picker mode="date" p={p} min={p.min} max={p.max} shown={shown} describedBy={id} />}
    </FieldFrame>
  );
}

export function TimeField(p: TimeFieldProps) {
  const { t: tr, locale } = useI18n();
  const shown = fmtTimeValue(p.value, dateLocale(locale));
  return (
    <FieldFrame p={p} shown={shown} empty={tr('calendar.noTime')} echo={false}>
      {(id) => <Picker mode="time" p={p} shown={shown} describedBy={id} />}
    </FieldFrame>
  );
}
