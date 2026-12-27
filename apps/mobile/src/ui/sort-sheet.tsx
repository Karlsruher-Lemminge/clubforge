/** Reihenfolge einer Liste wählen, als Blatt; Gruppen und Chats. */
import { Check } from './icons';
import { Group, ListRow } from './kit';
import { Sheet } from './sheet';
import { useTheme } from './theme';

export function SortSheet<K extends string>({ testID, title, options, value, label, onPick, onClose }: { testID: string; title: string; options: readonly K[]; value: K; label: (k: K) => string; onPick: (k: K) => void; onClose: () => void }) {
  const t = useTheme();
  return (
    <Sheet testID={`${testID}-sheet`} title={title} onClose={onClose}>
      <Group>
        {options.map((k) => (
          <ListRow
            key={k}
            testID={`${testID}-${k}`}
            title={label(k)}
            chevron={false}
            selected={k === value}
            trailing={k === value ? <Check size={20} color={t.text} strokeWidth={2.4} /> : undefined}
            onPress={() => {
              onPick(k);
              onClose();
            }}
          />
        ))}
      </Group>
    </Sheet>
  );
}
