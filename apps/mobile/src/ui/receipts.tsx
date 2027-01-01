/** Lesebestätigung: Zeile unter der letzten eigenen Nachricht, Liste der Namen, eigener Schalter im Profil. */
import { DESKTOP_MIN } from '@clubforge/core';
import { type ReactNode, useRef } from 'react';
import { Platform, Pressable, ScrollView, useWindowDimensions, View } from 'react-native';

import { useI18n } from '../i18n';
import { type Readers, useMyReceipts, useReaders, useReceiptsAvailable } from '../receipts';
import { FS } from './fonts';
import { CheckCheck, MessageCircle } from './icons';
import { Avatar, Switch, Text } from './kit';
import { AppModal } from './modal';
import { MenuRow } from './profile-kit';
import { Sheet } from './sheet';
import { accentText, focusRing, RADIUS, useTheme } from './theme';

/** Platz der Zeile im Fenster: Am Rechner öffnet sich die Liste direkt darüber. */
export interface Anchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** In der Direktnachricht zu zweit genügt „Gelesen“. */
const isPair = (r: Readers, dm: boolean): boolean => dm && (r.names?.length ?? 0) + (r.others ?? 0) === 1;

/** Haken und Namen neben der Uhrzeit. Nur mit mindestens einer Person zeichnen: „noch niemand“ hieße in der Direktnachricht „ungelesen oder ausgeschaltet“. */
export function ReceiptLine({ readers, dm, onOpen }: { readers: Readers; dm: boolean; onOpen: (at: Anchor) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const line = useRef<View>(null);
  const names = readers.names ?? [];
  if (!names.length) return null;
  const pair = isPair(readers, dm);
  const first = names[0]!.name;
  const second = names[1]?.name;
  let who = first;
  if (pair) who = tr('chat.receipts.read');
  else if (second && names.length === 2) who = tr('chat.receipts.two', { first, second });
  else if (second) who = tr('chat.receipts.more', { first, second, count: names.length - 2 });
  const row = (
    <View ref={line} collapsable={false} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 18, maxWidth: '100%' }}>
      <CheckCheck size={15} color={accentText(t)} />
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: FS.xs, color: t.muted }}>{who}</Text>
    </View>
  );
  if (pair) return <View testID="msg-read" style={{ flexShrink: 1 }}>{row}</View>;
  const label = tr('chat.receipts.readBy', { names: names.map((p) => p.name).join(', ') });
  // Steht schon alles in der Zeile, brächte die Liste nichts Neues
  if (names.length <= 2 && !readers.others) return <View testID="msg-read" accessible accessibilityRole="image" accessibilityLabel={label} style={{ flexShrink: 1 }}>{row}</View>;
  return (
    // Tippfläche 44 px (NF-A11Y-01): ragt nach unten über die Zeile hinaus, ohne die nächste Nachricht wegzuschieben
    <Pressable
      testID="msg-read"
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={() => line.current?.measureInWindow((x, y, width, height) => onOpen({ x, y, width, height }))}
      style={({ pressed, ...st }) => [{ minHeight: 44, minWidth: 44, marginBottom: -26, alignItems: 'flex-end', flexShrink: 1, borderRadius: RADIUS }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
    >
      {row}
    </Pressable>
  );
}

export function ReadersSheet({ messageId, at, onClose }: { messageId: string; at?: Anchor; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { width } = useWindowDimensions();
  const { readers, failed } = useReaders(messageId);
  const names = readers?.names ?? null;
  const note = failed
    ? tr('chat.receipts.offline')
    : !readers
      ? tr('common.loading')
      : !readers.enabled
        ? tr('chat.receipts.off')
        : !names
          ? tr('chat.receipts.before')
          : readers.others
            ? tr(names.length ? 'chat.receipts.others' : 'chat.receipts.nobody', { count: readers.others })
            : null;
  const beside = Platform.OS === 'web' && width >= DESKTOP_MIN ? at : undefined;
  const title = tr(names?.length ? 'chat.receipts.read' : 'chat.receipts.title');
  const list = (
    <>
      {names?.map((p) => (
        <View key={p.id} testID="reader" style={{ flexDirection: 'row', alignItems: 'center', gap: beside ? 10 : 12, minHeight: beside ? 36 : 44 }}>
          <Avatar id={p.id} name={p.name} size={beside ? 26 : 34} />
          <Text numberOfLines={1} style={{ flex: 1, fontSize: beside ? FS.md - 1 : FS.md, color: t.text }}>{p.name}</Text>
        </View>
      ))}
      {note ? <Text testID="readers-note" style={{ marginTop: names?.length ? 6 : 0, fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{note}</Text> : null}
    </>
  );
  if (beside) return <Beside at={beside} title={title} onClose={onClose}>{list}</Beside>;
  return (
    <Sheet testID="readers-sheet" onClose={onClose} title={title} contentStyle={{ gap: 2 }}>
      {list}
    </Sheet>
  );
}

const BESIDE_WIDTH = 280, BESIDE_GAP = 8;

/** Kleine Fläche an der Zeile, rechtsbündig mit ihr; darüber, wo mehr Platz ist. Ein Klick daneben oder Escape schließt. */
function Beside({ at, title, onClose, children }: { at: Anchor; title: string; onClose: () => void; children: ReactNode }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { width, height } = useWindowDimensions();
  const below = height - at.y - at.height;
  const above = at.y >= below;
  return (
    <AppModal transparent animationType="none" onRequestClose={onClose}>
      <Pressable testID="readers-sheet-close" accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={onClose} style={{ position: 'absolute', inset: 0 }} />
      <View
        testID="readers-sheet"
        accessibilityViewIsModal
        style={[
          { position: 'absolute', width: BESIDE_WIDTH, right: Math.max(BESIDE_GAP, width - at.x - at.width), maxHeight: Math.min(380, Math.max(at.y, below) - 2 * BESIDE_GAP) },
          above ? { bottom: height - at.y + BESIDE_GAP } : { top: at.y + at.height + BESIDE_GAP },
          { borderRadius: RADIUS, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface, boxShadow: '0 8px 28px rgba(0,0,0,0.28)' },
        ]}
      >
        <ScrollView contentContainerStyle={{ paddingHorizontal: 14, paddingVertical: 12 }}>
          <Text accessibilityRole="header" style={{ marginBottom: 4, fontSize: FS.sm, fontWeight: '700', color: t.muted }}>{title}</Text>
          {children}
        </ScrollView>
      </View>
    </AppModal>
  );
}

export function MyReceiptsRow() {
  const { t: tr } = useI18n();
  const available = useReceiptsAvailable();
  const { on, failed, set } = useMyReceipts();
  if (!available) return null;
  return (
    <MenuRow
      icon={MessageCircle}
      title={tr('profile.receipts.title')}
      hint={failed ? tr('profile.receipts.offline') : tr('profile.receipts.help')}
      trailing={<Switch testID="profile-receipts" label={tr('profile.receipts.title')} value={on ?? false} disabled={on === null} onChange={(v) => void set(v)} />}
    />
  );
}
