/**
 * Verwaltung › Verein (SPEC-plattform § 4.2): Name, Farben, Logos und Begriffe. Farben prüft der Server auf das Format;
 * zu helle oder zu dunkle Töne gleicht die App für lesbaren Text selbst aus (Hinweis unten). Logos nur im Web.
 */
import { type Brand, type Gender, TERM_KEYS, TERM_LABEL, type TermKey, type TermValue, contrast, groupTerms, isColor, isTermWord } from '@clubforge/core';
import { createElement, useEffect, useState } from 'react';
import { Image, Platform, View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useBranding } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction, useUpload } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Card, Section, Segmented, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const COLOR_KEYS = ['primary', 'dark', 'accent', 'signal'] as const;
const LOGO_KEYS = ['logo', 'logo_light', 'favicon'] as const;

export default function AdminClub() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const terms = useAllTerms();
  const branding = useBranding();
  const a = useAdminAction();
  const upload = useUpload();
  const { auth } = useSession();
  const [brand, setBrand] = useState<Brand>({});
  const [draft, setDraft] = useState<Record<TermKey, TermValue> | null>(null);

  // Werte aus dem Sync übernehmen, sobald sie da sind (danach bearbeitet die Person ihren Stand)
  useEffect(() => setBrand(cfg.brand ?? {}), [cfg.brand]);
  useEffect(() => {
    if (draft) return;
    setDraft(Object.fromEntries(TERM_KEYS.map((k) => [k, { one: terms[k].one, other: terms[k].other, gender: terms[k].gender }])) as Record<TermKey, TermValue>);
  }, [terms, draft]);

  const setColor = (k: keyof Brand, v: string) => setBrand((b) => ({ ...b, [k]: v.trim() || undefined }));
  const badColor = COLOR_KEYS.find((c) => brand[c] && !isColor(brand[c] as string));
  const saveBrand = () => {
    const clean = Object.fromEntries(Object.entries(brand).filter(([, v]) => typeof v === 'string' && v.trim()));
    void a.save('brand', clean, tr('admin.club.brandSaved'));
  };
  const onFile = async (key: 'logo' | 'logo_light' | 'favicon', file: File | undefined) => {
    if (!file) return;
    const r = await a.wrap(() => upload('/api/v1/admin/assets', file, file.type));
    if (r && (await a.save('brand', { ...brand, [key]: r.sha256 }, tr('admin.club.logoSaved')))) setBrand((b) => ({ ...b, [key]: r.sha256 }));
  };

  const termsValid = !!draft && TERM_KEYS.every((k) => isTermWord(draft[k].one) && isTermWord(draft[k].other));
  const setTerm = (k: TermKey, patch: Partial<TermValue>) => setDraft((d) => (d ? { ...d, [k]: { ...d[k], ...patch } } : d));

  return (
    <AdminPage testID="admin-club" title={tr('admin.club.title')} subtitle={tr('admin.club.subtitle')} action={a}>
      <Section title={tr('admin.club.colors')} testID="brand-form">
        <TextField testID="brand-name" label={tr('admin.club.clubName')} value={brand.name ?? ''} placeholder={branding.name} onChangeText={(v) => setBrand((b) => ({ ...b, name: v || undefined }))} maxLength={80} />
        <TextField testID="brand-short" label={tr('admin.club.short')} help={tr('admin.club.shortHelp')} value={brand.short_name ?? ''} onChangeText={(v) => setBrand((b) => ({ ...b, short_name: v || undefined }))} maxLength={30} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          {COLOR_KEYS.map((c) => {
            const v = brand[c] ?? '';
            const shown = isColor(v) ? v : (branding.colors.light[c === 'dark' ? 'navy' : c] ?? '#000000');
            const label = tr(`admin.club.color.${c}`);
            return (
              <View key={c} style={{ width: 220, gap: 4 }}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <TextField testID={`brand-${c}`} label={label} help={tr(`admin.club.color.${c}Help`)} value={v} placeholder={shown} onChangeText={(x) => setColor(c, x)} maxLength={7} autoCapitalize="none" />
                  </View>
                  {Platform.OS === 'web' ? (
                    // Farbauswahl des Browsers statt nur Hex-Code tippen; das Feld daneben bleibt für genaue Werte
                    createElement('input', {
                      type: 'color',
                      value: shown.length === 7 ? shown : '#000000',
                      title: tr('admin.club.pick', { label }),
                      'aria-label': tr('admin.club.pick', { label }),
                      'data-testid': `brand-picker-${c}`,
                      onChange: (e: { target: { value: string } }) => setColor(c, e.target.value),
                      style: { width: 44, height: 44, padding: 0, border: `1px solid ${t.border}`, borderRadius: 8, background: 'none', cursor: 'pointer', marginBottom: 26 },
                    })
                  ) : (
                    <View style={{ width: 36, height: 36, borderRadius: 8, backgroundColor: shown, borderWidth: 1, borderColor: t.border, marginBottom: 26 }} />
                  )}
                </View>
              </View>
            );
          })}
        </View>
        {badColor ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{tr('admin.club.badColor', { label: tr(`admin.club.color.${badColor}`) })}</Text> : null}
        {brand.primary && isColor(brand.primary) && contrast(brand.primary, '#ffffff') < 3 ? (
          <Hint>{tr('admin.club.light')}</Hint>
        ) : null}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button testID="brand-save" label={tr('common.save')} disabled={a.busy || !!badColor} onPress={saveBrand} />
          <Button kind="ghost" label={tr('admin.resetStart')} disabled={a.busy} onPress={() => void a.run('config.unset', { key: 'brand' }, tr('admin.club.brandReset'))} />
        </View>
      </Section>

      <Section title={tr('admin.club.logos')} testID="brand-logos">
        <Hint>{tr('admin.club.logoHint')}</Hint>
        {LOGO_KEYS.map((key) => (
          <Card key={key}>
            <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr(`admin.club.logo.${key}`)}</Text>
            {brand[key] ? (
              <View style={{ alignSelf: 'flex-start', padding: 8, borderRadius: 8, backgroundColor: key === 'logo' ? t.navy : t.surface2 }}>
                <Image source={{ uri: `${auth.apiBase}/api/v1/branding/${brand[key]}` }} style={{ width: 160, height: 48 }} resizeMode="contain" />
              </View>
            ) : (
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.club.noFile')}</Text>
            )}
            {Platform.OS === 'web' ? (
              createElement('input', {
                type: 'file',
                accept: 'image/png,image/jpeg,image/webp,image/svg+xml,image/x-icon',
                'data-testid': `brand-file-${key}`,
                onChange: (e: { target: { files?: FileList | null } }) => void onFile(key, e.target.files?.[0]),
              })
            ) : (
              <Hint>{tr('admin.uploadWeb')}</Hint>
            )}
          </Card>
        ))}
      </Section>

      <Section title={tr('admin.club.terms')} testID="terms-form">
        <Hint>{tr('admin.club.termsHint')}</Hint>
        {draft
          ? TERM_KEYS.map((k) => {
              // Vorschau bleibt deutsch: das Geschlecht steuert die deutschen Beugungen, nicht die Oberflächensprache.
              const g = groupTerms(draft[k].one || TERM_LABEL[k], draft[k].other || TERM_LABEL[k], draft[k].gender);
              return (
                <Card key={k} testID={`term-${k}`}>
                  <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr(`admin.term.${k}`, undefined, TERM_LABEL[k])}</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                    <View style={{ width: 200 }}>
                      <TextField testID={`term-${k}-one`} label={tr('admin.club.one')} value={draft[k].one} onChangeText={(v) => setTerm(k, { one: v })} maxLength={40} />
                    </View>
                    <View style={{ width: 200 }}>
                      <TextField testID={`term-${k}-other`} label={tr('admin.club.other')} value={draft[k].other} onChangeText={(v) => setTerm(k, { other: v })} maxLength={40} />
                    </View>
                  </View>
                  <Segmented
                    value={draft[k].gender}
                    onChange={(v: Gender) => setTerm(k, { gender: v })}
                    options={[
                      { key: 'm', label: tr('admin.club.gender.m'), testID: `term-${k}-gender-m` },
                      { key: 'f', label: tr('admin.club.gender.f'), testID: `term-${k}-gender-f` },
                      { key: 'n', label: tr('admin.club.gender.n'), testID: `term-${k}-gender-n` },
                    ]}
                  />
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>{`${g.the.nom}, ${g.this.gen}, ${g.in}, ${g.none.nom}`}</Text>
                </Card>
              );
            })
          : null}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button testID="terms-save" label={tr('admin.club.termsSave')} disabled={a.busy || !termsValid} onPress={() => draft && void a.save('terms', draft, tr('admin.club.termsSaved'))} />
          <Button
            testID="terms-reset"
            kind="ghost"
            label={tr('admin.resetStart')}
            disabled={a.busy}
            onPress={() => void a.run('config.unset', { key: 'terms' }, tr('admin.club.termsReset')).then(() => setDraft(null))}
          />
        </View>
      </Section>
    </AdminPage>
  );
}
