/** Stil der Grundkarte (SPEC.md § 8.8): Protomaps-Basemap, im Web erst zusammen mit maplibre-gl geladen. */
import type { ClubMaps, Locale } from '@clubforge/core';
import { layers, namedFlavor } from '@protomaps/basemaps';
import type { StyleSpecification } from 'maplibre-gl';

const BASEMAP = 'protomaps';

/**
 * Stil der Grundkarte (hell oder dunkel). `lang` ist `de` oder `en` (Protomaps fällt auf `name` bzw. `name:en` zurück).
 * Ohne Angabe bleibt Deutsch, damit Aufrufer außerhalb dieser Dateien nicht umgebaut werden müssen.
 * Die Namensnennung zeichnet die App selbst (`map-attribution`), nicht der Stil.
 */
export function baseStyle(maps: ClubMaps, dark: boolean, locale: Locale = 'de'): StyleSpecification {
  const flavor = dark ? 'dark' : 'light';
  return {
    version: 8,
    glyphs: maps.glyphs,
    sprite: `${maps.sprite}/${flavor}`,
    sources: { [BASEMAP]: { type: 'vector', url: `pmtiles://${maps.pmtiles}` } },
    layers: layers(BASEMAP, namedFlavor(flavor), { lang: locale }),
  };
}
