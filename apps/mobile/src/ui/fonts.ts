/**
 * Schriften der App: Die Marke des Vereins wählt ein gebündeltes Schriftpaar (`FONT_SETS` in core, SPEC-darstellung
 * F-DAR-01 AK5), „Gut lesbar“ ersetzt es auf dem Gerät durch Atkinson Hyperlegible (§ 5). Kein CDN zur Laufzeit.
 *
 * Die Schrift der Instanz (`custom`, F-DAR-01 AK5) ist nicht gebündelt: Ihre Dateien nennt das Manifest, geladen wird sie
 * vom Vereinsserver (Web und Desktop als woff2 über `FontFace`, damit `font-src` der Desktop-App nicht greift; iOS und
 * Android als ttf über expo-font, das die Datei im Cache behält). Scheitert das, bleibt der Standard.
 *
 * Bildschirme nennen nur logische Namen (`FAMILY.display` für Titel und Zahlen, sonst ein Gewicht); `Text` im kit
 * setzt daraus die geladene Schrift ein (`resolveFont`). Nur der Standard (Fjalla One, Lato) lädt vor dem Start, die
 * anderen Paare erst, wenn eine Marke oder die Person sie braucht; bis dahin gilt der Standard.
 */
import { AtkinsonHyperlegible_400Regular } from '@expo-google-fonts/atkinson-hyperlegible/400Regular';
import { AtkinsonHyperlegible_700Bold } from '@expo-google-fonts/atkinson-hyperlegible/700Bold';
import { BarlowSemiCondensed_400Regular } from '@expo-google-fonts/barlow-semi-condensed/400Regular';
import { BarlowSemiCondensed_500Medium } from '@expo-google-fonts/barlow-semi-condensed/500Medium';
import { BarlowSemiCondensed_600SemiBold } from '@expo-google-fonts/barlow-semi-condensed/600SemiBold';
import { BarlowSemiCondensed_700Bold } from '@expo-google-fonts/barlow-semi-condensed/700Bold';
import { BigShoulders_800ExtraBold } from '@expo-google-fonts/big-shoulders/800ExtraBold';
import { FjallaOne_400Regular } from '@expo-google-fonts/fjalla-one/400Regular';
import { Lato_400Regular } from '@expo-google-fonts/lato/400Regular';
import { Lato_700Bold } from '@expo-google-fonts/lato/700Bold';
import { Lato_900Black } from '@expo-google-fonts/lato/900Black';
import { type BrandFont, type ClubFont, CUSTOM_FONT, DEFAULT_FONT_SET, type FontFiles, type FontSetId } from '@clubforge/core';
import { Asset } from 'expo-asset';
import * as Font from 'expo-font';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Platform } from 'react-native';

/** Logische Namen; `resolveFont` macht daraus die Schrift des aktiven Paars. */
export const FAMILY = {
  display: 'cf-display',
  regular: 'cf-regular',
  bold: 'cf-bold',
  black: 'cf-black',
} as const;

/**
 * Serif der clubforge-Marke (Überschriften wie auf der Webseite, dort Iowan Old Style/Palatino/Georgia): Systemschrift,
 * nichts gebündelt. Wird mit `fontWeight: '700'` gesetzt und vom Auflösen nicht angefasst.
 */
export const SERIF = Platform.select({ ios: 'Iowan Old Style', android: 'serif', default: 'Georgia, "Iowan Old Style", Palatino, serif' });

/** Feste Breite (Code, Schlüssel, Tokens): Systemschrift, vom Auflösen nicht angefasst. */
export const MONO = Platform.select({ web: 'ui-monospace, Menlo, monospace', ios: 'Menlo', default: 'monospace' });

/** Schriftgrößen-Skala (für Barlow Semi Condensed; breitere Paare rechnen sie über `bodyScale` herunter). */
export const FS = { xs: 12, sm: 14, md: 16, lg: 18, xl: 22, xxl: 30, xxxl: 38 } as const;

export type FaceSetId = BrandFont | 'readable';

export interface Faces {
  /** Titel und Zahlen; nie mit `fontWeight` (Einzelschnitt). */
  display: string;
  w400: string;
  w500: string;
  w600: string;
  w700: string;
  w900: string;
  /** Faktor auf Schriftgrößen der Titel-Schrift: schmale Schriften brauchen mehr Größe für dieselbe Wirkung. */
  displayScale: number;
  bodyScale: number;
}

const FACES: Record<FontSetId | 'readable', Faces> = {
  'fjalla-lato': {
    display: 'FjallaOne_400Regular',
    w400: 'Lato_400Regular',
    w500: 'Lato_400Regular',
    w600: 'Lato_700Bold',
    w700: 'Lato_700Bold',
    w900: 'Lato_900Black',
    displayScale: 0.8,
    bodyScale: 0.92,
  },
  'bigshoulders-barlow': {
    display: 'BigShoulders_800ExtraBold',
    w400: 'BarlowSemiCondensed_400Regular',
    w500: 'BarlowSemiCondensed_500Medium',
    // Der Entwurf „Startblock“ setzt Hervorhebungen halbfett; „fett“ der Bildschirme wird hier halbfett
    w600: 'BarlowSemiCondensed_600SemiBold',
    w700: 'BarlowSemiCondensed_600SemiBold',
    w900: 'BarlowSemiCondensed_700Bold',
    displayScale: 1,
    bodyScale: 1,
  },
  readable: {
    display: 'AtkinsonHyperlegible_700Bold',
    w400: 'AtkinsonHyperlegible_400Regular',
    w500: 'AtkinsonHyperlegible_400Regular',
    w600: 'AtkinsonHyperlegible_700Bold',
    w700: 'AtkinsonHyperlegible_700Bold',
    w900: 'AtkinsonHyperlegible_700Bold',
    displayScale: 0.76,
    bodyScale: 0.94,
  },
};

const FILES: Record<FontSetId | 'readable', Record<string, number>> = {
  'fjalla-lato': { FjallaOne_400Regular, Lato_400Regular, Lato_700Bold, Lato_900Black },
  'bigshoulders-barlow': {
    BigShoulders_800ExtraBold,
    BarlowSemiCondensed_400Regular,
    BarlowSemiCondensed_500Medium,
    BarlowSemiCondensed_600SemiBold,
    BarlowSemiCondensed_700Bold,
  },
  readable: { AtkinsonHyperlegible_400Regular, AtkinsonHyperlegible_700Bold },
};

// ------------------------------------------------------------------------------------------------- Laden

const loaded = new Set<string>();
const loading = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let version = 0;

function load(key: string, run: () => Promise<unknown>): Promise<void> {
  if (loaded.has(key)) return Promise.resolve();
  let p = loading.get(key);
  if (!p) {
    p = run()
      .then(() => {
        loaded.add(key);
        version++;
        listeners.forEach((l) => l());
      })
      .catch(() => {
        // Ohne die Datei bleibt der Standard; beim nächsten Bedarf wird es erneut versucht
        loading.delete(key);
      });
    loading.set(key, p);
  }
  return p;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** Familien der Schrift der Instanz; der Name trägt den Inhalt der Datei (sha256 in der URL), mehrere Vereine stören sich nicht. */
function customFaces(f: ClubFont): Faces {
  const fam = (role: keyof ClubFont['files']) => `cf-${role}-${(f.files[role].woff2.split('/').pop() ?? '').slice(0, 16)}`;
  return {
    display: fam('display'),
    w400: fam('regular'),
    w500: fam('regular'),
    w600: fam('bold'),
    w700: fam('bold'),
    w900: fam('bold'),
    displayScale: f.displayScale,
    bodyScale: f.bodyScale,
  };
}

async function loadCustom(f: ClubFont, faces: Faces): Promise<void> {
  const files: [string, FontFiles][] = [
    [faces.display, f.files.display],
    [faces.w400, f.files.regular],
    [faces.w700, f.files.bold],
  ];
  if (Platform.OS !== 'web') {
    await Font.loadAsync(Object.fromEntries(files.map(([family, file]) => [family, file.ttf])));
    return;
  }
  // Über die API geholt (connect-src) und als Daten übergeben: Die Desktop-App lässt `font-src` nur für sich selbst zu
  const faceSet = await Promise.all(
    files.map(async ([family, file]) => {
      const res = await fetch(file.woff2);
      if (!res.ok) throw new Error(`font ${res.status}`);
      const face = new FontFace(family, await res.arrayBuffer());
      return face.load();
    }),
  );
  // `add` fehlt in der DOM-Typisierung dieses TypeScript (FontFaceSet ist dort nur lesend beschrieben)
  const fonts = document.fonts as unknown as { add(face: FontFace): void };
  faceSet.forEach((face) => fonts.add(face));
}

/**
 * Mitgelieferte Schriften. Im Web nicht über `Font.loadAsync`: Das wartet mit `fontfaceobserver`, der in WebKit hängen
 * bleibt. Safari nimmt expo-font davon aus, die Mac-App (WKWebView, ohne „Safari“ in der Kennung) nicht; dort blieb
 * „Gut lesbar“ bis zum nächsten Bildschirm in der alten Schrift.
 */
async function loadBundled(files: Record<string, number>): Promise<void> {
  if (Platform.OS !== 'web') return Font.loadAsync(files);
  const faces = await Promise.all(Object.entries(files).map(([family, file]) => new FontFace(family, `url(${JSON.stringify(Asset.fromModule(file).uri)})`).load()));
  const fonts = document.fonts as unknown as { add(face: FontFace): void };
  faces.forEach((face) => fonts.add(face));
}

/** Schnitte des gewünschten Paars; solange es lädt (oder scheitert), die des Standards. `custom` braucht die Schrift der Instanz. */
export function useFaces(id: FaceSetId, custom?: ClubFont | null): Faces {
  useSyncExternalStore(subscribe, () => version, () => version);
  const own = useMemo(() => (id === CUSTOM_FONT && custom ? customFaces(custom) : null), [id, custom]);
  const key = own ? `custom:${own.display}:${own.w400}:${own.w700}` : id === CUSTOM_FONT ? DEFAULT_FONT_SET : id;
  useEffect(() => {
    if (own && custom) void load(key, () => loadCustom(custom, own));
    else void load(key, () => loadBundled(FILES[key as FontSetId | 'readable']));
  }, [key, own, custom]);
  if (!loaded.has(key)) return FACES[DEFAULT_FONT_SET];
  return own ?? FACES[key as FontSetId | 'readable'];
}

const SYSTEM_FALLBACK_MS = 3000;

/** true, sobald der Standard geladen ist – oder nach 3 s bzw. bei Fehler (dann mit Systemschrift weiter). */
export function useAppFonts(): boolean {
  const [ready, setReady] = useState(loaded.has(DEFAULT_FONT_SET));
  useEffect(() => {
    const id = setTimeout(() => setReady(true), SYSTEM_FALLBACK_MS);
    void load(DEFAULT_FONT_SET, () => loadBundled(FILES[DEFAULT_FONT_SET])).finally(() => setReady(true));
    return () => clearTimeout(id);
  }, []);
  return ready;
}

// ------------------------------------------------------------------------------------------------- Auflösen

const LOGICAL = new Set<string>(Object.values(FAMILY));

/** Schnitt zum Gewicht; `fontWeight` allein würde im Web Kunst-Fett erzeugen. */
export function familyFor(weight: string | number | undefined, faces: Faces = FACES[DEFAULT_FONT_SET]): string {
  const w = weight === 'bold' ? 700 : weight === 'normal' || weight == null ? 400 : Number(weight);
  return w >= 900 ? faces.w900 : w >= 700 ? faces.w700 : w >= 600 ? faces.w600 : w >= 500 ? faces.w500 : faces.w400;
}

/** Logischen Namen bzw. Gewicht in Familie und Größe des aktiven Paars übersetzen. `scale` ist der Faktor „Gut lesbar“. */
export function resolveFont(
  style: { fontFamily?: string; fontWeight?: string | number; fontSize?: number; lineHeight?: number; letterSpacing?: number },
  faces: Faces,
  scale: number,
  nested: boolean,
): { fontFamily?: string; fontWeight?: never; fontSize?: number; lineHeight?: number; letterSpacing?: number } | null {
  const { fontFamily, fontWeight } = style;
  // Fremde Familien (clubforge-Serif, Monospace) bleiben, wie sie sind
  if (fontFamily && !LOGICAL.has(fontFamily)) return null;
  const display = fontFamily === FAMILY.display;
  const f = display ? faces.displayScale : faces.bodyScale;
  const size = (n?: number) => (n == null ? undefined : Math.round(n * f * scale * 10) / 10);
  const out: { fontFamily?: string; fontSize?: number; lineHeight?: number; letterSpacing?: number } = {
    fontSize: size(style.fontSize),
    lineHeight: size(style.lineHeight),
  };
  // iOS und Android schneiden Glyphen über der Zeilenhöhe ab (große Uhrzeiten mit enger Zeile wie im Entwurf); im Web
  // ragen sie nur heraus. Darum auf Geräten mindestens 1,15 der Schriftgröße.
  if (display && Platform.OS !== 'web' && out.fontSize && out.lineHeight) out.lineHeight = Math.max(out.lineHeight, Math.ceil(out.fontSize * 1.15));
  if (display) out.fontFamily = faces.display;
  else if (fontFamily === FAMILY.regular) out.fontFamily = faces.w400;
  else if (fontFamily === FAMILY.bold) out.fontFamily = faces.w700;
  else if (fontFamily === FAMILY.black) out.fontFamily = faces.w900;
  // Verschachtelter Text erbt die Familie, solange er kein eigenes Gewicht setzt
  else if (!(nested && fontWeight == null)) out.fontFamily = familyFor(fontWeight, faces);
  return out;
}
