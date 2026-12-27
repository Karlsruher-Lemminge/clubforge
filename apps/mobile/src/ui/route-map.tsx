/**
 * Strecken und Orte auf der Karte (SPEC.md § 8.8, F-EVT-09/11): Strecke mit Start/Ziel und dem Punkt aus dem
 * Höhenprofil, Vollbild; Ort mit Marker und „Route planen“ (Kartenapp des Systems, nichts eingebettet). Ohne Kacheln,
 * ohne Verbindung oder bei einem Fehler der Karte: Linie ohne Hintergrund wie bisher.
 */
import { boundsOf, boundsWithPlace, type LonLat, lineCumulative, parseLine, parseProfile, positionAtDistance, projectLine, routePlanUrl } from '@clubforge/core';
import { StatusBar } from 'expo-status-bar';
import { useMemo, useState } from 'react';
import { Linking, Platform, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from './insets';
import Svg, { Circle, Path } from 'react-native-svg';

import { useI18n } from '../i18n';
import { useMaps } from '../maps';
import { Maximize, X } from './icons';
import { Button, Text } from './kit';
import { MapCanvas } from './map-canvas';
import { AppModal } from './modal';
import { focusRing, RADIUS, useTheme } from './theme';

const LINE_W = 320;
const LINE_H = 200;
const MAP_H = 220;

/**
 * Linie der Strecke mit Start (grün) und Ziel (Signalfarbe) als SVG; ohne Marker, wenn Start und Ziel ausgeblendet sind.
 * `color` für Flächen, auf denen die Hauptfarbe nicht trägt (Kopf des besten Suchtreffers), `weight` (in Einheiten der
 * 320er-Fläche) für kleine Vorschauen, in denen 3 nur ein Haarstrich wäre.
 */
export function RouteLine({
  line,
  height = LINE_H,
  label,
  markers = true,
  color,
  weight = 3,
}: {
  line: string | null;
  height?: number;
  label: string;
  markers?: boolean;
  color?: string;
  weight?: number;
}) {
  const t = useTheme();
  const shape = projectLine(parseLine(line), LINE_W, LINE_H, 14);
  if (!shape.d) return null;
  return (
    <Svg width="100%" height={height} viewBox={`0 0 ${LINE_W} ${LINE_H}`} accessibilityLabel={label} testID="route-line">
      <Path d={shape.d} stroke={color ?? t.primary} strokeWidth={weight} strokeLinejoin="round" strokeLinecap="round" fill="none" />
      {markers && shape.end ? <Circle cx={shape.end[0]} cy={shape.end[1]} r={6} fill={t.signal} stroke={t.surface} strokeWidth={2} /> : null}
      {markers && shape.start ? <Circle cx={shape.start[0]} cy={shape.start[1]} r={6} fill={t.going} stroke={t.surface} strokeWidth={2} /> : null}
    </Svg>
  );
}

/** Namensnennung der Kartendaten (ODbL): immer sichtbar, nicht einklappbar; tippen öffnet die Lizenzseite. */
export function Attribution({ text, url }: { text: string; url: string | null }) {
  const t = useTheme();
  return (
    <Pressable
      testID="map-attribution"
      accessibilityRole={url ? 'link' : 'text'}
      disabled={!url}
      onPress={() => url && void Linking.openURL(url)}
      style={{ position: 'absolute', right: 0, bottom: 0, paddingHorizontal: 6, paddingVertical: 2, borderTopLeftRadius: RADIUS, backgroundColor: t.dark ? 'rgba(0,0,0,0.6)' : 'rgba(255,255,255,0.8)' }}
    >
      <Text style={{ fontSize: 11, color: t.text }}>{text}</Text>
    </Pressable>
  );
}

function MapIconButton({ label, onPress, icon: Icon, testID }: { label: string; onPress: () => void; icon: typeof X; testID: string }) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed, ...st }) => [
        { position: 'absolute', top: 8, right: 8, width: 40, height: 40, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center', backgroundColor: t.bg },
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.8 },
      ]}
    >
      <Icon size={20} color={t.text} strokeWidth={1.8} />
    </Pressable>
  );
}

export interface RouteMapProps {
  line: string | null;
  profile: string | null;
  /** Start und Ziel ausgeblendet (`route.trimmed_m` > 0): keine Marker */
  trimmed: boolean;
  title: string;
  /** Distanz im Höhenprofil (m ab Start) oder null */
  cursorM: number | null;
  /** Höhe der Karte (Standard 220) */
  height?: number;
  /** Treffpunkt des Termins; liegt er in der Nähe, zeigt ihn dieselbe Karte (`boundsWithPlace`). */
  place?: LonLat | null;
  /** Ohne eigene Rundung, wenn die Karte oben in einer Fläche sitzt, die schon rundet (Termin-Detail). */
  bare?: boolean;
}

/** Strecke auf der Grundkarte; ohne Karte die Linie ohne Hintergrund. */
export function RouteMap({ line: raw, profile, trimmed, title, cursorM, height = MAP_H, bare, place }: RouteMapProps) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const maps = useMaps();
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState(false);
  const [full, setFull] = useState(false);
  const line = useMemo(() => parseLine(raw), [raw]);
  const cum = useMemo(() => lineCumulative(line), [line]);
  const totalM = useMemo(() => {
    const p = parseProfile(profile);
    return p.length >= 2 ? p[p.length - 1][0] - p[0][0] : 0;
  }, [profile]);
  const shared = place ? boundsWithPlace(line, place) : null;
  const bounds = shared ?? boundsOf(line);
  const label = tr('maps.routeOf', { title });
  if (!maps || failed || !bounds) return <RouteLine line={raw} label={label} markers={!trimmed} height={Math.min(LINE_H, height)} />;

  const cursor = cursorM === null ? null : positionAtDistance(line, cum, cursorM, totalM);
  const points = trimmed || line.length < 2 ? [] : [{ at: line[line.length - 1], color: t.signal }, { at: line[0], color: t.going }];
  // Treffpunkt zuletzt und in Textfarbe: oft liegt er genau auf dem Start
  if (shared && place) points.push({ at: place, color: t.text });
  const canvas = (interactive: boolean) => (
    <MapCanvas
      maps={maps}
      dark={t.dark}
      view={{ bounds }}
      line={line}
      points={points}
      cursor={cursor}
      lineColor={t.primary}
      halo={t.surface}
      interactive={interactive}
      height={height}
      fill={interactive}
      label={label}
      onFail={() => setFailed(true)}
    />
  );
  return (
    <View testID="route-map" style={{ borderRadius: bare ? 0 : RADIUS, overflow: 'hidden', backgroundColor: t.surface2 }}>
      {canvas(false)}
      <Attribution text={maps.attribution} url={maps.attribution_url} />
      <MapIconButton testID="route-map-fullscreen" label={tr('maps.fullscreen')} icon={Maximize} onPress={() => setFull(true)} />
      <AppModal visible={full} animationType="fade" onRequestClose={() => setFull(false)}>
        <View testID="route-map-full" style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top, paddingRight: insets.right, paddingBottom: insets.bottom, paddingLeft: insets.left }}>
          {/* Die Karte reicht bis an die helle Uhrzeit des Kopfs: Statusleiste passend zum Thema der Karte */}
          <StatusBar style={t.dark ? 'light' : 'dark'} />
          {canvas(true)}
          <View style={{ position: 'absolute', right: insets.right, bottom: insets.bottom, left: insets.left, height: 24 }} pointerEvents="box-none">
            <Attribution text={maps.attribution} url={maps.attribution_url} />
          </View>
          <View style={{ position: 'absolute', top: insets.top, right: insets.right, width: 56, height: 56 }}>
            <MapIconButton testID="route-map-close" label={tr('maps.closeFullscreen')} icon={X} onPress={() => setFull(false)} />
          </View>
        </View>
      </AppModal>
    </View>
  );
}

const platform = Platform.OS === 'ios' ? 'ios' : Platform.OS === 'android' ? 'android' : 'web';

/** Ort: Zoomstufe der kleinen Karte (15 zeigte nur das Gebäude, ohne Straßen zur Orientierung). */
const PLACE_ZOOM = 13.5;

/** „Route planen“ in der Kartenapp des Systems. */
export function planRoute(name: string, lat: number, lon: number): void {
  void Linking.openURL(routePlanUrl(platform, lat, lon, name, platform === 'web' && typeof navigator !== 'undefined' ? navigator.userAgent : ''));
}

/** Ort mit Koordinaten (Vereinsort, Treffpunkt): kleine Karte mit Marker, darunter „Route planen“ (`plan`). */
export function PlaceMap({ name, lat, lon, testID = 'place-map', plan = true }: { name: string; lat: number; lon: number; testID?: string; plan?: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const maps = useMaps();
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState(false);
  const [full, setFull] = useState(false);
  const at: LonLat = [lon, lat];
  // Ohne Kacheln bleibt sonst eine leere Lücke
  if (!plan && (!maps || failed)) return null;
  return (
    <View testID={testID} style={{ gap: 8 }}>
      {maps && !failed ? (
        <View style={{ borderRadius: RADIUS, overflow: 'hidden', backgroundColor: t.surface2 }}>
          {/* Klein mit Umgebung (Ortsteil, Straßen ringsum); zum Zoomen und Verschieben als Vollbild wie die Strecke */}
          <MapCanvas
            maps={maps}
            dark={t.dark}
            view={{ center: at, zoom: PLACE_ZOOM }}
            points={[{ at, color: t.signal }]}
            lineColor={t.primary}
            halo={t.surface}
            interactive={false}
            height={150}
            label={tr('maps.place', { name })}
            onFail={() => setFailed(true)}
          />
          <Attribution text={maps.attribution} url={maps.attribution_url} />
          <MapIconButton testID="place-map-fullscreen" label={tr('maps.fullscreen')} icon={Maximize} onPress={() => setFull(true)} />
          <AppModal visible={full} animationType="fade" onRequestClose={() => setFull(false)}>
            <View testID="place-map-full" style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top, paddingRight: insets.right, paddingBottom: insets.bottom, paddingLeft: insets.left }}>
              {/* Die Karte reicht bis an die helle Uhrzeit des Kopfs: Statusleiste passend zum Thema der Karte */}
              <StatusBar style={t.dark ? 'light' : 'dark'} />
              <MapCanvas
                maps={maps}
                dark={t.dark}
                view={{ center: at, zoom: PLACE_ZOOM + 1 }}
                points={[{ at, color: t.signal }]}
                lineColor={t.primary}
                halo={t.surface}
                interactive
                fill
                height={150}
                label={tr('maps.place', { name })}
                onFail={() => setFull(false)}
              />
              <View style={{ position: 'absolute', right: insets.right, bottom: insets.bottom, left: insets.left, height: 24 }} pointerEvents="box-none">
                <Attribution text={maps.attribution} url={maps.attribution_url} />
              </View>
              <View style={{ position: 'absolute', top: insets.top, right: insets.right, width: 56, height: 56 }}>
                <MapIconButton testID="place-map-close" label={tr('maps.closeFullscreen')} icon={X} onPress={() => setFull(false)} />
              </View>
            </View>
          </AppModal>
        </View>
      ) : null}
      {plan ? (
        <View style={{ flexDirection: 'row' }}>
          <Button testID="place-route" kind="secondary" label={tr('maps.plan')} onPress={() => planRoute(name, lat, lon)} />
        </View>
      ) : null}
    </View>
  );
}
