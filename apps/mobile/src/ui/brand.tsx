/** Logo und Wortmarke des Vereins aus der Konfiguration (`CLUB`). Ohne Logo bleibt die Wortmarke in Fjalla One. */
import { Image, View } from 'react-native';
import { SvgUri } from 'react-native-svg';

import { CLUB } from '../config';

/** Das Logo ist für dunklen Grund (Navy) gedacht; `null`, wenn keins konfiguriert ist. */
export function Logo({ size }: { size: number }) {
  const logo = CLUB.logo;
  if (!logo) return null;
  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {/\.svg(\?|$)/i.test(logo) ? (
        <SvgUri uri={logo} width={size} height={size} />
      ) : (
        <Image source={{ uri: logo }} style={{ width: size, height: size }} resizeMode="contain" />
      )}
    </View>
  );
}
