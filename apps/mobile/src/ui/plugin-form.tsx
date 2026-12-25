/**
 * Formular eines Plugins (`ui.form`), ohne Datenbank und Server: Eingaben, Prüfung und Rückmeldung. Die Anbindung steht in
 * `../plugin-data.tsx`. Geprüft wird erst beim Absenden, danach verschwindet jeder Fehler, sobald er behoben ist.
 */
import { fieldInteger, fieldRequired, fieldSigned, formRecord, type FormValues, type PluginCollection, type PluginFormBlock, pluginText, type PluginText, translateMsg } from '@clubforge/core';
import { useContext, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from './fonts';
import { Button, ScreenScroll, Text } from './kit';
import { focusWithin, type MemberLookup, PluginField, PluginFrame } from './plugin-fields';
import { CARD_RADIUS, useTheme } from './theme';

/** `sent`: beim Server angekommen; `saved`: in der Warteschlange; `queued`: ebenso, aber gerade ohne Verbindung */
export type SubmitOutcome = 'sent' | 'saved' | 'queued';

export interface PluginFormViewProps {
  /** Name des Plugins: Vor dem Absenden steht da, wer die Angaben bekommt. */
  pluginName: PluginText;
  block: PluginFormBlock;
  collection: PluginCollection;
  initial?: FormValues;
  /** Hinweis über dem Formular: wiederhergestellter Entwurf oder Ablehnung */
  notice?: { text: string; error?: boolean } | null;
  online: boolean;
  members: MemberLookup;
  onChange?: (values: FormValues) => void;
  /** Das Formular ist nach einer Einsendung oder dem Verwerfen wieder leer. */
  onEmpty?: () => void;
  /** Wirft bei Misserfolg; `errorText` macht daraus den Grund für die Person. */
  onSubmit: (data: Record<string, unknown>, values: FormValues) => Promise<SubmitOutcome>;
  errorText: (e: unknown) => string;
}

export function PluginFormView({ pluginName, block, collection, initial, notice, online, members, onChange, onEmpty, onSubmit, errorText }: PluginFormViewProps) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const scroll = useContext(ScreenScroll);
  const [values, setValues] = useState<FormValues>(initial ?? {});
  const [hint, setHint] = useState(notice ?? null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<SubmitOutcome | null>(null);
  const sending = useRef(false);
  const nodes = useRef<Record<string, View | null>>({});
  const done = useRef<View>(null);
  const restart = useRef(false);

  const result = checked ? formRecord(block, collection, values, locale) : null;
  const errors = result && !result.ok ? result.errors : {};
  const count = Object.keys(errors).length;
  const general = result && !result.ok && result.general ? translateMsg(locale, result.general) : null;
  const blocked = !collection.sync && !online;
  const problem = failure ?? general ?? (count ? tr('pluginBlocks.problems', { count }) : null);

  useEffect(() => {
    if (outcome) focusWithin(done.current, scroll);
  }, [outcome, scroll]);
  // Der gedrückte Knopf ist weg, der Fokus geht ins erste Feld
  useEffect(() => {
    if (restart.current) focusWithin(nodes.current[block.fields[0].field], scroll);
    restart.current = false;
  });

  const update = (next: FormValues) => {
    setValues(next);
    setFailure(null);
    onChange?.(next);
  };
  const reset = () => {
    setHint(null);
    setChecked(false);
    setFailure(null);
    setOutcome(null);
    setValues({});
    onChange?.({});
    onEmpty?.();
    restart.current = true;
  };
  const submit = async () => {
    if (sending.current || blocked) return;
    const r = formRecord(block, collection, values, locale);
    setChecked(true);
    setFailure(null);
    if (!r.ok) {
      const first = Object.keys(r.errors)[0];
      if (first) focusWithin(nodes.current[first], scroll);
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      setOutcome(await onSubmit(r.data, values));
      setHint(null);
    } catch (e) {
      setFailure(tr('pluginBlocks.notSent', { reason: errorText(e) }));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const id = `plugin-form-${block.id}`;
  if (outcome)
    return (
      <PluginFrame testID={id} title={pluginText(block.title, locale)}>
        <View ref={done} style={{ gap: 12, alignItems: 'flex-start' }}>
          <Text testID={`${id}-done`} accessibilityRole="alert" style={{ fontSize: FS.md, color: t.text }}>
            {tr(outcome === 'sent' ? 'pluginBlocks.sent' : outcome === 'saved' ? 'pluginBlocks.saved' : 'pluginBlocks.queued')}
          </Text>
          <Button testID={`${id}-again`} kind="secondary" label={tr('pluginBlocks.another')} onPress={reset} />
        </View>
      </PluginFrame>
    );
  return (
    <PluginFrame testID={id} title={pluginText(block.title, locale)} maxWidth={640}>
      {block.text ? <Text style={{ fontSize: FS.md, color: t.text }}>{pluginText(block.text, locale)}</Text> : null}
      {hint ? (
        <View testID={`${id}-notice`} style={{ gap: 4, alignItems: 'flex-start', borderWidth: 1, borderRadius: CARD_RADIUS, borderColor: hint.error ? t.danger : t.border, paddingHorizontal: 14, paddingTop: 10 }}>
          <Text accessibilityRole={hint.error ? 'alert' : undefined} style={{ fontSize: FS.sm, color: hint.error ? t.danger : t.text }}>
            {hint.text}
          </Text>
          <Button testID={`${id}-discard`} kind="ghost" label={tr('pluginBlocks.discard')} onPress={reset} style={{ marginLeft: -8 }} />
        </View>
      ) : null}
      {block.fields.map((f) => (
        <View key={f.field} ref={(n) => void (nodes.current[f.field] = n)}>
          <PluginField
            field={f}
            testID={`${id}-${f.field}`}
            value={values[f.field] ?? ''}
            onChange={(v) => update({ ...values, [f.field]: v })}
            required={fieldRequired(collection, f.field)}
            signed={fieldSigned(collection, f.field)}
            integer={fieldInteger(collection, f.field)}
            error={errors[f.field] ? translateMsg(locale, errors[f.field]) : null}
            members={members}
          />
        </View>
      ))}
      <View style={{ gap: 8, alignItems: 'flex-start' }}>
        {/* Die Fläche steht immer da: Screenreader melden nur Änderungen in einem Bereich, den sie schon kennen */}
        <View accessibilityLiveRegion="assertive">
          {problem ? (
            <Text testID={`${id}-problem`} style={{ fontSize: FS.sm, fontWeight: '700', color: t.danger }}>
              {problem}
            </Text>
          ) : null}
        </View>
        <Text testID={`${id}-recipient`} style={{ fontSize: FS.sm, color: t.muted }}>
          {tr('pluginBlocks.recipient', { name: pluginText(pluginName, locale) })}
        </Text>
        {blocked ? (
          <Text testID={`${id}-offline`} style={{ fontSize: FS.sm, color: t.muted }}>
            {tr('pluginBlocks.onlineOnly')}
          </Text>
        ) : null}
        <Button testID={`${id}-submit`} label={busy ? tr('pluginBlocks.sending') : block.submit ? pluginText(block.submit, locale) : tr('pluginBlocks.submit')} disabled={busy || blocked} grey={blocked} onPress={() => void submit()} />
      </View>
    </PluginFrame>
  );
}
