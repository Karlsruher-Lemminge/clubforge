/**
 * Breitenstufen als Hooks (Werte und Regeln in core, `packages/core/src/layout.ts`, SPEC-darstellung § 1.1). Grundlage ist
 * `useWindowDimensions`, nie der Gerätetyp.
 */
import { DESKTOP_MIN, formColumns, TABLET_MIN, weekSide, widthClass, type WidthClass } from '@clubforge/core';
import { useWindowDimensions } from 'react-native';

export function useWidthClass(): WidthClass {
  return widthClass(useWindowDimensions().width);
}

/** Tablet oder breiter. */
export function useAtLeastTablet(): boolean {
  return useWindowDimensions().width >= TABLET_MIN;
}

/** Desktop: Seitenleiste statt Reiterleiste. */
export function useDesktop(): boolean {
  return useWindowDimensions().width >= DESKTOP_MIN;
}

/** Abschnitte eines Formulars in zwei Spalten (Termin, Neuigkeit). */
export function useFormColumns(): boolean {
  return formColumns(useWindowDimensions().width);
}

/** Wochenansicht mit Monatsblatt und Legende links (sonst die Legende über den Tagen). */
export function useWeekSide(): boolean {
  return weekSide(useWindowDimensions().width);
}
