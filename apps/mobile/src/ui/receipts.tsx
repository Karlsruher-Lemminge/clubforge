/** Lesebestätigung: Zeile unter der letzten eigenen Nachricht, Blatt mit den Namen, eigener Schalter im Profil. */
import { Pressable, View } from 'react-native';

import { useI18n } from '../i18n';
import { type Readers, useMyReceipts, useReaders, useReceiptsAvailable } from '../receipts';
import { FS } from './fonts';
import { CheckCheck, MessageCircle } from './icons';
import { Avatar, Group, ListRow, Switch, Text } from './kit';
import { MenuRow } from './profile-kit';
import { Sheet } from './sheet';
import { accentText, focusRing, RADIUS, useTheme } from './theme';

/** In der Direktnachricht zu zweit genügt „Gelesen“, das Blatt brächte nichts Neues. */
const isPair = (r: Readers, dm: boolean): boolean => dm && (r.names?.length ?? 0) + (r.others ?? 0) === 1;

/** Haken und Namen neben der Uhrzeit. Nur mit mindestens einer Person zeichnen: „noch niemand“ hieße in der Direktnachricht „ungelesen oder ausgeschaltet“. */
export function ReceiptLine({ readers, dm, onOpen }: { readers: Readers; dm: boolean; onOpen: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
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
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 18, maxWidth: '100%' }}>
      <CheckCheck size={15} color={accentText(t)} />
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: FS.xs, color: t.muted }}>{who}</Text>
    </View>
  );
  if (pair) return <View testID="msg-read" style={{ flexShrink: 1 }}>{row}</View>;
  return (
    // Tippfläche 44 px (NF-A11Y-01): ragt nach unten über die Zeile hinaus, ohne die nächste Nachricht wegzuschieben
    <Pressable
      testID="msg-read"
      accessibilityRole="button"
      accessibilityLabel={`${tr('chat.receipts.readBy', { count: names.length })}: ${names.map((p) => p.name).join(', ')}`}
      onPress={onOpen}
      style={({ pressed, ...st }) => [{ minHeight: 44, minWidth: 44, marginBottom: -26, alignItems: 'flex-end', flexShrink: 1, borderRadius: RADIUS }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
    >
      {row}
    </Pressable>
  );
}

export function ReadersSheet({ messageId, onClose }: { messageId: string; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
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
  return (
    <Sheet testID="readers-sheet" onClose={onClose} title={names?.length ? tr('chat.receipts.readBy', { count: names.length }) : tr('chat.receipts.title')} background={t.bg}>
      {names?.length ? (
        <Group>
          {names.map((p) => (
            <ListRow key={p.id} testID="reader" leading={<Avatar id={p.id} name={p.name} size={36} />} title={p.name} titleStyle={{ fontWeight: '400' }} />
          ))}
        </Group>
      ) : null}
      {note ? <Text testID="readers-note" style={{ fontSize: FS.md - 1, lineHeight: 21, color: t.muted }}>{note}</Text> : null}
    </Sheet>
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
