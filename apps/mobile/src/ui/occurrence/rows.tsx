/** Zeilen der Terminseite: Symbol, Titel, Zusatz; „Wer kommt“ und „Mitfahren“ klappen an Ort und Stelle auf. */
import { webAddress } from '@clubforge/core';
import { type ReactNode, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { type OccurrenceRow } from '../../data';
import { useI18n } from '../../i18n';
import { FS } from '../fonts';
import { ChevronDown, ChevronUp, type IconType, MapPin } from '../icons';
import { Button, Text } from '../kit';
import { planRoute } from '../route-map';
import { accentText, focusRing, useTheme } from '../theme';

/** Aufklappbare Zeile; der Inhalt entsteht erst beim Öffnen. `startOpen`: am Rechner ist Platz, dort steht sie offen. */
export function FoldRow({
  testID,
  icon: Icon,
  title,
  subtitle,
  startOpen = false,
  children,
}: {
  testID: string;
  icon: IconType;
  title: ReactNode;
  subtitle?: ReactNode;
  startOpen?: boolean;
  /** ohne Inhalt keine Schaltfläche */
  children?: ReactNode;
}) {
  const t = useTheme();
  const [open, setOpen] = useState(startOpen);
  const Chevron = open ? ChevronUp : ChevronDown;
  const head = (
    <>
      <Icon size={22} color={t.text} strokeWidth={1.8} />
      <View style={styles.text}>
        {typeof title === 'string' ? <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{title}</Text> : title}
        {typeof subtitle === 'string' ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{subtitle}</Text> : subtitle}
      </View>
      {children ? <Chevron size={20} color={t.muted} strokeWidth={2} /> : null}
    </>
  );
  return (
    <View testID={testID} style={[styles.box, { borderBottomColor: t.divider }]}>
      {children ? (
        <Pressable
          testID={`${testID}-toggle`}
          accessibilityRole="button"
          accessibilityState={{ expanded: open }} aria-expanded={open}
          onPress={() => setOpen(!open)}
          style={(s) => [styles.head, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
        >
          {head}
        </Pressable>
      ) : (
        <View style={styles.head}>{head}</View>
      )}
      {open && children ? <View style={styles.body}>{children}</View> : null}
    </View>
  );
}

/** Treffpunkt mit „Route planen“; ein Link als Ort (Videokonferenz) öffnet sich. */
export function PlaceRow({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const place = o.location || o.place_name;
  const hasPoint = o.place_lat !== null && o.place_lon !== null;
  if (!place && !hasPoint) return null;
  const address = o.place_address && o.place_address !== o.location ? o.place_address : null;
  const url = o.place_name ? null : webAddress(o.location);
  return (
    <View testID="occurrence-place" style={[styles.box, styles.head, { flexWrap: 'wrap', borderBottomColor: t.divider }]}>
      <MapPin size={22} color={t.text} strokeWidth={1.8} />
      <View style={[styles.text, { flexBasis: 150 }]}>
        {url ? (
          <Text testID="occ-location-link" accessibilityRole="link" onPress={() => void Linking.openURL(url)} style={{ fontSize: FS.md + 1, color: accentText(t), textDecorationLine: 'underline' }}>
            {place}
          </Text>
        ) : (
          <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{place || o.title}</Text>
        )}
        {address ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{address}</Text> : null}
      </View>
      {hasPoint ? (
        <Button testID="place-route" kind="ghost" label={tr('maps.plan')} onPress={() => planRoute(o.place_name || o.location || o.title, o.place_lat as number, o.place_lon as number)} />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { borderBottomWidth: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, paddingVertical: 10 },
  text: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, gap: 1 },
  body: { paddingBottom: 14, gap: 10 },
});
