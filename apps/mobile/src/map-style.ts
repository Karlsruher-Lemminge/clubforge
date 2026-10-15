/** Stil der Grundkarte (SPEC.md § 8.8): Protomaps-Basemap, im Web erst zusammen mit maplibre-gl geladen. */
import type { ClubMaps } from '@clubforge/core';
import { layers, namedFlavor } from '@protomaps/basemaps';
import type { StyleSpecification } from 'maplibre-gl';

const BASEMAP = 'protomaps';

/** Stil der Grundkarte (hell oder dunkel); die Namensnennung zeigt die App selbst unter der Karte. */
export function baseStyle(maps: ClubMaps, dark: boolean): StyleSpecification {
  const flavor = dark ? 'dark' : 'light';
  return {
    version: 8,
    glyphs: maps.glyphs,
    sprite: `${maps.sprite}/${flavor}`,
    sources: { [BASEMAP]: { type: 'vector', url: `pmtiles://${maps.pmtiles}` } },
    layers: layers(BASEMAP, namedFlavor(flavor), { lang: 'de' }),
  };
}
