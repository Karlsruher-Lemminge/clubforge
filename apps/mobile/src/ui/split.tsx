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
import { createContext, type ReactNode, useContext } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { useCalendarMode } from './calendar/mode';
import { EmptyState, HeaderBrand, HeaderExtras, HeaderSync, NarrowPane } from './kit';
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
 * nicht.
 */
export function useSelectedId(section: Exclude<SplitSection, '/kalender'>, fixed: readonly string[] = []): string | null {
  const path = usePathname();
  const split = useInListPane();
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
  if (!section) return <>{children}</>;
  const { list, detail } = splitWidths(width, section);
  return (
    <InSplit.Provider value={detail}>
      <View testID={SPLIT_TEST_IDS[section]} style={{ flex: 1, flexDirection: 'row', backgroundColor: t.bg }}>
        <View testID="split-list" style={{ width: list, borderRightWidth: 1, borderRightColor: t.divider }}>
          <NarrowPane.Provider value key={section}>
            {lists[section]}
          </NarrowPane.Provider>
        </View>
        <View testID="split-detail" style={{ flex: 1, minWidth: 0 }}>
          <HeaderBrand.Provider value={null}>
            <HeaderExtras.Provider value={null}>
            <HeaderSync.Provider value={null}>
              {children}
            </HeaderSync.Provider>
            </HeaderExtras.Provider>
          </HeaderBrand.Provider>
        </View>
      </View>
    </InSplit.Provider>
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
