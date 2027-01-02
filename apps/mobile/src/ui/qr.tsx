/** QR-Code auf dem Bildschirm, immer schwarz auf weiß: Umgekehrte Farben lesen viele Geräte nicht. */
import { QUIET, qrImage } from '@clubforge/core';
import { useMemo } from 'react';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';

/** Ein Bildschirm hat keine Flecken: lieber größere Kästchen als viel Fehlertoleranz */
const SCREEN = 97;

export function QrCode({ testID, content, label, size = 360 }: { testID: string; content: string; label: string; size?: number }) {
  const qr = useMemo(() => qrImage(content, SCREEN), [content]);
  if (!qr) return null;
  const n = qr.size + 2 * QUIET;
  return (
    <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={label} style={{ width: '100%', maxWidth: size, aspectRatio: 1, backgroundColor: '#fff', alignSelf: 'center' }}>
      <Svg width="100%" height="100%" viewBox={`${-QUIET} ${-QUIET} ${n} ${n}`}>
        <Path d={qr.path} fill="#000" />
      </Svg>
    </View>
  );
}
