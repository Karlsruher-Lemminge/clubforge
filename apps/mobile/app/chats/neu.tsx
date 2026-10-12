/** Neue Direktnachricht (F-CHAT-06): ein bis neun Personen auswählen; mit einer Person wird die bestehende Unterhaltung geöffnet. */
import { startDirect } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useState } from 'react';
import { TextInput, View } from 'react-native';

import { useMemberSearch } from '../../src/data';
import { useMe } from '../../src/session';
import { Avatar, Body, Button, Card, Muted, Pill, Row, Screen, Title } from '../../src/ui/kit';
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
  const input = { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: t.text, borderColor: t.border, backgroundColor: t.surface };

  const toggle = (id: string, name: string) =>
    setChosen((cur) => (cur.some((c) => c.id === id) ? cur.filter((c) => c.id !== id) : cur.length < MAX_OTHERS ? [...cur, { id, name }] : cur));

  const start = async () => {
    const id = await startDirect(db, me, chosen.map((c) => c.id), title);
    router.replace(`/chats/${id}`);
  };

  return (
    <Screen testID="chat-new-page">
      <Row>
        <Button kind="secondary" label="‹ Zurück" onPress={() => (router.canGoBack() ? router.back() : router.replace('/chats'))} />
      </Row>
      <Title>Neue Nachricht</Title>
      {chosen.length > 0 ? (
        <Row style={{ flexWrap: 'wrap' }}>
          {chosen.map((c) => (
            <Button key={c.id} testID={`dm-chosen-${c.id}`} kind="toggle" active label={`${c.name} ✕`} onPress={() => toggle(c.id, c.name)} />
          ))}
        </Row>
      ) : null}
      <TextInput testID="dm-search" value={search} onChangeText={setSearch} placeholder="Person suchen" placeholderTextColor={t.muted} style={input} />
      {search.trim().length >= 2
        ? found.data.map((m) => (
            <Card key={m.id} testID={`dm-person-${m.id}`} onPress={m.blocked ? undefined : () => toggle(m.id, m.display_name)}>
              <Row>
                <Avatar name={m.display_name} color={m.avatar_color} />
                <Body style={{ flex: 1 }}>{m.display_name}</Body>
                {m.blocked ? <Pill label="blockiert" color={t.muted} /> : chosen.some((c) => c.id === m.id) ? <Pill label="ausgewählt" color={t.primary} /> : null}
              </Row>
            </Card>
          ))
        : null}
      {chosen.length > 1 ? (
        <View style={{ gap: 6 }}>
          <Muted>Titel der Gruppe (optional)</Muted>
          <TextInput testID="dm-title" value={title} onChangeText={setTitle} maxLength={120} placeholder="z. B. Fahrgemeinschaft" placeholderTextColor={t.muted} style={input} />
        </View>
      ) : null}
      <Button testID="dm-start" label={chosen.length > 1 ? 'Gruppe starten' : 'Chat öffnen'} disabled={chosen.length === 0} onPress={() => void start()} />
    </Screen>
  );
}
