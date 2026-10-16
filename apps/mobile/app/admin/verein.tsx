/**
 * Verwaltung › Verein (SPEC-plattform § 4.2): Name, Farben, Logos und Begriffe. Farben prüft der Server auf das Format;
 * zu helle oder zu dunkle Töne gleicht die App für lesbaren Text selbst aus (Hinweis unten). Logos nur im Web.
 */
import { type Brand, type Gender, TERM_KEYS, TERM_LABEL, type TermKey, type TermValue, contrast, groupTerms, isColor, isTermWord } from '@clubforge/core';
import { createElement, useEffect, useState } from 'react';
import { Image, Platform, View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useBranding } from '../../src/clubs/branding';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction, useUpload } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Card, Section, Segmented, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const COLORS: { key: 'primary' | 'dark' | 'accent' | 'signal'; label: string; help: string }[] = [
  { key: 'primary', label: 'Hauptfarbe', help: 'Schaltflächen und Links' },
  { key: 'dark', label: 'Dunkle Farbe', help: 'Kopfzeile, Seitenleiste, dunkler Grund' },
  { key: 'accent', label: 'Akzent', help: 'Hervorhebungen auf dunklem Grund' },
  { key: 'signal', label: 'Signalfarbe', help: 'Zähler für Ungelesenes' },
];
const LOGOS: { key: 'logo' | 'logo_light' | 'favicon'; label: string }[] = [
  { key: 'logo', label: 'Logo für dunklen Grund (hell)' },
  { key: 'logo_light', label: 'Logo für hellen Grund (dunkel)' },
  { key: 'favicon', label: 'Symbol im Browser-Tab' },
];

export default function AdminClub() {
  const t = useTheme();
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
  const badColor = COLORS.find((c) => brand[c.key] && !isColor(brand[c.key] as string));
  const saveBrand = () => {
    const clean = Object.fromEntries(Object.entries(brand).filter(([, v]) => typeof v === 'string' && v.trim()));
    void a.save('brand', clean, 'Marke gespeichert.');
  };
  const onFile = async (key: 'logo' | 'logo_light' | 'favicon', file: File | undefined) => {
    if (!file) return;
    const r = await a.wrap(() => upload('/api/v1/admin/assets', file, file.type));
    if (r && (await a.save('brand', { ...brand, [key]: r.sha256 }, 'Logo gespeichert.'))) setBrand((b) => ({ ...b, [key]: r.sha256 }));
  };

  const termsValid = !!draft && TERM_KEYS.every((k) => isTermWord(draft[k].one) && isTermWord(draft[k].other));
  const setTerm = (k: TermKey, patch: Partial<TermValue>) => setDraft((d) => (d ? { ...d, [k]: { ...d[k], ...patch } } : d));

  return (
    <AdminPage testID="admin-club" title="Verein" subtitle="Name, Farben, Logos und Begriffe des Vereins" action={a}>
      <Section title="Name und Farben" testID="brand-form">
        <TextField testID="brand-name" label="Vereinsname" value={brand.name ?? ''} placeholder={branding.name} onChangeText={(v) => setBrand((b) => ({ ...b, name: v || undefined }))} maxLength={80} />
        <TextField testID="brand-short" label="Kurzname" help="Für knappe Stellen, z. B. das App-Symbol" value={brand.short_name ?? ''} onChangeText={(v) => setBrand((b) => ({ ...b, short_name: v || undefined }))} maxLength={30} />
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
          {COLORS.map((c) => {
            const v = brand[c.key] ?? '';
            const shown = isColor(v) ? v : (branding.colors.light[c.key === 'dark' ? 'navy' : c.key] ?? '#000000');
            return (
              <View key={c.key} style={{ width: 220, gap: 4 }}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
                  <View style={{ flex: 1 }}>
                    <TextField testID={`brand-${c.key}`} label={c.label} help={c.help} value={v} placeholder={shown} onChangeText={(x) => setColor(c.key, x)} maxLength={7} autoCapitalize="none" />
                  </View>
                  {Platform.OS === 'web' ? (
                    // Farbauswahl des Browsers statt nur Hex-Code tippen; das Feld daneben bleibt für genaue Werte
                    createElement('input', {
                      type: 'color',
                      value: shown.length === 7 ? shown : '#000000',
                      title: `${c.label} auswählen`,
                      'aria-label': `${c.label} auswählen`,
                      'data-testid': `brand-picker-${c.key}`,
                      onChange: (e: { target: { value: string } }) => setColor(c.key, e.target.value),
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
        {badColor ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{`${badColor.label}: bitte eine Farbe auswählen oder als Code wie #1a73e8 angeben.`}</Text> : null}
        {brand.primary && isColor(brand.primary) && contrast(brand.primary, '#ffffff') < 3 ? (
          <Hint>Die Hauptfarbe ist sehr hell. Für lesbaren Text dunkelt die App sie bei Schrift und Schaltflächen selbst nach.</Hint>
        ) : null}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button testID="brand-save" label="Speichern" disabled={a.busy || !!badColor} onPress={saveBrand} />
          <Button kind="ghost" label="Auf Startwerte zurücksetzen" disabled={a.busy} onPress={() => void a.run('config.unset', { key: 'brand' }, 'Marke zurückgesetzt.')} />
        </View>
      </Section>

      <Section title="Logos" testID="brand-logos">
        <Hint>
          PNG, JPEG, WebP, ICO oder ein einfaches SVG (ohne Skripte, Editor-Daten und Verweise nach außen), höchstens 512 KB. Farben und Logos gehen beim Speichern auch an die Anmeldeseite, dort aber nur PNG, JPEG und WebP: Bei SVG oder ICO zeigt sie das Logo aus der Installation bzw. keins. Die Anmeldeseite zeigt Änderungen nach spätestens etwa einer Stunde, sofort, wenn die Technik die Anmeldeseite neu startet.
        </Hint>
        {LOGOS.map((l) => (
          <Card key={l.key}>
            <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{l.label}</Text>
            {brand[l.key] ? (
              <View style={{ alignSelf: 'flex-start', padding: 8, borderRadius: 8, backgroundColor: l.key === 'logo' ? t.navy : t.surface2 }}>
                <Image source={{ uri: `${auth.apiBase}/api/v1/branding/${brand[l.key]}` }} style={{ width: 160, height: 48 }} resizeMode="contain" />
              </View>
            ) : (
              <Text style={{ fontSize: FS.sm, color: t.muted }}>Noch keine Datei (es gilt der Startwert).</Text>
            )}
            {Platform.OS === 'web' ? (
              createElement('input', {
                type: 'file',
                accept: 'image/png,image/jpeg,image/webp,image/svg+xml,image/x-icon',
                'data-testid': `brand-file-${l.key}`,
                onChange: (e: { target: { files?: FileList | null } }) => void onFile(l.key, e.target.files?.[0]),
              })
            ) : (
              <Hint>Hochladen im Web.</Hint>
            )}
          </Card>
        ))}
      </Section>

      <Section title="Begriffe" testID="terms-form">
        <Hint>Einzahl, Mehrzahl und Geschlecht des Wortes, damit Sätze wie „Diese Gruppe ist archiviert“ stimmen.</Hint>
        {draft
          ? TERM_KEYS.map((k) => {
              const g = groupTerms(draft[k].one || TERM_LABEL[k], draft[k].other || TERM_LABEL[k], draft[k].gender);
              return (
                <Card key={k} testID={`term-${k}`}>
                  <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{TERM_LABEL[k]}</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                    <View style={{ width: 200 }}>
                      <TextField testID={`term-${k}-one`} label="Einzahl" value={draft[k].one} onChangeText={(v) => setTerm(k, { one: v })} maxLength={40} />
                    </View>
                    <View style={{ width: 200 }}>
                      <TextField testID={`term-${k}-other`} label="Mehrzahl" value={draft[k].other} onChangeText={(v) => setTerm(k, { other: v })} maxLength={40} />
                    </View>
                  </View>
                  <Segmented
                    value={draft[k].gender}
                    onChange={(v: Gender) => setTerm(k, { gender: v })}
                    options={[
                      { key: 'm', label: 'der', testID: `term-${k}-gender-m` },
                      { key: 'f', label: 'die', testID: `term-${k}-gender-f` },
                      { key: 'n', label: 'das', testID: `term-${k}-gender-n` },
                    ]}
                  />
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>{`${g.the.nom}, ${g.this.gen}, ${g.in}, ${g.none.nom}`}</Text>
                </Card>
              );
            })
          : null}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button testID="terms-save" label="Begriffe speichern" disabled={a.busy || !termsValid} onPress={() => draft && void a.save('terms', draft, 'Begriffe gespeichert.')} />
          <Button
            testID="terms-reset"
            kind="ghost"
            label="Auf Startwerte zurücksetzen"
            disabled={a.busy}
            onPress={() => void a.run('config.unset', { key: 'terms' }, 'Begriffe zurückgesetzt.').then(() => setDraft(null))}
          />
        </View>
      </Section>
    </AdminPage>
  );
}
