/**
 * Was mit einer Nachricht geht, als Blatt: oben die schnellen Reaktionen, darunter jede Aktion als Zeile mit Symbol. Was
 * löscht, meldet oder trennt, steht für sich am Ende.
 */
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { useI18n } from '../i18n';
import { afterSheet } from './after-sheet';
import { FS } from './fonts';
import { Ban, Copy, CornerUpLeft, Eye, Flag, type IconType, Pencil, Trash2, Unlink } from './icons';
import { Group, ListRow, Text } from './kit';
import { Sheet } from './sheet';
import { focusRing, RADIUS, useTheme } from './theme';

const QUICK = ['👍', '❤️', '😂', '🎉'];

/** Fehlt eine Aktion, gibt es sie für diese Nachricht nicht. */
export interface MessageMenuProps {
  title: string;
  /** Anfang der Nachricht, damit klar ist, welche gemeint ist */
  excerpt?: string;
  /** Womit ich schon reagiert habe */
  mine: ReadonlySet<string>;
  onClose: () => void;
  onReact: (emoji: string, on: boolean) => void;
  onReply?: () => void;
  onCopy?: () => void;
  onReaders?: () => void;
  onEdit?: () => void;
  onRemovePreview?: () => void;
  onDelete?: () => void;
  onReport?: () => void;
  onBlock?: () => void;
  onUnblock?: () => void;
}

export function MessageMenu(p: MessageMenuProps) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [armed, setArmed] = useState(false);
  const now = (run: () => void) => () => {
    p.onClose();
    run();
  };
  const next = (run: () => void) => () => afterSheet(p.onClose, run);
  const row = (testID: string, icon: IconType, title: string, onPress: () => void) => <ListRow key={testID} testID={testID} icon={icon} title={title} chevron={false} onPress={onPress} />;
  const red = (testID: string, Icon: IconType, title: string, onPress: () => void, selected?: boolean) => (
    <ListRow key={testID} testID={testID} leading={<Icon size={20} color={t.danger} strokeWidth={2} />} title={title} titleStyle={{ color: t.danger }} chevron={false} selected={selected} onPress={onPress} />
  );
  const first = [
    p.onReply && row('msg-reply', CornerUpLeft, tr('chat.message.reply'), next(p.onReply)),
    p.onCopy && row('msg-copy', Copy, tr('chat.message.copy'), now(p.onCopy)),
    p.onReaders && row('msg-readers', Eye, tr('chat.receipts.menu'), next(p.onReaders)),
    p.onEdit && row('msg-edit', Pencil, tr('common.edit'), next(p.onEdit)),
    p.onRemovePreview && row('msg-remove-preview', Unlink, tr('chat.message.removePreview'), now(p.onRemovePreview)),
  ].filter(Boolean);
  const last = [
    p.onDelete && red('msg-delete', Trash2, armed ? tr('chat.message.confirmDelete') : tr('common.delete'), armed ? now(p.onDelete) : () => setArmed(true), armed),
    p.onReport && red('msg-report', Flag, tr('chat.message.report'), next(p.onReport)),
    p.onBlock && red('msg-block', Ban, tr('chat.message.block'), next(p.onBlock)),
    p.onUnblock && row('msg-block', Ban, tr('chat.menu.unblock'), now(p.onUnblock)),
  ].filter(Boolean);
  return (
    <Sheet testID="msg-sheet" title={p.title} onClose={p.onClose} background={t.bg}>
      {p.excerpt ? <Text numberOfLines={2} style={{ fontSize: FS.md - 1, lineHeight: 20, color: t.muted }}>{p.excerpt}</Text> : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {QUICK.map((emoji) => {
          const on = p.mine.has(emoji);
          return (
            <Pressable
              key={emoji}
              testID={`react-${emoji}`}
              accessibilityRole="button"
              accessibilityLabel={emoji}
              accessibilityState={{ selected: on }}
              onPress={now(() => p.onReact(emoji, !on))}
              style={(s) => [
                { flex: 1, minHeight: 52, alignItems: 'center', justifyContent: 'center', borderRadius: RADIUS, borderWidth: 1, borderColor: on ? t.text : t.divider, backgroundColor: on ? t.surface2 : t.surface },
                (s as { focused?: boolean }).focused && focusRing(t),
                s.pressed && { opacity: 0.8 },
              ]}
            >
              <Text maxFontSizeMultiplier={1.3} style={{ fontSize: 24, lineHeight: 32 }}>{emoji}</Text>
            </Pressable>
          );
        })}
      </View>
      {first.length ? <Group>{first}</Group> : null}
      {last.length ? <Group>{last}</Group> : null}
    </Sheet>
  );
}
