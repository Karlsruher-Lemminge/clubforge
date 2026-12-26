import { useStatus } from '@powersync/react';
import { useEffect, useState } from 'react';
import { type DimensionValue, View } from 'react-native';

import { useI18n } from '../i18n';
import { useTheme } from './theme';

/**
 * Noch nichts zu sagen: Vor dem ersten Abgleich ist die lokale Datenbank leer, „keine Termine“ wäre dann falsch. Ohne
 * Verbindung kommt nichts mehr nach, dann gilt der leere Stand.
 */
export function useFirstSync(): boolean {
  const { hasSynced, connected, connecting } = useStatus();
  return !hasSynced && (connected || connecting);
}

/** Graue Zeilen statt „nichts da“, solange Abfrage oder erster Abgleich laufen; erst nach einem Moment, sonst flackern sie bei jedem Wechsel. */
export function ListPlaceholders({ testID }: { testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 150);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  const bar = (width: DimensionValue, height: number) => <View style={{ width, height, borderRadius: 4, backgroundColor: t.surface2 }} />;
  return (
    <View testID={testID} accessibilityLabel={tr('common.loading')} accessibilityState={{ busy: true }} style={{ maxWidth: 720, width: '100%', gap: 24 }}>
      {[3, 2, 1].map((rows) => (
        <View key={rows} style={{ gap: 12 }}>
          {bar(150, 14)}
          {Array.from({ length: rows }, (_, i) => (
            <View key={i} style={{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              {bar(44, 16)}
              <View style={{ flex: 1, gap: 8 }}>
                {bar('60%', 16)}
                {bar('35%', 12)}
              </View>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}
