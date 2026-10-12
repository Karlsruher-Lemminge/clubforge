/** Rudel-Kanal: Chat mit Reaktionen (Mockup Bildschirm 6). Senden ist optimistisch und offline möglich. */
import { fmtDay, fmtTime, sendMessage, setReaction } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { useMessages, useRudel } from '../../src/data';
import { useMe } from '../../src/session';
import { Avatar, Button, Empty, Loading, Muted, Row, Title } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const QUICK = ['👍', '❤️', '😂', '🎉'];

export default function Channel() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { rudel, isLoading } = useRudel(id);
  const [limit, setLimit] = useState(60);
  const { messages } = useMessages(rudel?.conversation_id, limit);
  const [draft, setDraft] = useState('');
  const [picker, setPicker] = useState<string | null>(null);

  if (isLoading) return <Loading />;
  if (!rudel?.conversation_id) return <Empty>Diesen Kanal gibt es (für dich) nicht.</Empty>;
  const conversationId = rudel.conversation_id;

  const send = () => {
    const body = draft.trim();
    if (!body) return;
    setDraft('');
    void sendMessage(db, me, conversationId, body);
  };

  return (
    <KeyboardAvoidingView testID="channel" style={{ flex: 1, backgroundColor: t.bg }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.header, { borderBottomColor: t.border }]}>
        <Row>
          <Button kind="secondary" label="‹" onPress={() => (router.canGoBack() ? router.back() : router.replace('/rudel'))} />
          <Avatar name={rudel.name} color={rudel.color} />
          <Title style={{ fontSize: 20 }}>{rudel.name}</Title>
        </Row>
      </View>
      <FlatList
        testID="messages"
        inverted
        data={messages}
        keyExtractor={(m) => m.id}
        contentContainerStyle={styles.list}
        onEndReached={() => messages.length >= limit && setLimit(limit + 60)}
        renderItem={({ item: m }) => {
          const mine = m.author_id === me;
          const counts = new Map<string, { n: number; mine: boolean }>();
          for (const r of m.reactions) {
            const c = counts.get(r.emoji) ?? { n: 0, mine: false };
            counts.set(r.emoji, { n: c.n + 1, mine: c.mine || r.member_id === me });
          }
          return (
            <View style={[styles.msgRow, mine && { flexDirection: 'row-reverse' }]}>
              {!mine ? <Avatar name={m.display_name} color={m.avatar_color} size={28} /> : null}
              <View style={{ maxWidth: '78%', gap: 4, alignItems: mine ? 'flex-end' : 'flex-start' }}>
                <Pressable
                  testID="message"
                  onLongPress={() => setPicker(picker === m.id ? null : m.id)}
                  onPress={() => setPicker(picker === m.id ? null : m.id)}
                  style={[styles.bubble, { backgroundColor: mine ? t.primary : t.surface, borderColor: t.border }]}
                >
                  {!mine ? <Text style={{ color: t.primary, fontWeight: '700', fontSize: 12 }}>{m.display_name}</Text> : null}
                  <Text style={{ color: mine ? t.onPrimary : t.text, fontSize: 15 }}>
                    {m.deleted_at ? 'Nachricht gelöscht' : m.moderation_state === 'hidden' ? 'Ausgeblendet' : m.body}
                  </Text>
                  <Text style={{ color: mine ? t.onPrimary : t.muted, opacity: 0.8, fontSize: 11 }}>
                    {fmtDay(m.created_at)} {fmtTime(m.created_at)}
                    {m.pending > 0 ? ' · wird gesendet' : ''}
                  </Text>
                </Pressable>
                {counts.size > 0 || picker === m.id ? (
                  <Row style={{ flexWrap: 'wrap', gap: 4 }}>
                    {[
                      ...counts.entries(),
                      ...(picker === m.id ? QUICK.filter((e) => !counts.has(e)).map((e): [string, { n: number; mine: boolean }] => [e, { n: 0, mine: false }]) : []),
                    ].map(([emoji, c]) => (
                        <Pressable
                          key={emoji}
                          testID={`reaction-${emoji}`}
                          onPress={() => {
                            setPicker(null);
                            void setReaction(db, me, m.id, emoji, !c.mine);
                          }}
                          style={[styles.reaction, { borderColor: c.mine ? t.primary : t.border, backgroundColor: t.surface }]}
                        >
                          <Text style={{ color: t.text, fontSize: 13 }}>
                            {emoji}
                            {c.n ? ` ${c.n}` : ''}
                          </Text>
                        </Pressable>
                      ))}
                  </Row>
                ) : null}
              </View>
            </View>
          );
        }}
        ListEmptyComponent={<Muted style={{ textAlign: 'center', padding: 24 }}>Noch keine Nachrichten.</Muted>}
      />
      <View style={[styles.composer, { borderTopColor: t.border, backgroundColor: t.surface }]}>
        <TextInput
          testID="composer"
          value={draft}
          onChangeText={setDraft}
          placeholder="Nachricht schreiben"
          placeholderTextColor={t.muted}
          onSubmitEditing={send}
          style={[styles.input, { color: t.text, borderColor: t.border }]}
        />
        <Button testID="send" label="Senden" onPress={send} disabled={!draft.trim()} />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  header: { padding: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  list: { padding: 12, gap: 10 },
  msgRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  bubble: { borderRadius: 14, padding: 10, borderWidth: StyleSheet.hairlineWidth, gap: 2 },
  reaction: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 8, paddingVertical: 2 },
  composer: { flexDirection: 'row', gap: 8, padding: 10, borderTopWidth: StyleSheet.hairlineWidth, alignItems: 'center' },
  input: { flex: 1, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
});
