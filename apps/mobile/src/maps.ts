/**
 * Karten (SPEC.md § 8.8): Grundkarte aus der PMTiles-Datei des Vereinsservers, Schriften und Symbole ebenfalls von
 * dort (Manifest `maps`), Beschriftung in der Sprache der Oberfläche (Standard Deutsch). Kacheln werden nicht synchronisiert: ohne Verbindung oder ohne
 * Kacheln zeigt die App die Linie ohne Hintergrund. Die Darstellung steckt in `ui/map-canvas.web.tsx` (maplibre-gl)
 * und `ui/map-canvas.native.tsx` (MapLibre Native), der Stil in `map-style.ts` (im Web erst mit der Karte geladen).
 */
import type { Bounds, ClubMaps, LonLat } from '@clubforge/core';
import { useStatus } from '@powersync/react';

import { useSession } from './session';

/** Karte nutzbar: Der Server hat Kacheln und die Verbindung steht; sonst null (Linie ohne Hintergrund). */
export function useMaps(): ClubMaps | null {
  const { club } = useSession();
  const { connected } = useStatus();
  const maps = club.manifest?.maps;
  return connected && maps ? maps : null;
}

export interface MapPoint {
  at: LonLat;
  color: string;
}

/** Eine Karte ohne Bedienelemente; Linie, Punkte und der Punkt aus dem Höhenprofil liegen über der Grundkarte. */
export interface MapCanvasProps {
  maps: ClubMaps;
  dark: boolean;
  /** Ausschnitt: Rechteck (Strecke) oder Mittelpunkt mit Zoom (Ort) */
  view: { bounds: Bounds } | { center: LonLat; zoom: number };
  line?: LonLat[];
  points?: MapPoint[];
  /** Position aus dem Höhenprofil */
  cursor?: LonLat | null;
  lineColor: string;
  /** Rand um Linie und Punkte (Kontrast zur Grundkarte) */
  halo: string;
  interactive: boolean;
  /** Nur bei `fill` = false */
  height?: number;
  fill?: boolean;
  label: string;
  /** Laden fehlgeschlagen (keine Kacheln, kein WebGL, Zeitüberschreitung): Rückfall auf die Linie ohne Hintergrund */
  onFail(): void;
}

export const MAP_PADDING = 28;

export const lineData = (line: LonLat[]): GeoJSON.Feature => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: line } });

export const pointsData = (points: MapPoint[]): GeoJSON.FeatureCollection => ({
  type: 'FeatureCollection',
  features: points.map((p) => ({ type: 'Feature', properties: { color: p.color }, geometry: { type: 'Point', coordinates: p.at } })),
});
