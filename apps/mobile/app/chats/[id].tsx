/** Eine Unterhaltung mit Kopf (Titel, Benachrichtigungen, archivieren, bei Gruppen die Beteiligten) und dem Chat darunter. */
import {
  addParticipants,
  archiveForMe,
  blockMember,
  leaveConversation,
  NOTIFY_LEVEL_LABEL,
  type NotifyLevelChoice,
  setNotifyLevel,
  TTL_DAYS,
  ttlDays,
  ttlLabel,
  unblockMember,
  updateConversation,
  type MessageTtlDays,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { TextInput, View } from 'react-native';

import { chatTitle, useConversation, useMemberNames, useMemberSearch, useMyBlocks } from '../../src/data';
import { errorText, runOnline } from '../../src/online';
import { useMe, useSession } from '../../src/session';
import { Chat } from '../../src/ui/chat';
import { Avatar, Body, Button, Muted, Row, Title } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const ids = (raw: string | null): string[] => {
  try {
    return raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    return [];
  }
};

export default function Conversation() {
  const { id, occ } = useLocalSearchParams<{ id: string; occ?: string }>();
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { conversation: c } = useConversation(id);
  const [panel, setPanel] = useState(false);
  const [ttlPanel, setTtlPanel] = useState(false);
  const people = ids(c?.participant_ids ?? null);
  const group = c?.kind === 'dm' && people.length > 2;
  const other = c?.kind === 'dm' && people.length === 2 ? people.find((p) => p !== me) : undefined;
  const blocks = useMyBlocks();
  const iBlocked = !!other && blocks.data.some((b) => b.member_id === other);

  const ttl = ttlDays(c?.message_ttl);
  const title = c ? chatTitle(c) : occ ? 'Chat zum Termin' : 'Unterhaltung';
  const back = () => (router.canGoBack() ? router.back() : router.replace('/chats'));

  return (
    <View testID="conversation-page" style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ padding: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: t.border }}>
        <Row>
          <Button kind="secondary" label="‹" onPress={back} />
          <View style={{ flex: 1 }}>
            <Title style={{ fontSize: 20 }} >{title}</Title>
            <Muted testID="conversation-meta">
              {c?.kind === 'topic' ? `Thema in ${c.rudel_name ?? 'Rudel'}` : c?.kind === 'channel' ? 'Kanal' : c?.kind === 'event' ? 'Chat zum Termin' : c?.kind === 'dm' ? `${people.length} Personen` : ''}
              {c?.locked ? ' · gesperrt' : ''}
              {c?.admins_only_post ? ' · nur Admins schreiben' : ''}
            </Muted>
            {ttl ? <Muted testID="ttl-badge">{`⏱ ${ttlLabel(ttl)}`}</Muted> : null}
          </View>
        </Row>
        {c ? (
          <View testID="chat-notify" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
            <Muted>Benachrichtigungen:</Muted>
            {(['default', 'all', 'mentions', 'muted'] as NotifyLevelChoice[]).map((choice) => (
              <Button
                key={choice}
                testID={`chat-level-${choice}`}
                kind="toggle"
                label={NOTIFY_LEVEL_LABEL[choice]}
                active={(c.notify_level ?? 'default') === choice}
                onPress={() => void setNotifyLevel(db, me, c.id, choice === 'default' ? null : choice)}
              />
            ))}
          </View>
        ) : null}
        {c ? (
          <Row style={{ flexWrap: 'wrap' }}>
            <Button
              testID="chat-archive"
              kind="secondary"
              label="Archivieren"
              onPress={() => {
                void archiveForMe(db, me, c.id, true);
                back();
              }}
            />
            {c.may_set_ttl ? <Button testID="chat-ttl" kind="toggle" label="Selbstlöschend" active={ttlPanel} onPress={() => setTtlPanel(!ttlPanel)} /> : null}
            {group ? <Button testID="chat-people" kind="toggle" label="Beteiligte" active={panel} onPress={() => setPanel(!panel)} /> : null}
            {other ? (
              <Button
                testID="chat-block"
                kind="secondary"
                color="#c53030"
                label={iBlocked ? 'Blockade aufheben' : 'Blockieren'}
                onPress={() => void (iBlocked ? unblockMember(db, me, other) : blockMember(db, me, other))}
              />
            ) : null}
            {c.kind === 'topic' && (c.my_role === 'admin' || c.club_admin) ? (
              <>
                <Button testID="topic-lock" kind="secondary" label={c.locked ? 'Entsperren' : 'Sperren'} onPress={() => void updateConversation(db, { conversation_id: c.id, locked: !c.locked })} />
                <Button
                  testID="topic-admins-only"
                  kind="secondary"
                  label={c.admins_only_post ? 'Alle dürfen schreiben' : 'Nur Admins schreiben'}
                  onPress={() => void updateConversation(db, { conversation_id: c.id, admins_only_post: !c.admins_only_post })}
                />
              </>
            ) : null}
          </Row>
        ) : null}
        {ttlPanel && c ? <TtlPanel conversationId={c.id} current={ttl} /> : null}
        {group && panel && c ? <People conversationId={c.id} people={people} me={me} /> : null}
      </View>
      <Chat conversationId={id} occurrenceId={occ} />
    </View>
  );
}

/**
 * Selbstlöschende Nachrichten einstellen (F-CHAT-09): online-only, der Server prüft die Berechtigung. Beim Einschalten
 * erst der Hinweis auf die Grenzen (AK7), dann die Bestätigung; Ausschalten gilt sofort.
 */
function TtlPanel({ conversationId, current }: { conversationId: string; current: number | null }) {
  const { auth } = useSession();
  const t = useTheme();
  const [choice, setChoice] = useState<MessageTtlDays | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const apply = async (days: MessageTtlDays | null) => {
    setBusy(true);
    setError(null);
    try {
      await runOnline(auth, 'conversation.set_message_ttl', { conversation_id: conversationId, ttl_days: days });
      setChoice(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View testID="ttl-panel" style={{ gap: 8 }}>
      <Muted>Gilt nur für neue Nachrichten. Bearbeiten verlängert die Frist nicht.</Muted>
      <Row style={{ flexWrap: 'wrap' }}>
        <Button testID="ttl-off" kind="toggle" label="Aus" active={current === null} disabled={busy} onPress={() => void apply(null)} />
        {TTL_DAYS.map((d) => (
          <Button key={d} testID={`ttl-${d}`} kind="toggle" label={ttlLabel(d)} active={choice === d || (choice === null && current === d)} disabled={busy} onPress={() => (d === current ? setChoice(null) : setChoice(d))} />
        ))}
      </Row>
      {choice ? (
        <View testID="ttl-hint" style={{ gap: 8, borderWidth: 1, borderRadius: 10, padding: 10, borderColor: t.border }}>
          <Body>
            Bitte beachten: Inhalte lassen sich vorher kopieren oder per Screenshot sichern. Bereits zugestellte Push-Benachrichtigungen können auf
            Geräten stehen bleiben. Backups enthalten abgelaufene Nachrichten noch bis zu 30 Tage.
          </Body>
          <Button testID="ttl-confirm" label={`Auf ${ttlLabel(choice)} stellen`} disabled={busy} onPress={() => void apply(choice)} />
        </View>
      ) : null}
      {error ? <Muted testID="ttl-error" style={{ color: t.danger }}>{error}</Muted> : null}
    </View>
  );
}

/** Gruppen-DM: Beteiligte, Personen hinzufügen, Gruppe verlassen (F-CHAT-06 AK2). */
function People({ conversationId, people, me }: { conversationId: string; people: string[]; me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const names = useMemberNames(people);
  const [search, setSearch] = useState('');
  const found = useMemberSearch(search.trim());
  const [armed, setArmed] = useState(false);
  return (
    <View testID="chat-people-panel" style={{ gap: 8 }}>
      {names.data.map((n) => (
        <Row key={n.id}>
          <Avatar name={n.display_name} color={n.avatar_color} size={24} />
          <Body>{n.display_name}{n.id === me ? ' (du)' : ''}</Body>
        </Row>
      ))}
      {people.length < 10 ? (
        <>
          <TextInput
            testID="people-search"
            value={search}
            onChangeText={setSearch}
            placeholder="Person hinzufügen"
            placeholderTextColor={t.muted}
            style={{ borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, color: t.text, borderColor: t.border, backgroundColor: t.surface }}
          />
          {search.trim().length >= 2
            ? found.data
                .filter((m) => !people.includes(m.id) && !m.blocked)
                .map((m) => (
                  <Row key={m.id}>
                    <Body style={{ flex: 1 }}>{m.display_name}</Body>
                    <Button
                      testID={`people-add-${m.id}`}
                      label="Hinzufügen"
                      onPress={() => {
                        void addParticipants(db, conversationId, [m.id]);
                        setSearch('');
                      }}
                    />
                  </Row>
                ))
            : null}
        </>
      ) : null}
      <Button
        testID="chat-leave"
        kind="secondary"
        color="#c53030"
        label={armed ? 'Wirklich verlassen?' : 'Gruppe verlassen'}
        onPress={() => {
          if (!armed) return setArmed(true);
          void leaveConversation(db, conversationId);
          router.replace('/chats');
        }}
      />
    </View>
  );
}
