/** Logo und Wortmarke des aktiven Vereins (`useBranding`). Ohne Logo bleibt die Wortmarke in Fjalla One. */
import { Image, View } from 'react-native';
import { SvgUri } from 'react-native-svg';

import { useBranding } from '../clubs/branding';

/** Ein Logo aus einer Adresse (SVG oder Bild); gedacht für dunklen Grund. */
export function LogoImage({ uri, size }: { uri: string; size: number }) {
  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {/\.svg(\?|$)/i.test(uri) ? (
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
