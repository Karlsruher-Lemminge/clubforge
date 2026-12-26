/** Sicherheitsabstände der App: wie die des Systems, dazu die Fensterknöpfe am iPad (core `window-controls.ts`). */
import { windowControlsInset } from '@clubforge/core';
import { Dimensions, Platform, useWindowDimensions } from 'react-native';
import { type EdgeInsets, useSafeAreaInsets as useSystemInsets } from 'react-native-safe-area-context';

export function useSafeAreaInsets(): EdgeInsets {
  const insets = useSystemInsets();
  const window = useWindowDimensions();
  if (Platform.OS !== 'ios') return insets;
  const extra = windowControlsInset({ pad: Platform.isPad, version: parseInt(String(Platform.Version), 10), window, screen: Dimensions.get('screen') });
  return extra ? { ...insets, top: insets.top + extra } : insets;
}
