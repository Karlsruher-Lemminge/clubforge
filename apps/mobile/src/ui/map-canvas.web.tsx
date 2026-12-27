/**
 * Karte im Browser mit maplibre-gl und dem PMTiles-Protokoll. Die Bibliothek wird erst geladen, wenn die Karte in
 * Sichtweite kommt (eigenes Bundle über `import()`, samt Kartenstil); der Web-Worker liegt unter /maplibre/ (beim Export aus dem Paket
 * kopiert, gleiche Version). Jeder Fehler vor dem ersten vollständigen Laden meldet `onFail`.
 */
import type { Locale } from '@clubforge/core';
import type { GeoJSONSource, Map as MlMap, StyleSpecification } from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { useI18n } from '../i18n';
import { LABEL_FONT, lineData, MAP_PADDING, type MapCanvasProps, pointsData } from '../maps';

const WORKER_URL = '/maplibre/maplibre-gl-worker.mjs';
const LOAD_TIMEOUT_MS = 15_000;
// Das Nötigste aus maplibre-gl.css; Bedienelemente und Namensnennung zeichnet die App selbst
const CSS =
  '.maplibregl-map{position:relative;overflow:hidden;-webkit-tap-highlight-color:transparent}' +
  '.maplibregl-canvas{position:absolute;left:0;top:0}' +
  '.maplibregl-canvas-container.maplibregl-interactive{cursor:grab}' +
  '.maplibregl-canvas-container.maplibregl-interactive:active{cursor:grabbing}';

type Library = { ml: typeof import('maplibre-gl'); baseStyle: typeof import('../map-style').baseStyle };
let library: Promise<Library> | null = null;

function loadLibrary(): Promise<Library> {
  library ??= Promise.all([import('maplibre-gl'), import('pmtiles'), import('../map-style')])
    .then(([ml, pm, ms]) => {
      ml.setWorkerUrl(new URL(WORKER_URL, window.location.href).href);
      ml.addProtocol('pmtiles', new pm.Protocol().tile);
      const style = document.createElement('style');
      style.textContent = CSS;
      document.head.appendChild(style);
      return { ml, baseStyle: ms.baseStyle };
    })
    .catch((e: unknown) => {
      library = null;
      throw e;
    });
  return library;
}

const empty: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] };

function style(p: MapCanvasProps, baseStyle: Library['baseStyle'], locale: Locale): StyleSpecification {
  const base = baseStyle(p.maps, p.dark, locale);
  const cursor = p.cursor ? pointsData([{ at: p.cursor, color: p.lineColor }]) : empty;
  return {
    ...base,
    sources: {
      ...base.sources,
      'cf-line': { type: 'geojson', data: p.line?.length ? lineData(p.line) : empty },
      'cf-points': { type: 'geojson', data: pointsData(p.points ?? []) },
      'cf-cursor': { type: 'geojson', data: cursor },
    },
    layers: [
      ...base.layers,
      { id: 'cf-line-halo', type: 'line', source: 'cf-line', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': p.halo, 'line-width': 7 } },
      { id: 'cf-line', type: 'line', source: 'cf-line', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: { 'line-color': p.lineColor, 'line-width': 4 } },
      { id: 'cf-points', type: 'circle', source: 'cf-points', paint: { 'circle-radius': ['get', 'radius'], 'circle-color': ['get', 'color'], 'circle-stroke-color': p.halo, 'circle-stroke-width': 2.5 } },
      { id: 'cf-labels', type: 'symbol', source: 'cf-points', layout: { 'text-field': ['get', 'label'], 'text-font': LABEL_FONT, 'text-size': 13, 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': ['get', 'labelColor'] } },
      { id: 'cf-cursor', type: 'circle', source: 'cf-cursor', paint: { 'circle-radius': 6, 'circle-color': p.halo, 'circle-stroke-color': p.lineColor, 'circle-stroke-width': 3 } },
    ],
  };
}

export function MapCanvas(p: MapCanvasProps) {
  const { locale } = useI18n();
  const ref = useRef<View>(null);
  const map = useRef<MlMap | null>(null);
  const props = useRef(p);
  props.current = p;
  const [near, setNear] = useState(false);

  useEffect(() => {
    const el = ref.current as unknown as HTMLElement | null;
    if (!el || typeof IntersectionObserver === 'undefined') return setNear(true);
    const io = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '200px' });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const el = ref.current as unknown as HTMLElement | null;
    if (!near || !el) return;
    let live = true;
    let loaded = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const fail = () => {
      if (!live || loaded) return;
      live = false;
      clearTimeout(timer);
      map.current?.remove();
      map.current = null;
      props.current.onFail();
    };
    loadLibrary()
      .then(({ ml, baseStyle }) => {
        if (!live) return;
        const cur = props.current;
        const view = 'bounds' in cur.view ? { bounds: cur.view.bounds, fitBoundsOptions: { padding: MAP_PADDING, maxZoom: 16 } } : { center: cur.view.center, zoom: cur.view.zoom };
        const m = new ml.Map({
          container: el,
          style: style(cur, baseStyle, locale),
          ...view,
          attributionControl: false,
          interactive: cur.interactive,
          dragRotate: false,
          pitchWithRotate: false,
          touchPitch: false,
        });
        m.touchZoomRotate.disableRotation();
        map.current = m;
        timer = setTimeout(fail, LOAD_TIMEOUT_MS);
        m.on('error', fail);
        m.once('load', () => {
          loaded = true;
          clearTimeout(timer);
          // Während des Ladens bewegte Punkte nachholen
          m.getSource<GeoJSONSource>('cf-points')?.setData(pointsData(props.current.points ?? []));
        });
      })
      .catch(fail);
    return () => {
      live = false;
      clearTimeout(timer);
      map.current?.remove();
      map.current = null;
    };
    // Neu aufbauen nur bei anderem Grundstil (Hell/Dunkel, Sprache); die Linie ändert sich nicht im laufenden Betrieb
  }, [near, p.dark, p.maps, locale]);

  useEffect(() => {
    const src = map.current?.getSource<GeoJSONSource>('cf-cursor');
    src?.setData(p.cursor ? pointsData([{ at: p.cursor, color: p.lineColor }]) : empty);
  }, [p.cursor, p.lineColor]);

  useEffect(() => {
    map.current?.getSource<GeoJSONSource>('cf-points')?.setData(pointsData(p.points ?? []));
  }, [p.points]);

  useEffect(() => {
    const { view } = props.current;
    if (p.fitKey !== undefined && 'bounds' in view) map.current?.fitBounds(view.bounds, { padding: MAP_PADDING, maxZoom: 16 });
  }, [p.fitKey]);

  return <View ref={ref} accessibilityRole="image" accessibilityLabel={p.label} testID="map-canvas" style={p.fill ? { flex: 1 } : { height: p.height, width: '100%' }} />;
}
