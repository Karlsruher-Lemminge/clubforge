/**
 * Verwaltung › Verein (SPEC-plattform § 4.2): Name, Farben, Schrift, Farbschema, Logos und Begriffe. Farben prüft der
 * Server auf das Format; zu helle oder zu dunkle Töne gleicht die App für lesbaren Text selbst aus (Hinweis unten).
 * Logos nur im Web. Schrift und Farbschema (SPEC-darstellung § 0) speichert die Marke mit; ohne Wahl gilt der Standard
 * des Produkts, deshalb wird der Standard nicht gesetzt, sondern entfernt.
 */
import {
  type Brand,
  type BrandFont,
  buildTheme,
  type ClubFont,
  COLOR_SCHEMES,
  type ColorScheme,
  contrast,
  CUSTOM_FONT,
  DEFAULT_FONT_SET,
  FONT_SETS,
  type FontSetId,
  fontNames,
  type Gender,
  groupTerms,
  isColor,
  isColorScheme,
  isBrandFont,
  isSchemeDefault,
  isTermWord,
  SCHEME_DEFAULTS,
  type SchemeDefault,
  TERM_KEYS,
  TERM_LABEL,
  type TermKey,
  type TermValue,
  type Theme,
  type ThemeColors,
} from '@clubforge/core';
import { createElement, useEffect, useMemo, useRef, useState } from 'react';
import { Image, Platform, Pressable, View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useBranding } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, SaveBar, TableHead, useAdminAction, useAdminWide, useUpload } from '../../src/ui/admin';
import { FS, useFaces } from '../../src/ui/fonts';
import { Check } from '../../src/ui/icons';
import { Button, Section, Segmented, Tag, Text, TextField } from '../../src/ui/kit';
import { accentText, ACTION_RADIUS, CARD_RADIUS, focusRing, FONT, RADIUS, useTheme } from '../../src/ui/theme';

const COLOR_KEYS = ['primary', 'dark', 'accent', 'signal'] as const;
const LOGO_KEYS = ['logo', 'logo_light', 'favicon'] as const;
const FONT_IDS = Object.keys(FONT_SETS) as FontSetId[];
/** Bezugsfarbe der Kontrastanzeige (Schrift auf der Hauptfarbe, Signalfarbe als Text auf hellem Grund). */
const WHITE = '#ffffff';

type Tr = ReturnType<typeof useI18n>['t'];

/** Farben der Marke wie in `club-config.tsx` auf die Theme-Farben gelegt, hier aus dem Entwurf der Seite. */
function draftColors(base: { light: ThemeColors; dark: ThemeColors }, b: Brand): { light: ThemeColors; dark: ThemeColors } {
  const set = (o: Record<string, string | undefined>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v && isColor(v)));
  return {
    light: { ...base.light, ...set({ primary: b.primary, navy: b.dark, accent: b.accent, signal: b.signal }) },
    dark: { ...base.dark, ...set({ primary: b.primary_dark ?? b.accent, navy: b.header_dark, accent: b.accent, signal: b.signal_dark, background: b.dark }) },
  };
}

function ratioText(r: number, tr: Tr, locale: string): string {
  const n = locale === 'en' ? r.toFixed(1) : r.toFixed(1).replace('.', ',');
  return r >= 4.5 ? tr('admin.club.ratioOk', { ratio: n }) : tr('admin.club.ratioLow', { ratio: n });
}

export default function AdminClub() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const cfg = useClubConfig();
  const terms = useAllTerms();
  const branding = useBranding();
  const a = useAdminAction();
  const upload = useUpload();
  const { auth } = useSession();
  const wide = useAdminWide(900);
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

  // Ohne eigenen Wert gilt der Startwert der Installation (CLUB_FONT, CLUB_SCHEME), den das Manifest schon trägt. Die
  // Schrift der Instanz steht nur zur Wahl, wenn der Server sie anbietet (F-DAR-01 AK5)
  const custom = branding.customFont;
  const fontIds: BrandFont[] = custom ? [...FONT_IDS, CUSTOM_FONT] : FONT_IDS;
  const font: BrandFont = isBrandFont(brand.font) && (brand.font !== CUSTOM_FONT || custom) ? brand.font : branding.font;
  const scheme: ColorScheme = isColorScheme(brand.scheme) ? brand.scheme : branding.scheme;
  const schemeDefault: SchemeDefault = isSchemeDefault(brand.scheme_default) ? brand.scheme_default : branding.schemeDefault;
  // Die Wahl wird immer gespeichert, auch der Standard: sonst käme eine Installation mit anderem Startwert nie zurück
  const setFont = (id: BrandFont) => setBrand((b) => ({ ...b, font: id }));
  const setScheme = (s: ColorScheme) => setBrand((b) => ({ ...b, scheme: s }));
  const setSchemeDefault = (s: SchemeDefault) => setBrand((b) => ({ ...b, scheme_default: s }));

  const shownColor = (c: (typeof COLOR_KEYS)[number]) => {
    const v = brand[c] ?? '';
    return isColor(v) ? v : (branding.colors.light[c === 'dark' ? 'navy' : c] ?? '#000000');
  };
  const ratios: Record<(typeof COLOR_KEYS)[number], number> = {
    primary: contrast(shownColor('primary'), WHITE),
    dark: contrast(shownColor('dark'), WHITE),
    accent: contrast(shownColor('accent'), shownColor('dark')),
    signal: contrast(shownColor('signal'), WHITE),
  };
  const [dark, light] = useMemo(() => {
    const c = draftColors(branding.colors, brand);
    return [buildTheme(c, true), buildTheme(c, false)];
  }, [branding.colors, brand]);

  const termsValid = !!draft && TERM_KEYS.every((k) => isTermWord(draft[k].one) && isTermWord(draft[k].other));
  const setTerm = (k: TermKey, patch: Partial<TermValue>) => setDraft((d) => (d ? { ...d, [k]: { ...d[k], ...patch } } : d));

  const half = { flexGrow: 1, flexBasis: 220, minWidth: 0 } as const;

  return (
    <AdminPage testID="admin-club" title={tr('admin.club.title')} subtitle={tr('admin.club.subtitle')} action={a}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}>
        {/* flexShrink: Bei react-native-web schrumpft nichts von selbst; die Grundbreite 420 ragte am Handy über den Rand */}
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 420, minWidth: 0 }}>
          <Section title={tr('admin.club.colors')} testID="brand-form">
            <View style={{ gap: 12 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <View style={half}>
                  <TextField testID="brand-name" label={tr('admin.club.clubName')} value={brand.name ?? ''} placeholder={branding.name} onChangeText={(v) => setBrand((b) => ({ ...b, name: v || undefined }))} maxLength={80} />
                </View>
                <View style={half}>
                  <TextField testID="brand-short" label={tr('admin.club.short')} help={tr('admin.club.shortHelp')} value={brand.short_name ?? ''} onChangeText={(v) => setBrand((b) => ({ ...b, short_name: v || undefined }))} maxLength={30} />
                </View>
              </View>
              {COLOR_KEYS.map((c) => {
                const v = brand[c] ?? '';
                const shown = shownColor(c);
                const label = tr(`admin.club.color.${c}`);
                return (
                  <View key={c} testID={`brand-color-${c}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: CARD_RADIUS, backgroundColor: t.surface }}>
                    {Platform.OS === 'web' ? (
                      // Farbauswahl des Browsers statt nur Hex-Code tippen; das Feld daneben bleibt für genaue Werte
                      createElement('input', {
                        type: 'color',
                        value: shown.length === 7 ? shown : '#000000',
                        title: tr('admin.club.pick', { label }),
                        'aria-label': tr('admin.club.pick', { label }),
                        'data-testid': `brand-picker-${c}`,
                        onChange: (e: { target: { value: string } }) => setColor(c, e.target.value),
                        style: { width: 48, height: 48, padding: 2, border: `1px solid ${t.border}`, borderRadius: RADIUS, background: 'transparent', cursor: 'pointer', flexShrink: 0 },
                      })
                    ) : (
                      <View style={{ width: 48, height: 48, borderRadius: RADIUS, backgroundColor: shown, borderWidth: 1, borderColor: t.border }} />
                    )}
                    <View style={{ flexGrow: 1, flexBasis: 160, minWidth: 0 }}>
                      <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{label}</Text>
                      <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(`admin.club.color.${c}Help`)}</Text>
                    </View>
                    <View style={{ width: 118 }}>
                      <TextField testID={`brand-${c}`} label={tr('admin.club.code')} accessibilityLabel={tr('admin.club.codeOf', { label })} value={v} placeholder={shown} onChangeText={(x) => setColor(c, x)} maxLength={7} autoCapitalize="none" />
                    </View>
                    <Tag testID={`brand-ratio-${c}`} tone={ratios[c] >= 4.5 ? 'chip' : 'signal'} label={ratioText(ratios[c], tr, locale)} />
                  </View>
                );
              })}
              {badColor ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{tr('admin.club.badColor', { label: tr(`admin.club.color.${badColor}`) })}</Text> : null}
              <Hint>{tr('admin.club.ratioHint')}</Hint>
              {brand.primary && isColor(brand.primary) && contrast(brand.primary, WHITE) < 3 ? <Hint>{tr('admin.club.light')}</Hint> : null}
            </View>
          </Section>
        </View>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 300, minWidth: 0 }}>
          <Section title={tr('admin.club.preview')} testID="brand-preview">
            <View style={{ gap: 12 }}>
              {scheme !== 'light' ? <Preview theme={dark} font={font} testID="brand-preview-dark" /> : null}
              {scheme !== 'dark' ? <Preview theme={light} font={font} testID="brand-preview-light" /> : null}
              <Hint>{tr(scheme === 'choice' ? 'admin.club.previewBoth' : scheme === 'dark' ? 'admin.club.previewDark' : 'admin.club.previewLight')}</Hint>
            </View>
          </Section>
        </View>
      </View>

      <Section title={tr('admin.club.font')} testID="brand-font">
        <View style={{ gap: 12 }}>
          <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {fontIds.map((id) => (
              <FontOption key={id} id={id} custom={custom} selected={font === id} onPress={() => setFont(id)} />
            ))}
          </View>
          <Hint>{tr('admin.club.fontHint')}</Hint>
        </View>
      </Section>

      <Section title={tr('admin.club.scheme')} testID="brand-scheme">
        <View style={{ gap: 10 }}>
          <Segmented
            value={scheme}
            onChange={setScheme}
            options={COLOR_SCHEMES.map((s) => ({
              key: s,
              testID: `brand-scheme-${s}`,
              label: s === 'choice' ? tr('admin.club.schemeChoice') : s === 'dark' ? tr('admin.club.schemeDark') : tr('admin.club.schemeLight'),
            }))}
          />
          <Hint>{tr('admin.club.schemeHint')}</Hint>
          {scheme === 'choice' ? (
            <View style={{ gap: 8 }} testID="brand-scheme-default">
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.club.schemeStart')}</Text>
              <Segmented
                value={schemeDefault}
                onChange={setSchemeDefault}
                options={SCHEME_DEFAULTS.map((s) => ({ key: s, testID: `brand-scheme-default-${s}`, label: tr(`admin.club.schemeStartOption.${s}`) }))}
              />
              <Hint>{tr('admin.club.schemeStartHint')}</Hint>
            </View>
          ) : null}
        </View>
      </Section>

      <SaveBar note={tr('admin.club.auditNote')}>
        <Button testID="brand-save" label={tr('admin.club.brandSave')} disabled={a.busy || !!badColor} onPress={saveBrand} />
        <Button kind="secondary" label={tr('admin.resetStart')} disabled={a.busy} onPress={() => void a.run('config.unset', { key: 'brand' }, tr('admin.club.brandReset'))} />
      </SaveBar>

      <Section title={tr('admin.club.logos')} testID="brand-logos">
        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
            {LOGO_KEYS.map((key) => (
              <LogoCard
                key={key}
                k={key}
                sha={brand[key]}
                url={brand[key] ? `${auth.apiBase}/api/v1/branding/${brand[key]}` : null}
                ground={key === 'logo' ? dark.bg : key === 'logo_light' ? light.bg : t.bg}
                onFile={(f) => void onFile(key, f)}
              />
            ))}
          </View>
          <Hint>{tr('admin.club.logoHint')}</Hint>
        </View>
      </Section>

      <Section title={tr('admin.club.terms')} testID="terms-form">
        <View style={{ gap: 12 }}>
          <Hint>{tr('admin.club.termsHint')}</Hint>
          {draft ? (
            <View style={{ borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider }}>
              {wide ? <TableHead cols={[{ label: tr('admin.club.termWhat'), width: 150 }, { label: tr('admin.club.one') }, { label: tr('admin.club.other') }, { label: tr('admin.club.genderTitle'), width: 200 }]} /> : null}
              {TERM_KEYS.map((k) => {
                // Vorschau bleibt deutsch: das Geschlecht steuert die deutschen Beugungen, nicht die Oberflächensprache.
                const g = groupTerms(draft[k].one || TERM_LABEL[k], draft[k].other || TERM_LABEL[k], draft[k].gender);
                return (
                  <View key={k} testID={`term-${k}`} style={{ borderTopWidth: 1, borderTopColor: t.divider, paddingVertical: 10, paddingHorizontal: 14, gap: 6 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: wide ? 'flex-end' : 'stretch', gap: 12 }}>
                      <Text style={{ width: wide ? 150 : '100%', fontSize: FS.md, fontWeight: '700', color: t.text, paddingBottom: wide ? 14 : 0 }}>{tr(`admin.term.${k}`)}</Text>
                      <View style={{ flexGrow: 1, flexBasis: 140, minWidth: 0 }}>
                        <TextField testID={`term-${k}-one`} label={tr('admin.club.one')} value={draft[k].one} onChangeText={(v) => setTerm(k, { one: v })} maxLength={40} />
                      </View>
                      <View style={{ flexGrow: 1, flexBasis: 140, minWidth: 0 }}>
                        <TextField testID={`term-${k}-other`} label={tr('admin.club.other')} value={draft[k].other} onChangeText={(v) => setTerm(k, { other: v })} maxLength={40} />
                      </View>
                      <View style={{ width: wide ? 200 : '100%', paddingBottom: wide ? 4 : 0 }}>
                        <Segmented
                          value={draft[k].gender}
                          onChange={(v: Gender) => setTerm(k, { gender: v })}
                          options={[
                            { key: 'm', label: tr('admin.club.gender.m'), testID: `term-${k}-gender-m` },
                            { key: 'f', label: tr('admin.club.gender.f'), testID: `term-${k}-gender-f` },
                            { key: 'n', label: tr('admin.club.gender.n'), testID: `term-${k}-gender-n` },
                          ]}
                        />
                      </View>
                    </View>
                    <Text style={{ fontSize: FS.sm, color: t.muted }}>{`${g.the.nom}, ${g.this.gen}, ${g.in}, ${g.none.nom}`}</Text>
                  </View>
                );
              })}
            </View>
          ) : null}
          <SaveBar>
            <Button testID="terms-save" label={tr('admin.club.termsSave')} disabled={a.busy || !termsValid} onPress={() => draft && void a.save('terms', draft, tr('admin.club.termsSaved'))} />
            <Button
              testID="terms-reset"
              kind="secondary"
              label={tr('admin.resetStart')}
              disabled={a.busy}
              onPress={() => void a.run('config.unset', { key: 'terms' }, tr('admin.club.termsReset')).then(() => setDraft(null))}
            />
          </SaveBar>
        </View>
      </Section>
    </AdminPage>
  );
}

/**
 * Wahl eines Schriftpaars mit Probe in genau dieser Schrift. `useFaces` lädt das Paar bei Bedarf; die Namen der Schnitte
 * gehen am logischen Namen vorbei, damit die Probe nicht die gerade aktive Vereinsschrift zeigt.
 */
function FontOption({ id, custom, selected, onPress }: { id: BrandFont; custom: ClubFont | null; selected: boolean; onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const faces = useFaces(id, custom);
  const ring = t.text;
  const names = fontNames(id, custom);
  const name = id === CUSTOM_FONT ? tr('admin.club.fontCustom', { name: names.heading }) : tr('admin.club.fontPair', names);
  return (
    <Pressable
      testID={`brand-font-${id}`}
      onPress={onPress}
      accessibilityRole="radio"
      accessibilityState={{ checked: selected }}
      accessibilityLabel={id === DEFAULT_FONT_SET ? tr('admin.club.fontDefault', { name }) : name}
      style={(s) => [
        { flexGrow: 1, flexBasis: 280, minWidth: 0, gap: 6, padding: 16, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: selected ? ring : t.divider, backgroundColor: selected ? t.surface2 : t.surface, opacity: s.pressed ? 0.8 : 1 },
        (s as { focused?: boolean }).focused ? focusRing(t) : null,
      ]}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Text style={{ flex: 1, fontSize: FS.sm, fontWeight: '700', color: selected ? ring : t.muted }}>
          {id === DEFAULT_FONT_SET ? tr('admin.club.fontDefault', { name }) : name}
        </Text>
        {selected ? <Check size={16} color={ring} strokeWidth={2.6} /> : null}
      </View>
      <Text style={{ fontFamily: faces.display, fontSize: Math.round(36 * faces.displayScale), lineHeight: Math.round(40 * faces.displayScale), color: t.text }}>
        {tr('admin.club.fontSampleTitle')}
      </Text>
      <Text style={{ fontFamily: faces.w400, fontSize: Math.round(16 * faces.bodyScale * 10) / 10, color: t.text }}>{tr('admin.club.fontSampleText')}</Text>
    </Pressable>
  );
}

/** Vorschau eines Bildschirms in den Farben und der Schrift des Entwurfs (dunkel oder hell). */
function Preview({ theme: p, font, testID }: { theme: Theme; font: BrandFont; testID: string }) {
  const { t: tr } = useI18n();
  const faces = useFaces(font, useBranding().customFont);
  const d = (n: number) => Math.round(n * faces.displayScale);
  const b = (n: number) => Math.round(n * faces.bodyScale * 10) / 10;
  const accent = accentText(p);
  return (
    <View testID={testID} style={{ gap: 12, padding: 16, borderRadius: CARD_RADIUS, backgroundColor: p.bg, borderWidth: 1, borderColor: p.divider }}>
      <Text style={[FONT.title, { fontFamily: faces.display, fontSize: d(24), color: p.text }]}>{tr('nav.calendar')}</Text>
      <View style={{ gap: 10, padding: 12, borderRadius: CARD_RADIUS, backgroundColor: p.surface }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12 }}>
          <Text style={{ fontFamily: faces.display, fontSize: d(48), lineHeight: d(50), color: p.text }}>18:30</Text>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontFamily: faces.w700, fontSize: b(18), color: p.text }}>{tr('admin.club.previewEvent')}</Text>
            <Text style={{ fontFamily: faces.w400, fontSize: b(14), color: p.muted }}>{tr('admin.club.previewPlace')}</Text>
          </View>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ minHeight: 36, paddingHorizontal: 14, borderRadius: ACTION_RADIUS, justifyContent: 'center', backgroundColor: p.primary }}>
            <Text style={{ fontFamily: faces.w700, fontSize: b(15), color: p.onPrimary }}>{tr('admin.club.previewRsvp')}</Text>
          </View>
          <Text style={{ flex: 1, fontFamily: faces.w700, fontSize: b(14), color: accent, textDecorationLine: 'underline' }}>{tr('admin.club.previewSpots')}</Text>
          <View style={{ minWidth: 24, height: 24, borderRadius: RADIUS, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: p.signal }}>
            <Text style={{ fontFamily: faces.w900, fontSize: b(13), color: p.onSignal }}>3</Text>
          </View>
        </View>
      </View>
    </View>
  );
}

/** Ein Logo: Vorschau auf dem passenden Grund, Datei wählen (nur Web, das Feld selbst bleibt unsichtbar). */
function LogoCard({ k, sha, url, ground, onFile }: { k: (typeof LOGO_KEYS)[number]; sha?: string; url: string | null; ground: string; onFile: (f: File | undefined) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const input = useRef<{ click: () => void } | null>(null);
  return (
    <View style={{ flexGrow: 1, flexBasis: 240, minWidth: 0, gap: 10, padding: 14, borderRadius: CARD_RADIUS, backgroundColor: t.surface }}>
      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr(`admin.club.logo.${k}`)}</Text>
      {sha && url ? (
        <View style={{ height: 120, borderRadius: CARD_RADIUS, backgroundColor: ground, alignItems: 'center', justifyContent: 'center', padding: 10 }}>
          <Image source={{ uri: url }} style={{ width: '100%', height: 100 }} resizeMode="contain" alt={tr(`admin.club.logo.${k}`)} />
        </View>
      ) : (
        <View style={{ height: 120, borderRadius: CARD_RADIUS, borderWidth: 1, borderStyle: 'dashed', borderColor: t.border, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 }}>
          <Text style={{ fontSize: FS.sm, color: t.muted, textAlign: 'center' }}>{tr('admin.club.noFile')}</Text>
        </View>
      )}
      {Platform.OS === 'web' ? (
        <>
          {createElement('input', {
            ref: input,
            type: 'file',
            accept: 'image/png,image/jpeg,image/webp,image/svg+xml,image/x-icon',
            'data-testid': `brand-file-${k}`,
            style: { display: 'none' },
            onChange: (e: { target: { files?: FileList | null; value: string } }) => {
              onFile(e.target.files?.[0]);
              e.target.value = '';
            },
          })}
          <Button testID={`brand-file-pick-${k}`} kind={sha ? 'secondary' : 'primary'} label={sha ? tr('admin.club.fileOther') : tr('admin.club.fileChoose')} onPress={() => input.current?.click()} />
        </>
      ) : (
        <Hint>{tr('admin.uploadWeb')}</Hint>
      )}
    </View>
  );
}
