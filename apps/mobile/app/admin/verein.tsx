/**
 * Verwaltung › Verein (SPEC-plattform § 4.2): Name, Farben, Schrift, Farbschema, Logos und Begriffe. Farben prüft der
 * Server auf das Format; zu helle oder zu dunkle Töne gleicht die App für lesbaren Text selbst aus (Hinweis unten).
 * Drei Reiter mit einer gemeinsamen Speicherleiste; die Vorschau steht am Desktop daneben und zeigt den Entwurf.
 * Logos nur im Web, sie gelten sofort. Schrift und Farbschema (SPEC-darstellung § 0) speichert die Marke mit; ohne Wahl gilt der Standard
 * des Produkts, deshalb wird der Standard nicht gesetzt, sondern entfernt.
 */
import {
  brandColors,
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
} from '@clubforge/core';
import { createElement, useMemo, useRef, useState } from 'react';
import { Image, Platform, Pressable, View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useBranding } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction, useAdminWide, useUpload } from '../../src/ui/admin';
import { CountTabs, UnsavedBar, useDraft } from '../../src/ui/admin-forms';
import { FS, useFaces } from '../../src/ui/fonts';
import { Check } from '../../src/ui/icons';
import { Button, Group, Section, Segmented, Tag, Text, TextField } from '../../src/ui/kit';
import { accentText, ACTION_RADIUS, CARD_RADIUS, focusRing, FONT, RADIUS, useTheme } from '../../src/ui/theme';

const COLOR_KEYS = ['primary', 'dark', 'accent', 'signal'] as const;
const LOGO_KEYS = ['logo', 'logo_light', 'favicon'] as const;
const FONT_IDS = Object.keys(FONT_SETS) as FontSetId[];
/** Bezugsfarbe der Kontrastanzeige (Schrift auf der Hauptfarbe, Signalfarbe als Text auf hellem Grund). */
const WHITE = '#ffffff';

const TABS = ['colors', 'look', 'terms'] as const;
type Tab = (typeof TABS)[number];

type Tr = ReturnType<typeof useI18n>['t'];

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
  const wide = useAdminWide(1000);
  const [tab, setTab] = useState<Tab>('colors');
  const [editing, setEditing] = useState<TermKey | null>(null);
  const brandDraft = useDraft<Brand>(cfg.brand ?? {});
  const { value: brand, set: setBrand } = brandDraft;
  const termsDraft = useDraft(Object.fromEntries(TERM_KEYS.map((k) => [k, { one: terms[k].one, other: terms[k].other, gender: terms[k].gender }])) as Record<TermKey, TermValue>);
  const draft = termsDraft.value;

  const setColor = (k: keyof Brand, v: string) => setBrand((b) => ({ ...b, [k]: v.trim() || undefined }));
  const badColor = COLOR_KEYS.find((c) => brand[c] && !isColor(brand[c] as string));
  // Eine Leiste für alle Reiter: Was auf einem anderen Reiter offen ist, wird mitgespeichert
  const save = async () => {
    const saved = [tr('admin.club.brandSaved'), tr('admin.club.termsSaved')];
    if (brandDraft.dirty) {
      const clean = Object.fromEntries(Object.entries(brand).filter(([, v]) => typeof v === 'string' && v.trim()));
      if (!(await a.save('brand', clean, saved[0]))) return;
      brandDraft.reset();
    }
    if (termsDraft.dirty && (await a.save('terms', draft, brandDraft.dirty ? saved.join(' ') : saved[1]))) {
      termsDraft.reset();
      setEditing(null);
    }
  };
  // Das Logo gilt sofort: auf dem gespeicherten Stand, damit offene Farben nicht ungefragt mitgehen
  const onFile = async (key: 'logo' | 'logo_light' | 'favicon', file: File | undefined) => {
    if (!file) return;
    const r = await a.wrap(() => upload('/api/v1/admin/assets', file, file.type));
    if (r && (await a.save('brand', { ...cfg.brand, [key]: r.sha256 }, tr('admin.club.logoSaved'))) && brandDraft.dirty) setBrand((b) => ({ ...b, [key]: r.sha256 }));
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
    const c = brandColors(branding.colors, brand);
    return [buildTheme(c, true), buildTheme(c, false)];
  }, [branding.colors, brand]);

  const termsValid = TERM_KEYS.every((k) => isTermWord(draft[k].one) && isTermWord(draft[k].other));
  const setTerm = (k: TermKey, patch: Partial<TermValue>) => termsDraft.set((d) => ({ ...d, [k]: { ...d[k], ...patch } }));

  const half = { flexGrow: 1, flexBasis: 220, minWidth: 0 } as const;

  return (
    <AdminPage testID="admin-club" title={tr('admin.club.title')} subtitle={tr('admin.club.subtitle')} action={a}>
      <CountTabs label={tr('admin.club.title')} value={tab} onChange={setTab} tabs={TABS.map((k) => ({ key: k, label: tr(`admin.club.tab.${k}`), testID: `club-tab-${k}` }))} />
      {tab === 'terms' ? (
        <Section title={tr('admin.club.terms')} testID="terms-form">
          <View style={{ gap: 12 }}>
            <Hint>{tr('admin.club.termsHint')}</Hint>
            <Group>
              {TERM_KEYS.map((k) => {
                // Vorschau bleibt deutsch: das Geschlecht steuert die deutschen Beugungen, nicht die Oberflächensprache.
                const g = groupTerms(draft[k].one || TERM_LABEL[k], draft[k].other || TERM_LABEL[k], draft[k].gender);
                const isOpen = editing === k;
                return (
                  <View key={k} testID={`term-${k}`} style={{ paddingVertical: 10, paddingHorizontal: 14, gap: 12 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, gap: 2 }}>
                        <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(`admin.term.${k}`)}</Text>
                        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{`${draft[k].one}, ${draft[k].other}`}</Text>
                        <Text style={{ fontSize: FS.sm, color: t.muted }}>{`${g.the.nom}, ${g.this.gen}, ${g.in}, ${g.none.nom}`}</Text>
                      </View>
                      <Button testID={`term-${k}-edit`} kind="secondary" label={tr(isOpen ? 'admin.structure.close' : 'admin.form.change')} a11yLabel={`${tr(isOpen ? 'admin.structure.close' : 'admin.form.change')}: ${tr(`admin.term.${k}`)}`} onPress={() => setEditing(isOpen ? null : k)} />
                    </View>
                    {isOpen ? (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12 }}>
                        <View style={{ flexGrow: 1, flexBasis: 140, minWidth: 0 }}>
                          <TextField testID={`term-${k}-one`} label={tr('admin.club.one')} value={draft[k].one} onChangeText={(v) => setTerm(k, { one: v })} maxLength={40} />
                        </View>
                        <View style={{ flexGrow: 1, flexBasis: 140, minWidth: 0 }}>
                          <TextField testID={`term-${k}-other`} label={tr('admin.club.other')} value={draft[k].other} onChangeText={(v) => setTerm(k, { other: v })} maxLength={40} />
                        </View>
                        <View style={{ width: 200, maxWidth: '100%', paddingBottom: 4 }}>
                          <Segmented
                            radio
                            label={tr('admin.club.genderTitle')}
                            value={draft[k].gender}
                            onChange={(v: Gender) => setTerm(k, { gender: v })}
                            options={(['m', 'f', 'n'] as const).map((x) => ({ key: x, label: tr(`admin.club.gender.${x}`), testID: `term-${k}-gender-${x}` }))}
                          />
                        </View>
                      </View>
                    ) : null}
                  </View>
                );
              })}
            </Group>
            <View style={{ alignSelf: 'flex-start' }}>
              <Button
                testID="terms-reset"
                kind="ghost"
                label={tr('admin.resetStart')}
                disabled={a.busy}
                onPress={() => void a.run('config.unset', { key: 'terms' }, tr('admin.club.termsReset')).then((r) => r && (termsDraft.reset(), setEditing(null)))}
              />
            </View>
          </View>
        </Section>
      ) : (
        <View style={{ flexDirection: wide ? 'row' : 'column', gap: 24, alignItems: wide ? 'flex-start' : 'stretch' }}>
          <View style={[{ gap: 24 }, wide ? { flex: 1, minWidth: 0 } : null]}>
            {tab === 'colors' ? (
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
            ) : (
              <>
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
              </>
            )}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
              <Button testID="brand-reset" kind="ghost" label={tr('admin.resetStart')} disabled={a.busy} onPress={() => void a.run('config.unset', { key: 'brand' }, tr('admin.club.brandReset')).then((r) => r && brandDraft.reset())} />
              <Hint>{tr('admin.club.auditNote')}</Hint>
            </View>
          </View>
          {/* Im Web bleibt die Vorschau beim Scrollen stehen */}
          <View style={wide ? [{ width: 300 }, Platform.OS === 'web' ? ({ position: 'sticky', top: 12 } as object) : null] : null}>
            <Section title={tr('admin.club.preview')} testID="brand-preview">
              <View style={{ gap: 12 }}>
                {scheme !== 'light' ? <Preview theme={dark} font={font} name={brand.name || branding.name} testID="brand-preview-dark" /> : null}
                {scheme !== 'dark' ? <Preview theme={light} font={font} name={brand.name || branding.name} testID="brand-preview-light" /> : null}
                <Hint>{tr(scheme === 'choice' ? 'admin.club.previewBoth' : scheme === 'dark' ? 'admin.club.previewDark' : 'admin.club.previewLight')}</Hint>
              </View>
            </Section>
          </View>
        </View>
      )}
      <UnsavedBar
        testID={tab === 'terms' ? 'terms-save' : 'brand-save'}
        dirty={brandDraft.dirty || termsDraft.dirty}
        invalid={!!badColor || !termsValid}
        busy={a.busy}
        onSave={() => void save()}
        onDiscard={() => (brandDraft.reset(), termsDraft.reset())}
      />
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
function Preview({ theme: p, font, name, testID }: { theme: Theme; font: BrandFont; name: string; testID: string }) {
  const { t: tr } = useI18n();
  const faces = useFaces(font, useBranding().customFont);
  const d = (n: number) => Math.round(n * faces.displayScale);
  const b = (n: number) => Math.round(n * faces.bodyScale * 10) / 10;
  const accent = accentText(p);
  return (
    <View testID={testID} style={{ gap: 12, padding: 16, borderRadius: CARD_RADIUS, backgroundColor: p.bg, borderWidth: 1, borderColor: p.divider }}>
      <Text numberOfLines={1} style={{ fontFamily: faces.w700, fontSize: b(14), color: p.muted }}>{name}</Text>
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
