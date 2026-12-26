/** Logo und Wortmarke des aktiven Vereins (`useBranding`). Ohne Logo bleibt die Wortmarke in Fjalla One. */
import { Image, View } from 'react-native';
import Svg, { Circle, Path, Rect, SvgUri } from 'react-native-svg';

import { useBranding } from '../clubs/branding';
import { DESKTOP } from '../config';
import { CARD_RADIUS, useTheme } from './theme';

/**
 * Ein Logo aus einer Adresse (SVG oder Bild); gedacht für dunklen Grund. `SvgUri` holt die Datei per fetch; in der
 * Desktop-App liegt sie auf einem fremden Host ohne CORS (z. B. `/branding/` aus Caddy), dort als Bild laden.
 */
export function LogoImage({ uri, size }: { uri: string; size: number }) {
  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {/\.svg(\?|$)/i.test(uri) && !DESKTOP ? (
        <SvgUri uri={uri} width={size} height={size} />
      ) : (
        <Image source={{ uri }} style={{ width: size, height: size }} resizeMode="contain" />
      )}
    </View>
  );
}

/** Das Logo des aktiven Vereins; `null`, wenn keins konfiguriert ist. */
export function Logo({ size }: { size: number }) {
  const { logo } = useBranding();
  return logo ? <LogoImage uri={logo} size={size} /> : null;
}

/** Das Logo auf dem Seitenhintergrund: im Hellen auf dunkler Kachel, weil es für dunklen Grund gedacht (oft weiß) ist. */
export function LogoTile({ size }: { size: number }) {
  const { logo, colors } = useBranding(); // nicht `t.navy`: ein Kopf auf dem Papier setzt es auf den Seitenhintergrund (`usePaperPatch`)
  const t = useTheme();
  if (!logo || t.dark) return <Logo size={size} />;
  return (
    <View testID="logo-tile" style={{ width: size, height: size, borderRadius: CARD_RADIUS, backgroundColor: colors.light.navy, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      <LogoImage uri={logo} size={Math.round(size * 0.85)} />
    </View>
  );
}

/** Das clubforge-Logo (Ember-Bogen mit Punkt auf Tinte, wie site/favicon.svg). */
export function ClubforgeMark({ size }: { size: number }) {
  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width={size} height={size} viewBox="0 0 64 64">
        <Rect width={64} height={64} rx={14} fill="#1b1714" />
        <Path d="M44 21a17 17 0 1 0 0 22" fill="none" stroke="#f26a1b" strokeWidth={8} strokeLinecap="round" />
        <Circle cx={46} cy={32} r={5} fill="#f6f1e9" />
      </Svg>
    </View>
  );
}
