/**
 * Verwaltung › Datenschutz und Impressum (SPEC-plattform § 4.2 „Identität“): Anschrift, Kontakt für Datenschutzfragen
 * und Hosting füllen die Platzhalter im Standardtext der öffentlichen Seite /privacy, eigene Adressen ersetzen die
 * Seiten des Servers (Weiterleitung, Manifest `legal`). Die Ergänzung je Sprache steht auf der Seite unter dem
 * Standardtext; einen ganz eigenen Text verlinkt der Verein über die eigene Datenschutz-Adresse. Leere Felder: Startwert
 * der Installation (CF_*), wie bei der Marke.
 */
import { cleanLegal, isHttpsUrl, LEGAL_TEXT_MAX, legalOf, type LegalForm, legalUrlsValid } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Linking, View } from 'react-native';

import { useClubConfig } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction, Warning } from '../../src/ui/admin';
import { UnsavedBar, useDraft } from '../../src/ui/admin-forms';
import { FS } from '../../src/ui/fonts';
import { Button, ConfirmButton, Section, Segmented, Text, TextField } from '../../src/ui/kit';
import { Markdown } from '../../src/ui/markdown';
import { MarkdownField } from '../../src/ui/markdown-field';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

type Lang = 'de' | 'en';
const URL_KEYS = ['privacy_url', 'imprint_url', 'account_deletion_url'] as const;

export default function AdminLegal() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const a = useAdminAction();
  const { auth } = useSession();
  const draft = useDraft<LegalForm>(legalOf(cfg));
  const { value: form, set: setForm } = draft;
  const [lang, setLang] = useState<Lang>('de');
  // Was auf der öffentlichen Seite noch fehlt, weiß nur der Server: Er kennt auch die Startwerte der Installation
  const [missing, setMissing] = useState<string[]>([]);
  const check = useCallback(
    () =>
      auth
        .apiGet<{ legal_missing: string[] }>('/api/v1/admin/setup')
        .then((r) => setMissing(r.legal_missing))
        .catch(() => undefined),
    [auth],
  );
  useEffect(() => void check(), [check]);
  const save = async () => {
    if (!(await a.save('legal', clean, tr('admin.legal.saved')))) return;
    draft.reset();
    await check();
  };

  const set = (patch: Partial<LegalForm>) => setForm((f) => ({ ...f, ...patch }));
  const clean = cleanLegal(form);
  const valid = legalUrlsValid(clean);
  const body = form.privacy_text[lang];
  const panel = { gap: 12, padding: 16, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider } as const;

  return (
    <AdminPage testID="admin-legal" title={tr('admin.home.legal')} subtitle={tr('admin.legal.subtitle')} action={a}>
      {missing.length ? (
        <Warning testID="legal-missing">{tr('admin.legal.missing', { list: missing.map((k) => tr(`admin.legal.${k}`)).join(', ') })}</Warning>
      ) : null}
      <Hint>{tr('admin.legal.startHint')}</Hint>

      <Section title={tr('admin.legal.responsible')} testID="legal-responsible">
        <View style={panel}>
          <TextField
            testID="legal-address"
            label={tr('admin.legal.address')}
            help={tr('admin.legal.addressHelp')}
            value={form.address}
            onChangeText={(v) => set({ address: v })}
            maxLength={300}
            multiline
          />
          <TextField
            testID="legal-contact"
            label={tr('admin.legal.contact')}
            help={tr('admin.legal.contactHelp')}
            value={form.contact}
            onChangeText={(v) => set({ contact: v })}
            maxLength={300}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <TextField
            testID="legal-hosting"
            label={tr('admin.legal.hosting')}
            help={tr('admin.legal.hostingHelp')}
            value={form.hosting}
            onChangeText={(v) => set({ hosting: v })}
            maxLength={300}
          />
        </View>
      </Section>

      <Section title={tr('admin.legal.ownPages')} testID="legal-urls">
        <View style={panel}>
          <Hint>{tr('admin.legal.ownPagesHint')}</Hint>
          {URL_KEYS.map((k) => (
            <TextField
              key={k}
              testID={`legal-${k.replace(/_/g, '-')}`}
              label={tr(`admin.legal.${k}`)}
              value={form[k]}
              onChangeText={(v) => set({ [k]: v })}
              placeholder="https://…"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              inputMode="url"
              maxLength={500}
              error={form[k].trim() && !isHttpsUrl(form[k]) ? tr('admin.content.https') : null}
            />
          ))}
        </View>
      </Section>

      <Section title={tr('admin.legal.text')} testID="legal-text">
        <View style={{ gap: 12 }}>
          <Hint>{tr('admin.legal.textHint')}</Hint>
          <Segmented
            value={lang}
            onChange={setLang}
            options={(['de', 'en'] as const).map((l) => ({ key: l, testID: `legal-text-lang-${l}`, label: tr(`admin.legal.lang.${l}`) }))}
          />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16, alignItems: 'stretch' }}>
            <View style={[panel, { flexGrow: 1, flexShrink: 1, flexBasis: 320, minWidth: 0 }]}>
              <MarkdownField
                key={lang}
                testID="legal-text-body"
                label={tr('admin.content.bodyLabel')}
                value={body}
                onChange={(v) => set({ privacy_text: { ...form.privacy_text, [lang]: v } })}
                maxLength={LEGAL_TEXT_MAX}
                style={{ minHeight: 220, lineHeight: 22 }}
              />
              {lang === 'en' && !body.trim() && form.privacy_text.de.trim() ? <Hint>{tr('admin.legal.enFallback')}</Hint> : null}
            </View>
            <View
              testID="legal-preview"
              accessibilityLabel={tr('admin.content.preview')}
              style={{ flexGrow: 1, flexShrink: 1, flexBasis: 260, minWidth: 0, padding: 16, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider, gap: 8 }}
            >
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.content.preview')}</Text>
              {body.trim() ? <Markdown source={body} /> : <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.legal.noText')}</Text>}
            </View>
          </View>
        </View>
      </Section>

      <UnsavedBar testID="legal-save" dirty={draft.dirty} busy={a.busy} invalid={!valid} onDiscard={draft.reset} onSave={() => void save()} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <ConfirmButton testID="legal-reset" label={tr('admin.resetStart')} confirm={tr('admin.legal.resetConfirm')} disabled={a.busy} onPress={() => void a.run('config.unset', { key: 'legal' }, tr('admin.legal.reset')).then((r) => (r === null ? undefined : (draft.reset(), check())))} />
        <Button testID="legal-open" kind="ghost" label={tr('admin.legal.open')} onPress={() => void Linking.openURL(`${auth.apiBase}/privacy${lang === 'en' ? '?lang=en' : ''}`)} />
      </View>
    </AdminPage>
  );
}
