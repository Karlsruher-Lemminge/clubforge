/** Zeilen der Terminseite: Symbol, Titel, Zusatz; „Wer kommt“ und „Mitfahren“ klappen an Ort und Stelle auf. */
import { meetingAndPlace, meetingIsOn, meetingService, webAddress } from '@clubforge/core';
import { type ReactNode, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { type OccurrenceRow, useNowIso } from '../../data';
import { useI18n } from '../../i18n';
import { FS } from '../fonts';
import { openLink } from '../club-links';
import { ChevronDown, ChevronUp, type IconType, MapPin, VideoIcon } from '../icons';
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

/** Videotreffen: Dienst und „Teilnehmen“, kurz vor Beginn bis zum Ende im Vordergrund; Einwahl per Telefon aufklappbar. */
export function MeetingRow({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const now = useNowIso();
  const [open, setOpen] = useState(false);
  const m = meetingAndPlace(o).meeting;
  if (!m) return null;
  const service = meetingService(m.url);
  const dial = !!m.phone && !o.cancelled_at;
  const Chevron = open ? ChevronUp : ChevronDown;
  const line = { fontSize: FS.md, color: t.text, fontVariant: ['tabular-nums' as const] };
  return (
    <View testID="occurrence-video" style={[styles.box, { borderBottomColor: t.divider }]}>
      <View style={[styles.head, { flexWrap: 'wrap' }]}>
        <VideoIcon size={22} color={t.text} strokeWidth={1.8} />
        <View style={[styles.text, { flexBasis: 150 }]}>
          <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{service ?? tr('calendar.video.name')}</Text>
          <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>{service ? tr('calendar.video.name') : new URL(m.url).hostname}</Text>
        </View>
        {o.cancelled_at ? null : <Button testID="video-join" kind={meetingIsOn(o, now) ? 'primary' : 'secondary'} label={tr('calendar.video.join')} a11yLabel={tr('calendar.video.joinA11y', { title: o.title })} onPress={() => openLink(m.url)} />}
      </View>
      {dial ? (
        <View style={[styles.body, { paddingLeft: 36, gap: 4 }]}>
          <Pressable
            testID="video-dial"
            accessibilityRole="button"
            accessibilityState={{ expanded: open }} aria-expanded={open}
            onPress={() => setOpen(!open)}
            style={(s) => [{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, alignSelf: 'flex-start' }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
          >
            <Text style={{ fontSize: FS.md, color: accentText(t) }}>{tr('calendar.video.dial')}</Text>
            <Chevron size={18} color={t.muted} strokeWidth={2} />
          </Pressable>
          {open ? (
            <View testID="video-dial-data" style={{ gap: 4 }}>
              <Text testID="video-phone" accessibilityRole="link" onPress={() => openLink(`tel:${m.phone!.replace(/[^+0-9]/g, '')}`)} style={[line, { color: accentText(t), textDecorationLine: 'underline' }]}>
                {m.phone}
              </Text>
              {m.id ? <Text selectable style={line}>{tr('calendar.video.id', { id: m.id })}</Text> : null}
              {m.pin ? <Text selectable style={line}>{tr('calendar.video.pin', { pin: m.pin })}</Text> : null}
            </View>
          ) : null}
        </View>
      ) : m.pin && !o.cancelled_at ? (
        <View style={[styles.body, { paddingLeft: 36, gap: 4 }]}>
          {m.id ? <Text selectable style={[line, { fontSize: FS.sm, color: t.muted }]}>{tr('calendar.video.id', { id: m.id })}</Text> : null}
          <Text testID="video-code" selectable style={[line, { fontSize: FS.sm, color: t.muted }]}>{tr('calendar.video.code', { pin: m.pin })}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** Treffpunkt mit „Route planen“; ein anderer Link als Ort öffnet sich. */
export function PlaceRow({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const own = meetingAndPlace(o).place;
  const place = own || o.place_name;
  const hasPoint = o.place_lat !== null && o.place_lon !== null;
  if (!place && !hasPoint) return null;
  const address = o.place_address && o.place_address !== own ? o.place_address : null;
  const url = o.place_name ? null : webAddress(own);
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
        <Button testID="place-route" kind="ghost" label={tr('maps.plan')} onPress={() => planRoute(o.place_name || own || o.title, o.place_lat as number, o.place_lon as number)} />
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
