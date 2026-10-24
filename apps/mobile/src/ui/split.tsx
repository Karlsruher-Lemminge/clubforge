/**
 * Zweispaltige Ansicht ab Tablet-Breite (SPEC-darstellung § 1.1): Chats, Gruppen und Mitglieder zeigen links die Liste
 * und rechts die gewählte Seite. Die Adressen bleiben dieselben (`/chats/<id>`, `/rudel/<id>`, `/verzeichnis/<id>`); das
 * Layout des Bereichs (`app/<bereich>/_layout.tsx`) stellt die Liste daneben, die Seite selbst ändert sich nicht.
 *
 * Am Tablet (ohne Seitenleiste) bringt der Rahmen Sync-Status, Suche und Glocke in jede Kopfzeile. Zweispaltig stehen
 * sie nur einmal, im Kopf der Liste; die rechte Seite bekommt keine (sonst gäbe es dieselben Knöpfe doppelt).
 */
import { listPaneWidth, splitAvailable } from '@clubforge/core';
import { Slot, usePathname } from 'expo-router';
import { createContext, type ReactNode, useContext } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { EmptyState, HeaderBrand, HeaderExtras, NarrowPane } from './kit';
import { useTheme } from './theme';

/** Bereiche mit Liste links; der Rahmen färbt bei ihnen den Streifen der Statusleiste wie eine Reiter-Seite. */
export const SPLIT_SECTIONS = ['/chats', '/rudel', '/verzeichnis'] as const;

export const isSplitPath = (path: string) => SPLIT_SECTIONS.some((s) => path === s || path.startsWith(`${s}/`));

const InSplit = createContext(false);

/** Die Seite steht rechts neben ihrer Liste (dann zeigt die Übersicht des Bereichs nur einen Hinweis). */
export const useInSplit = () => useContext(InSplit);
/** Inhalt der schmalen Liste links: Kopfzeilen rechnen mit wenig Platz. */
export const useInListPane = () => useContext(NarrowPane);

export function useSplitAvailable(): boolean {
  return splitAvailable(useWindowDimensions().width);
}

/**
 * Gewählte ID in der Liste: zweiter Teil des Pfads (`/chats/<id>`), nur zweispaltig. Feste Unterseiten wie `neu` zählen
 * nicht.
 */
export function useSelectedId(section: (typeof SPLIT_SECTIONS)[number], fixed: readonly string[] = []): string | null {
  const path = usePathname();
  const split = useInListPane();
  if (!split || !path.startsWith(`${section}/`)) return null;
  const id = path.slice(section.length + 1).split('/')[0];
  return id && !fixed.includes(id) ? id : null;
}

export function SplitLayout({ list, testID }: { list: ReactNode; testID: string }) {
  const t = useTheme();
  const { width } = useWindowDimensions();
  if (!splitAvailable(width)) return <Slot />;
  return (
    <InSplit.Provider value>
      <View testID={testID} style={{ flex: 1, flexDirection: 'row', backgroundColor: t.bg }}>
        <View testID="split-list" style={{ width: listPaneWidth(width), borderRightWidth: 1, borderRightColor: t.divider }}>
          <NarrowPane.Provider value>{list}</NarrowPane.Provider>
        </View>
        <View testID="split-detail" style={{ flex: 1, minWidth: 0 }}>
          <HeaderBrand.Provider value={null}>
            <HeaderExtras.Provider value={null}>
              <Slot />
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
