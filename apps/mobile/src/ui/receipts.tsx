/** Lesebestätigung: Zeile unter der letzten eigenen Nachricht, Blatt mit den Namen, eigener Schalter im Profil. */
import { Pressable, View } from 'react-native';

import { useI18n } from '../i18n';
import { useMyReceipts, useReaders, useReceiptsAvailable } from '../receipts';
import { FS } from './fonts';
import { MessageCircle } from './icons';
import { Avatar, Button, Switch, Text } from './kit';
import { MenuRow } from './profile-kit';
import { Sheet } from './sheet';
import { focusRing, useTheme } from './theme';

/** Erst zu sehen, wenn jemand gelesen hat: „noch niemand“ hieße in der Direktnachricht „ungelesen oder ausgeschaltet“. */
export function ReceiptLine({ messageId, dm, onOpen }: { messageId: string; dm: boolean; onOpen: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { readers } = useReaders(messageId);
  const n = readers?.names?.length ?? 0;
  if (!n) return null;
  const pair = dm && n + (readers?.others ?? 0) === 1;
  if (pair) return <Text testID="msg-read" style={{ fontSize: FS.sm, color: t.muted }}>{tr('chat.receipts.read')}</Text>;
  return (
    <Pressable
      testID="msg-read"
      accessibilityRole="button"
      onPress={onOpen}
      style={({ pressed, ...st }) => [{ minHeight: 44, justifyContent: 'center' }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
    >
      <Text style={{ fontSize: FS.sm, color: t.muted, textDecorationLine: 'underline' }}>{tr('chat.receipts.readBy', { count: n })}</Text>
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
      {names?.map((p) => (
        <View key={p.id} testID="reader" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 }}>
          <Avatar id={p.id} name={p.name} size={36} />
          <Text style={{ flex: 1, minWidth: 0, fontSize: FS.lg - 1, color: t.text }}>{p.name}</Text>
        </View>
      ))}
      {note ? <Text testID="readers-note" style={{ fontSize: FS.md - 1, lineHeight: 21, color: t.muted }}>{note}</Text> : null}
      <Button testID="readers-close" kind="secondary" label={tr('common.close')} onPress={onClose} />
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
