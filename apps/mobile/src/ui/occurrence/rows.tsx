/** Zeilen der Terminseite in ihren Karten (`Group`): Symbol, Titel, Zusatz; die ganze Zeile ist das Ziel. */
import { meetingAndPlace, meetingIsOn, meetingService, webAddress } from '@clubforge/core';
import { type ReactNode, useState } from 'react';
import { Linking, Pressable, StyleSheet, View } from 'react-native';

import { type OccurrenceRow, useNowIso } from '../../data';
import { useI18n } from '../../i18n';
import { FS } from '../fonts';
import { openLink } from '../club-links';
import { ChevronDown, ChevronRight, ChevronUp, type IconType, MapPin, VideoIcon } from '../icons';
import { Button, Text } from '../kit';
import { planRoute } from '../route-map';
import { accentText, focusRing, useTheme } from '../theme';

/** Zeile einer Karte: führt weiter (Pfeil nach rechts), klappt auf (`expanded`) oder zeigt nur etwas an (ohne `onPress`). */
export function CardRow({
  testID,
  icon: Icon,
  title,
  strong,
  subtitle,
  trailing,
  expanded,
  disabled,
  link,
  a11yLabel,
  onPress,
}: {
  testID?: string;
  icon: IconType;
  title: ReactNode;
  /** fett; auf der Terminseite ist es nur die Zahl der Zusagen */
  strong?: boolean;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  /** aufklappbar; gesetzt zeigt der Pfeil nach unten bzw. oben */
  expanded?: boolean;
  disabled?: boolean;
  /** führt aus der App hinaus */
  link?: boolean;
  a11yLabel?: string;
  onPress?: () => void;
}) {
  const t = useTheme();
  const Chevron = expanded === undefined ? ChevronRight : expanded ? ChevronUp : ChevronDown;
  const body = (
    <>
      <Icon size={22} color={t.text} strokeWidth={1.8} />
      <View style={styles.text}>
        {typeof title === 'string' ? <Text style={{ fontSize: FS.lg - 1, fontWeight: strong ? '700' : '400', color: t.text }}>{title}</Text> : title}
        {typeof subtitle === 'string' ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{subtitle}</Text> : subtitle}
      </View>
      {trailing}
      {onPress ? <Chevron size={18} color={t.muted} strokeWidth={2.2} /> : null}
    </>
  );
  if (!onPress) return <View testID={testID} style={styles.head}>{body}</View>;
  return (
    <Pressable
      testID={testID}
      accessibilityRole={link ? 'link' : 'button'}
      accessibilityLabel={a11yLabel}
      accessibilityState={{ expanded, disabled: !!disabled }}
      aria-expanded={expanded}
      disabled={disabled}
      onPress={onPress}
      style={(s) => [styles.head, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }, disabled && { opacity: 0.5 }]}
    >
      {body}
    </Pressable>
  );
}

/** Aufklappbare Zeile; der Inhalt entsteht erst beim Öffnen. `startOpen`: am Rechner ist Platz, dort steht sie offen. */
export function FoldRow({
  testID,
  icon,
  title,
  strong,
  subtitle,
  startOpen = false,
  children,
}: {
  testID: string;
  icon: IconType;
  title: ReactNode;
  strong?: boolean;
  subtitle?: ReactNode;
  startOpen?: boolean;
  /** ohne Inhalt keine Schaltfläche */
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  return (
    <View testID={testID}>
      <CardRow
        testID={children ? `${testID}-toggle` : undefined}
        icon={icon}
        title={title}
        strong={strong}
        subtitle={subtitle}
        expanded={children ? open : undefined}
        onPress={children ? () => setOpen(!open) : undefined}
      />
      {open && children ? <View style={styles.body}>{children}</View> : null}
    </View>
  );
}

/** Hat der Termin ein Videotreffen bzw. einen Ort? Ohne beides keine Zeile (und kein Trenner in der Karte). */
export const hasMeeting = (o: OccurrenceRow) => !!meetingAndPlace(o).meeting;
export const hasPlace = (o: OccurrenceRow) => !!(meetingAndPlace(o).place || o.place_name) || (o.place_lat !== null && o.place_lon !== null);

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
    <View testID="occurrence-video">
      <View style={[styles.head, { flexWrap: 'wrap' }]}>
        <VideoIcon size={22} color={t.text} strokeWidth={1.8} />
        <View style={[styles.text, { flexBasis: 150 }]}>
          <Text style={{ fontSize: FS.lg - 1, color: t.text }}>{service ?? tr('calendar.video.name')}</Text>
          <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>{service ? tr('calendar.video.name') : new URL(m.url).hostname}</Text>
        </View>
        {o.cancelled_at ? null : <Button testID="video-join" kind={meetingIsOn(o, now) ? 'primary' : 'secondary'} label={tr('calendar.video.join')} a11yLabel={tr('calendar.video.joinA11y', { title: o.title })} onPress={() => openLink(m.url)} />}
      </View>
      {dial ? (
        <View style={[styles.body, { paddingLeft: 50, gap: 4 }]}>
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
        <View style={[styles.body, { paddingLeft: 50, gap: 4 }]}>
          {m.id ? <Text selectable style={[line, { fontSize: FS.sm, color: t.muted }]}>{tr('calendar.video.id', { id: m.id })}</Text> : null}
          <Text testID="video-code" selectable style={[line, { fontSize: FS.sm, color: t.muted }]}>{tr('calendar.video.code', { pin: m.pin })}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** Treffpunkt: Die Zeile öffnet ihn in der Kartenapp; ein anderer Link als Ort öffnet sich. */
export function PlaceRow({ o }: { o: OccurrenceRow }) {
  const { t: tr } = useI18n();
  const own = meetingAndPlace(o).place;
  const place = own || o.place_name || o.title;
  const hasPoint = o.place_lat !== null && o.place_lon !== null;
  const address = o.place_address && o.place_address !== own ? o.place_address : null;
  const url = o.place_name ? null : webAddress(own);
  let row = <CardRow icon={MapPin} title={place} subtitle={address} />;
  if (hasPoint)
    row = (
      <CardRow
        testID="place-route"
        link
        icon={MapPin}
        title={place}
        subtitle={address ?? tr('maps.show')}
        a11yLabel={[place, address, tr('maps.show')].filter(Boolean).join(', ')}
        onPress={() => planRoute(o.place_name || own || o.title, o.place_lat as number, o.place_lon as number)}
      />
    );
  else if (url) row = <CardRow testID="occ-location-link" link icon={MapPin} title={place} subtitle={address} onPress={() => void Linking.openURL(url)} />;
  return <View testID="occurrence-place">{row}</View>;
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60, paddingVertical: 10, paddingHorizontal: 14 },
  text: { flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0, gap: 2 },
  body: { paddingHorizontal: 14, paddingBottom: 14, gap: 10 },
});
