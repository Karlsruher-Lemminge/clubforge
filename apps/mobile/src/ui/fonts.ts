/** Schriften: Fjalla One (nur 400) für Titel und Zahlen, Lato für alles andere. Gebündelt, kein CDN zur Laufzeit. */
import { FjallaOne_400Regular } from '@expo-google-fonts/fjalla-one';
import { Lato_400Regular, Lato_700Bold, Lato_900Black } from '@expo-google-fonts/lato';
import { useFonts } from 'expo-font';
import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

export const FAMILY = {
  display: 'FjallaOne_400Regular',
  regular: 'Lato_400Regular',
  bold: 'Lato_700Bold',
  black: 'Lato_900Black',
} as const;

/**
 * Serif der clubforge-Marke (Überschriften wie auf der Webseite, dort Iowan Old Style/Palatino/Georgia): Systemschrift,
 * nichts gebündelt. Wird mit `fontWeight: '700'` gesetzt; Vereine behalten Fjalla One und Lato.
 */
export const SERIF = Platform.select({ ios: 'Iowan Old Style', android: 'serif', default: 'Georgia, "Iowan Old Style", Palatino, serif' });

/** Schriftgrößen-Skala. */
export const FS = { xs: 12, sm: 13, md: 15, lg: 17, xl: 21, xxl: 28, xxxl: 36 } as const;

const SYSTEM_FALLBACK_MS = 3000;

/** true, sobald die Schriften geladen sind – oder nach 3 s bzw. bei Fehler (dann mit Systemschrift weiter). */
export function useAppFonts(): boolean {
  const [loaded, error] = useFonts({
    [FAMILY.display]: FjallaOne_400Regular,
    [FAMILY.regular]: Lato_400Regular,
    [FAMILY.bold]: Lato_700Bold,
    [FAMILY.black]: Lato_900Black,
  });
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setTimedOut(true), SYSTEM_FALLBACK_MS);
    return () => clearTimeout(id);
  }, []);
  return loaded || !!error || timedOut;
}

/** Familie zum Gewicht: Lato gibt es als eigene Schnitte, `fontWeight` allein würde im Web Kunst-Fett erzeugen. */
export function familyFor(weight: string | number | undefined): string {
  const w = weight === 'bold' ? 700 : weight === 'normal' || weight == null ? 400 : Number(weight);
  return w >= 900 ? FAMILY.black : w >= 600 ? FAMILY.bold : FAMILY.regular;
}
