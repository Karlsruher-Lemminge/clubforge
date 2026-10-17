/**
 * Karte in den Apps mit MapLibre Native (`@maplibre/maplibre-react-native`, liest `pmtiles://` selbst). Braucht einen
 * neuen App-Build (native Abhängigkeit, Config-Plugin in app.config.ts). Scheitert der Stil, meldet `onFail`.
 */
import { Camera, GeoJSONSource, Layer, Map, type StyleSpecification } from '@maplibre/maplibre-react-native';
import { useMemo } from 'react';

import { useI18n } from '../i18n';
import { lineData, MAP_PADDING, type MapCanvasProps, pointsData } from '../maps';
import { baseStyle } from '../map-style';

const pad = { top: MAP_PADDING, right: MAP_PADDING, bottom: MAP_PADDING, left: MAP_PADDING };

export function MapCanvas(p: MapCanvasProps) {
  const { locale } = useI18n();
  // Gleicher Stil wie im Web; maplibre-gl bringt eine neuere Fassung der Stil-Typen mit, inhaltlich identisch
  const mapStyle = useMemo(() => baseStyle(p.maps, p.dark, locale) as unknown as StyleSpecification, [p.maps, p.dark, locale]);
  const initial = 'bounds' in p.view ? { bounds: p.view.bounds, padding: pad } : { center: p.view.center, zoom: p.view.zoom };
  return (
    <Map
      testID="map-canvas"
      accessibilityLabel={p.label}
      style={p.fill ? { flex: 1 } : { height: p.height, width: '100%' }}
      mapStyle={mapStyle}
      attribution={false}
      logo={false}
      compass={false}
      dragPan={p.interactive}
      touchZoom={p.interactive}
      doubleTapZoom={p.interactive}
      doubleTapHoldZoom={p.interactive}
      touchRotate={false}
      touchPitch={false}
      onDidFailLoadingMap={() => p.onFail()}
    >
      <Camera initialViewState={initial} maxZoom={17} />
      {p.line?.length ? (
        <GeoJSONSource id="cf-line" data={lineData(p.line)}>
          <Layer id="cf-line-halo" type="line" layout={{ 'line-join': 'round', 'line-cap': 'round' }} paint={{ 'line-color': p.halo, 'line-width': 7 }} />
          <Layer id="cf-line" type="line" layout={{ 'line-join': 'round', 'line-cap': 'round' }} paint={{ 'line-color': p.lineColor, 'line-width': 4 }} />
        </GeoJSONSource>
      ) : null}
      <GeoJSONSource id="cf-points" data={pointsData(p.points ?? [])}>
        <Layer id="cf-points" type="circle" paint={{ 'circle-radius': 7, 'circle-color': ['get', 'color'], 'circle-stroke-color': p.halo, 'circle-stroke-width': 2.5 }} />
      </GeoJSONSource>
      <GeoJSONSource id="cf-cursor" data={pointsData(p.cursor ? [{ at: p.cursor, color: p.lineColor }] : [])}>
        <Layer id="cf-cursor" type="circle" paint={{ 'circle-radius': 6, 'circle-color': p.halo, 'circle-stroke-color': p.lineColor, 'circle-stroke-width': 3 }} />
      </GeoJSONSource>
    </Map>
  );
}
