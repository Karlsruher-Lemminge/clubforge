/**
 * Zweispaltige Ansicht ab Tablet-Breite (SPEC-darstellung § 1.1): Chats, Gruppen, Mitglieder und die Kalenderliste zeigen links
 * die Liste und rechts die gewählte Seite. Die Adressen bleiben dieselben (`/chats/<id>`, `/rudel/<id>`, `/verzeichnis/<id>`,
 * `/termin/<id>`); welche dazugehören, steht in core (`split.ts`). Der Rahmen im Wurzel-Layout (`SplitFrame`) stellt die Liste
 * daneben, die Seite selbst ändert sich nicht. Bewusst kein
 * `_layout.tsx` je Bereich: ein eigener Navigator je Bereich verlor beim Wechsel in einen anderen Bereich seinen
 * Verlauf („zurück“ aus einer Umfrage landete in der Gruppenliste statt in der Gruppe).
 *
 * Am Tablet (ohne Seitenleiste) bringt der Rahmen Sync-Status, Suche und Glocke in jede Kopfzeile. Zweispaltig stehen
 * sie nur einmal, im Kopf der Liste; die rechte Seite bekommt keine (sonst gäbe es dieselben Knöpfe doppelt).
 */
import { calendarDetailId, type SplitSection, splitAvailable, splitSection, splitWidths } from '@clubforge/core';
import { usePathname } from 'expo-router';
import { createContext, type ReactNode, useContext, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { useCalendarMode } from './calendar/mode';
import { EmptyState, HeaderBrand, HeaderExtras, HeaderSync, NarrowPane } from './kit';
import { LAST_OPENED, useStored } from './remember';
import { useTheme } from './theme';

/** Bereich der offenen Seite mit Liste daneben, sonst null (zu schmal, anderer Bereich, Kalender als Woche oder Monat). */
export function useSplitSection(): SplitSection | null {
  const { width } = useWindowDimensions();
  const [mode] = useCalendarMode();
  const section = splitSection(usePathname(), mode);
  return splitAvailable(width) ? section : null;
}

/** Breite der rechten Spalte; null, wenn die Seite allein steht. */
const InSplit = createContext<number | null>(null);

/** Die Seite steht rechts neben ihrer Liste (dann zeigt die Übersicht des Bereichs nur einen Hinweis). */
export const useInSplit = () => useContext(InSplit) !== null;
/** Inhalt der schmalen Liste links: Kopfzeilen rechnen mit wenig Platz. */
export const useInListPane = () => useContext(NarrowPane);

/** Platz der Seite selbst: neben einer Liste deren Spalte, sonst das Fenster. */
export function useDetailWidth(): number {
  const { width } = useWindowDimensions();
  return useContext(InSplit) ?? width;
}

/** Kalenderliste links und so schmal, dass sie wie am Handy aufgebaut sein muss. */
export function useCompactPane(): boolean {
  const { width } = useWindowDimensions();
  return useInListPane() && splitWidths(width, '/kalender').list < 560;
}

/**
 * Gewählte ID in der Liste: zweiter Teil des Pfads (`/chats/<id>`), nur zweispaltig. Feste Unterseiten wie `neu` zählen
 * nicht. In Gruppen und Mitgliedern gilt auf der Übersicht selbst die zuletzt geöffnete, die dann rechts steht (`RestingPane`).
 */
export function useSelectedId(section: Exclude<SplitSection, '/kalender'>, fixed: readonly string[] = []): string | null {
  const path = usePathname();
  const split = useInListPane();
  const [last] = useStored<string>(section === '/chats' ? '' : LAST_OPENED[section]);
  if (split && section !== '/chats' && path === section) return last ?? null;
  if (!split || !path.startsWith(`${section}/`)) return null;
  const id = path.slice(section.length + 1).split('/')[0];
  return id && !fixed.includes(id) ? id : null;
}

/** Kennzeichnung der Zeile, die rechts daneben offen steht (Web: aria-current, sonst „ausgewählt“). */
export const currentRow = (on: boolean | undefined) => (on ? { accessibilityState: { selected: true }, ...({ 'aria-current': 'true' } as object) } : null);

/** Rechts geöffneter Termin bzw. geöffnete Vorschau, für die Kalenderliste. */
export function useSelectedOccurrence(): string | null {
  const id = calendarDetailId(usePathname());
  return useInListPane() ? id : null;
}

const SPLIT_TEST_IDS: Record<SplitSection, string> = {
  '/chats': 'chats-split',
  '/rudel': 'rudel-split',
  '/verzeichnis': 'directory-split',
  '/kalender': 'calendar-split',
};

/** Rahmen um die Seite: in den Bereichen mit Liste ab Tablet-Breite die Liste links daneben, sonst nur die Seite. */
export function SplitFrame({ lists, children }: { lists: Record<SplitSection, ReactNode>; children: ReactNode }) {
  const t = useTheme();
  const { width } = useWindowDimensions();
  const section = useSplitSection();
  const outer = { brand: useContext(HeaderBrand), extras: useContext(HeaderExtras), sync: useContext(HeaderSync) };
  const widths = section ? splitWidths(width, section) : null;
  // Mit und ohne Liste derselbe Baum: Beim Drehen kommt links nur die Liste dazu, die Seite behält ihre Eingaben
  return (
    <InSplit.Provider value={widths?.detail ?? null}>
      <View testID={section ? SPLIT_TEST_IDS[section] : undefined} style={{ flex: 1, flexDirection: 'row', backgroundColor: t.bg }}>
        {section && widths ? (
          <View testID="split-list" style={{ width: widths.list, borderRightWidth: 1, borderRightColor: t.divider }}>
            <NarrowPane.Provider value key={section}>
              {lists[section]}
            </NarrowPane.Provider>
          </View>
        ) : null}
        <View testID={section ? 'split-detail' : undefined} style={{ flex: 1, minWidth: 0 }}>
          <HeaderBrand.Provider value={section ? null : outer.brand}>
            <HeaderExtras.Provider value={section ? null : outer.extras}>
              <HeaderSync.Provider value={section ? null : outer.sync}>{children}</HeaderSync.Provider>
            </HeaderExtras.Provider>
          </HeaderBrand.Provider>
        </View>
      </View>
    </InSplit.Provider>
  );
}

/**
 * Zuletzt geöffnete Gruppe oder Person neben der Liste (wie die Unterhaltung in den Chats). Sie steht nur da: Neues im Kanal
 * bleibt ungelesen, bis jemand rechts etwas antippt oder schreibt.
 */
export function RestingPane({ section, empty, children }: { section: keyof typeof LAST_OPENED; empty: string; children: (id: string, resting: boolean) => ReactNode }) {
  const [last] = useStored<string>(LAST_OPENED[section]);
  const [touched, setTouched] = useState(false);
  if (!last) return <SplitEmpty>{empty}</SplitEmpty>;
  return (
    <View
      testID="split-resting"
      style={{ flex: 1 }}
      // Nur zusehen, nie übernehmen: der Tipp geht an die Seite
      onStartShouldSetResponderCapture={() => {
        setTouched(true);
        return false;
      }}
      {...({ onFocus: () => setTouched(true) } as object)}
    >
      {children(last, !touched)}
    </View>
  );
}

/** Rechte Spalte, solange nichts gewählt ist. */
export function SplitEmpty({ children }: { children: string }) {
  const t = useTheme();
  return (
    <View testID="split-empty" style={{ flex: 1, justifyContent: 'center', backgroundColor: t.bg }}>
      <EmptyState>{children}</EmptyState>
    </View>
  );
}
