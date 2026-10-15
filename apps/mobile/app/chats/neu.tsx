/** Neue Direktnachricht (F-CHAT-06): ein bis neun Personen auswählen; mit einer Person wird die bestehende Unterhaltung geöffnet. */
import { startDirect } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { useMemberSearch } from '../../src/data';
import { useMe } from '../../src/session';
import { Avatar, Button, Chip, DetailScreen, Group, ListRow, Section, StatusPill, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const MAX_OTHERS = 9; // zusammen mit mir höchstens 10 Personen

export default function NewChat() {
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const [search, setSearch] = useState('');
  const [title, setTitle] = useState('');
  const [chosen, setChosen] = useState<{ id: string; name: string }[]>([]);
  const found = useMemberSearch(search.trim());

  const toggle = (id: string, name: string) =>
    setChosen((cur) => (cur.some((c) => c.id === id) ? cur.filter((c) => c.id !== id) : cur.length < MAX_OTHERS ? [...cur, { id, name }] : cur));

  const start = async () => {
    const id = await startDirect(db, me, chosen.map((c) => c.id), title);
    router.replace(`/chats/${id}`);
  };

  return (
    <DetailScreen testID="chat-new-page" title="Neue Nachricht" subtitle="Wähle eine Person oder bis zu neun für eine Unterhaltung mit mehreren." back="/chats">
      {chosen.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {chosen.map((c) => (
            <Chip key={c.id} testID={`dm-chosen-${c.id}`} selected label={`${c.name} entfernen`} onPress={() => toggle(c.id, c.name)} />
          ))}
        </View>
      ) : null}
      <TextField testID="dm-search" label="Person suchen" value={search} onChangeText={setSearch} placeholder="Name eingeben" autoFocus />
      {search.trim().length >= 2 ? (
        found.data.length ? (
          <Group>
            {found.data.map((m) => (
              <ListRow
                key={m.id}
                testID={`dm-person-${m.id}`}
                chevron={false}
                onPress={m.blocked ? undefined : () => toggle(m.id, m.display_name)}
                leading={<Avatar id={m.id} name={m.display_name} color={m.avatar_color} />}
                title={m.display_name}
                trailing={m.blocked ? <StatusPill label="blockiert" color={t.declined} /> : chosen.some((c) => c.id === m.id) ? <StatusPill label="ausgewählt" color={t.primary} /> : undefined}
              />
            ))}
          </Group>
        ) : null
      ) : null}
      {chosen.length > 1 ? (
        <Section>
          <TextField testID="dm-title" label="Titel der Unterhaltung" help="Optional" value={title} onChangeText={setTitle} maxLength={120} placeholder="z. B. Fahrgemeinschaft" />
        </Section>
      ) : null}
      <Button testID="dm-start" label={chosen.length > 1 ? 'Unterhaltung starten' : 'Chat öffnen'} disabled={chosen.length === 0} onPress={() => void start()} />
    </DetailScreen>
  );
}
