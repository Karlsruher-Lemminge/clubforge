/** Rudel-Seite (F-RUD-02): Kopf mit Beitreten/Verlassen, Tabs Kanal, Mitglieder und Infos. */
import {
  addRudelMember,
  archiveRudel,
  CAPABILITIES,
  type Capability,
  createTopic,
  type CapabilitySubject,
  decideJoinRequest,
  hideRudel,
  joinRudel,
  leaveRudel,
  removeRudelMember,
  setRudelCapabilities,
  setRudelNotificationPref,
  setRudelRole,
  updateRudel,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { Pressable, ScrollView, TextInput, View } from 'react-native';

import {
  type GrantRow,
  type RudelRow,
  useAddableMembers,
  useCapabilityGrants,
  useClubRoles,
  useIsClubAdmin,
  useJoinRequests,
  useRudel,
  useRudelMembers,
  useRudelSubscribeNewTopics,
  useTopics,
} from '../../src/data';
import { useMe } from '../../src/session';
import { Chat } from '../../src/ui/chat';
import { Avatar, Body, Button, Card, Empty, Loading, Muted, Pill, Row, Title } from '../../src/ui/kit';
import { RudelForm } from '../../src/ui/rudel-form';
import { CAPABILITY_LABEL, iconEmoji, VISIBILITY } from '../../src/ui/rudel-meta';
import { useTheme } from '../../src/ui/theme';

type Tab = 'kanal' | 'themen' | 'mitglieder' | 'info';

/** Zweistufig: erst „Sicher?“, dann ausführen – für Austreten, Entfernen, Archivieren. */
function ConfirmButton({ label, confirmLabel = 'Wirklich?', onConfirm, testID }: { label: string; confirmLabel?: string; onConfirm: () => void; testID: string }) {
  const [armed, setArmed] = useState(false);
  return (
    <Button
      testID={testID}
      kind="secondary"
      color="#c53030"
      label={armed ? confirmLabel : label}
      onPress={() => {
        if (armed) {
          setArmed(false);
          onConfirm();
        } else setArmed(true);
      }}
    />
  );
}

export default function RudelPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { rudel, isLoading } = useRudel(id);
  const isClubAdmin = useIsClubAdmin();
  const [tab, setTab] = useState<Tab | null>(null);

  if (isLoading) return <Loading />;
  if (!rudel) return <Empty>Dieses Rudel gibt es (für dich) nicht.</Empty>;

  const member = rudel.my_role !== null;
  const canManage = rudel.my_role === 'admin' || (isClubAdmin && member);
  const archived = rudel.archived_at !== null;
  const active: Tab = tab ?? (member ? 'kanal' : 'info');

  return (
    <View testID="rudel-page" style={{ flex: 1, backgroundColor: t.bg }}>
      <View style={{ padding: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: t.border }}>
        <Row>
          <Button kind="secondary" label="‹" onPress={() => (router.canGoBack() ? router.back() : router.replace('/rudel'))} />
          <Avatar name={rudel.name} color={rudel.color} />
          <View style={{ flex: 1 }}>
            <Title style={{ fontSize: 20 }}>{rudel.name}</Title>
            <Muted testID="rudel-meta">
              {[rudel.department_name, VISIBILITY[rudel.visibility].label, `${rudel.member_count} Mitglieder`].filter(Boolean).join(' · ')}
            </Muted>
          </View>
          {archived ? <Pill testID="rudel-archived-pill" label="Archiviert" color="#718096" /> : null}
        </Row>
        {!member && !archived ? (
          <Row>
            {rudel.request_status === 'pending' ? (
              <Pill testID="rudel-requested" label="Angefragt – ein Rudel-Admin entscheidet" color="#7c3aed" />
            ) : (
              <Button
                testID="rudel-join"
                label={rudel.visibility === 'open' ? 'Beitreten' : 'Beitritt anfragen'}
                onPress={() => void joinRudel(db, me, rudel.id, rudel.visibility)}
              />
            )}
          </Row>
        ) : null}
        <Row>
          {member ? <Tabbtn id="kanal" label="Kanal" active={active} set={setTab} /> : null}
          {member ? <Tabbtn id="themen" label="Themen" active={active} set={setTab} /> : null}
          <Tabbtn id="mitglieder" label="Mitglieder" active={active} set={setTab} />
          <Tabbtn id="info" label="Infos" active={active} set={setTab} />
        </Row>
      </View>

      {active === 'kanal' && member ? <Chat conversationId={rudel.conversation_id} /> : null}
      {active === 'themen' && member ? <TopicsTab rudel={rudel} me={me} archived={archived} /> : null}
      {active === 'mitglieder' ? <MembersTab rudel={rudel} member={member} canManage={canManage && !archived} me={me} /> : null}
      {active === 'info' ? <InfoTab rudel={rudel} member={member} canManage={canManage && !archived} isClubAdmin={isClubAdmin} me={me} /> : null}
    </View>
  );
}

function Tabbtn({ id, label, active, set }: { id: Tab; label: string; active: Tab; set: (t: Tab) => void }) {
  return <Button kind="toggle" testID={`tab-${id}`} label={label} active={active === id} onPress={() => set(id)} />;
}

/** Eigene ScrollView statt Screen: Die Seite hat bereits einen festen Kopf. */
function Scroll({ children, testID }: { children: ReactNode; testID: string }) {
  return (
    <ScrollView testID={testID} contentContainerStyle={{ padding: 16, gap: 12, maxWidth: 960, width: '100%', alignSelf: 'center' }}>
      {children}
    </ScrollView>
  );
}

// ---------------------------------------------------------------- Themen

/** Themen des Rudels (F-CHAT-01): Liste mit Ungelesen-Zähler, Anlegen mit Betreff und „nur Admins schreiben“. */
function TopicsTab({ rudel, me, archived }: { rudel: RudelRow; me: string; archived: boolean }) {
  const db = usePowerSync();
  const t = useTheme();
  const topics = useTopics(rudel.id);
  const subscribeNew = useRudelSubscribeNewTopics(rudel.id);
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState('');
  const [adminsOnly, setAdminsOnly] = useState(false);
  const create = async () => {
    const id = await createTopic(db, me, rudel.id, subject.trim(), adminsOnly);
    setSubject('');
    setOpen(false);
    router.push(`/chats/${id}`);
  };
  return (
    <Scroll testID="topics-tab">
      {!archived ? (
        <Row>
          <Button testID="topic-new" kind="toggle" label="+ Thema" active={open} onPress={() => setOpen(!open)} />
          <Button
            testID="topics-subscribe-new"
            kind="toggle"
            label={`Neue Themen abonnieren: ${subscribeNew ? 'an' : 'aus'}`}
            active={subscribeNew}
            onPress={() => void setRudelNotificationPref(db, me, rudel.id, !subscribeNew)}
          />
        </Row>
      ) : null}
      {open ? (
        <Card testID="topic-form">
          <TextInput
            testID="topic-subject"
            value={subject}
            onChangeText={setSubject}
            maxLength={120}
            placeholder="Betreff"
            placeholderTextColor={t.muted}
            style={{ borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: t.text, borderColor: t.border, backgroundColor: t.surface }}
          />
          <Button testID="topic-admins-only" kind="toggle" label="Nur Admins schreiben" active={adminsOnly} onPress={() => setAdminsOnly(!adminsOnly)} />
          <Button testID="topic-create" label="Thema anlegen" disabled={!subject.trim()} onPress={() => void create()} />
        </Card>
      ) : null}
      {topics.data.length === 0 ? <Empty>Noch keine Themen.</Empty> : null}
      {topics.data.map((c) => (
        <Card key={c.id} testID={`topic-${c.id}`} onPress={() => router.push(`/chats/${c.id}`)}>
          <Row>
            <Body style={{ flex: 1, fontWeight: c.unread > 0 ? '800' : '600' }}>{c.subject}</Body>
            {c.locked ? <Pill label="gesperrt" color="#718096" /> : null}
            {c.admins_only_post ? <Pill label="nur Admins" color="#7c3aed" /> : null}
            {c.unread > 0 ? <Pill testID="topic-unread" label={String(c.unread)} color={t.primary} /> : null}
          </Row>
        </Card>
      ))}
    </Scroll>
  );
}

// ---------------------------------------------------------------- Mitglieder

function MembersTab({ rudel, member, canManage, me }: { rudel: RudelRow; member: boolean; canManage: boolean; me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const members = useRudelMembers(rudel.id);
  const requests = useJoinRequests(rudel.id);
  const [search, setSearch] = useState('');
  const addable = useAddableMembers(rudel.id, search.trim());

  return (
    <Scroll testID="members-tab">
      {!member ? <Muted>Die vollständige Mitgliederliste sehen nur Mitglieder. Hier stehen die Admins des Rudels.</Muted> : null}

      {canManage && requests.data.length > 0 ? (
        <View testID="join-requests" style={{ gap: 8 }}>
          <Body style={{ fontWeight: '700' }}>Beitrittsanfragen</Body>
          {requests.data.map((q) => (
            <Card key={q.id} testID={`request-${q.id}`}>
              <Row>
                <Avatar name={q.display_name} color={q.avatar_color} />
                <Body style={{ flex: 1 }}>{q.display_name ?? 'Unbekannt'}</Body>
                <Button testID={`request-accept-${q.id}`} label="Annehmen" disabled={q.pending > 0} onPress={() => void decideJoinRequest(db, q.id, true)} />
                <Button testID={`request-reject-${q.id}`} kind="secondary" label="Ablehnen" disabled={q.pending > 0} onPress={() => void decideJoinRequest(db, q.id, false)} />
              </Row>
            </Card>
          ))}
        </View>
      ) : null}

      {members.data.map((m) => (
        <Card key={m.id} testID={`member-${m.member_id}`}>
          <Pressable testID={`profile-link-${m.member_id}`} accessibilityRole="link" onPress={() => router.push(`/verzeichnis/${m.member_id}`)}>
            <Row>
              <Avatar id={m.member_id} name={m.display_name} color={m.avatar_color} />
              <Body style={{ flex: 1 }}>{m.display_name ?? 'Unbekannt'}</Body>
              {m.role === 'admin' ? <Pill testID={`admin-pill-${m.member_id}`} label="Admin" color="#095291" /> : null}
            </Row>
          </Pressable>
          {canManage && m.member_id !== me ? (
            <Row style={{ flexWrap: 'wrap' }}>
              <Button
                testID={`role-${m.member_id}`}
                kind="secondary"
                label={m.role === 'admin' ? 'Zum Mitglied machen' : 'Zum Admin machen'}
                onPress={() => void setRudelRole(db, rudel.id, m.member_id, m.role === 'admin' ? 'member' : 'admin')}
              />
              {rudel.kind !== 'all_members' ? (
                <ConfirmButton testID={`remove-${m.member_id}`} label="Entfernen" onConfirm={() => void removeRudelMember(db, rudel.id, m.member_id)} />
              ) : null}
            </Row>
          ) : null}
        </Card>
      ))}

      {canManage ? (
        <View style={{ gap: 8 }}>
          <Body style={{ fontWeight: '700' }}>Mitglied hinzufügen</Body>
          <TextInput
            testID="add-member-search"
            value={search}
            onChangeText={setSearch}
            placeholder="Name suchen"
            placeholderTextColor={t.muted}
            style={{ borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15, color: t.text, borderColor: t.border, backgroundColor: t.surface }}
          />
          {search.trim().length >= 2
            ? addable.data.map((a) => (
                <Row key={a.id}>
                  <Avatar name={a.display_name} color={a.avatar_color} />
                  <Body style={{ flex: 1 }}>{a.display_name}</Body>
                  <Button testID={`add-${a.id}`} label="Hinzufügen" onPress={() => void addRudelMember(db, rudel.id, a.id).then(() => setSearch(''))} />
                </Row>
              ))
            : null}
        </View>
      ) : null}
    </Scroll>
  );
}

// ---------------------------------------------------------------- Infos

/** „Termine anlegen dürfen: Rudel-Admins und Trainer:innen“ (F-RUD-06 AK3). */
function sentence(cap: Capability, grants: GrantRow[]): string {
  const who = grants
    .filter((g) => g.capability === cap)
    .map((g) => (g.subject_type === 'all_members' ? 'alle Mitglieder' : g.subject_type === 'admins' ? 'Rudel-Admins' : (g.role_name ?? g.member_name ?? 'einzelne Person')));
  const list = who.length ? who.join(', ') : 'nur Rudel-Admins';
  return `${CAPABILITY_LABEL[cap]} dürfen: ${list}`;
}

function InfoTab({ rudel, member, canManage, isClubAdmin, me }: { rudel: RudelRow; member: boolean; canManage: boolean; isClubAdmin: boolean; me: string }) {
  const db = usePowerSync();
  const members = useRudelMembers(rudel.id);
  const grants = useCapabilityGrants(rudel.id);
  const roles = useClubRoles();
  const [editing, setEditing] = useState(false);
  const admins = members.data.filter((m) => m.role === 'admin');
  const canLeave = member && rudel.kind === 'normal' && rudel.my_source !== 'auto' && rudel.archived_at === null;

  const toggle = (cap: Capability, subject: CapabilitySubject) => {
    const current: CapabilitySubject[] = grants.data
      .filter((g) => g.capability === cap)
      .map((g) => (g.subject_type === 'role' || g.subject_type === 'member' ? { type: g.subject_type, id: g.subject_id! } : { type: g.subject_type }));
    const same = (a: CapabilitySubject, b: CapabilitySubject) => a.type === b.type && ('id' in a ? 'id' in b && a.id === b.id : true);
    const next = current.some((c) => same(c, subject)) ? current.filter((c) => !same(c, subject)) : [...current, subject];
    void setRudelCapabilities(db, rudel.id, cap, next);
  };
  const has = (cap: Capability, type: string, id?: string) => grants.data.some((g) => g.capability === cap && g.subject_type === type && (id === undefined || g.subject_id === id));

  return (
    <Scroll testID="info-tab">
      <Body testID="rudel-description">{rudel.description || 'Keine Beschreibung.'}</Body>
      <Muted>
        {iconEmoji(rudel.icon)} {rudel.department_name ?? 'Abteilungsübergreifend'} · {VISIBILITY[rudel.visibility].label}: {VISIBILITY[rudel.visibility].hint}
      </Muted>
      <View style={{ gap: 4 }}>
        <Body style={{ fontWeight: '700' }}>Admins</Body>
        {admins.length ? admins.map((a) => <Body key={a.id}>{a.display_name}</Body>) : <Muted>Nicht verfügbar.</Muted>}
      </View>

      {member ? (
        <View testID="capabilities" style={{ gap: 8 }}>
          <Body style={{ fontWeight: '700' }}>Wer darf was?</Body>
          {CAPABILITIES.map((cap) => (
            <View key={cap} style={{ gap: 6 }}>
              <Body testID={`cap-${cap}`} style={{ fontSize: 15 }}>{sentence(cap, grants.data)}</Body>
              {canManage ? (
                <Row style={{ flexWrap: 'wrap' }}>
                  <Button kind="toggle" testID={`cap-${cap}-all_members`} label="Alle Mitglieder" active={has(cap, 'all_members')} onPress={() => toggle(cap, { type: 'all_members' })} />
                  <Button kind="toggle" testID={`cap-${cap}-admins`} label="Rudel-Admins" active={has(cap, 'admins')} onPress={() => toggle(cap, { type: 'admins' })} />
                  {roles.data.map((r) => (
                    <Button key={r.id} kind="toggle" testID={`cap-${cap}-role-${r.name}`} label={r.name} active={has(cap, 'role', r.id)} onPress={() => toggle(cap, { type: 'role', id: r.id })} />
                  ))}
                </Row>
              ) : null}
            </View>
          ))}
          <Muted>Rudel-Admins und Vereins-Admins (als Mitglied) dürfen immer alles.</Muted>
        </View>
      ) : null}

      {canManage ? (
        editing ? (
          <RudelForm
            full={isClubAdmin}
            submitLabel="Speichern"
            initial={{
              name: rudel.name,
              description: rudel.description ?? '',
              department_id: rudel.department_id,
              icon: rudel.icon ?? 'allgemein',
              color: rudel.color ?? '#095291',
              visibility: rudel.visibility,
            }}
            onCancel={() => setEditing(false)}
            onSubmit={(v) => {
              void updateRudel(db, {
                rudel_id: rudel.id,
                description: v.description || null,
                icon: v.icon,
                color: v.color,
                ...(isClubAdmin ? { name: v.name, visibility: v.visibility, department_id: v.department_id } : {}),
              });
              setEditing(false);
            }}
          />
        ) : (
          <Button testID="rudel-edit" kind="secondary" label="Rudel bearbeiten" onPress={() => setEditing(true)} />
        )
      ) : null}

      {member ? (
        <Row style={{ flexWrap: 'wrap' }}>
          <Button
            testID="rudel-hide"
            kind="secondary"
            label={rudel.hidden ? 'In „Meine Rudel“ einblenden' : 'In „Meine Rudel“ ausblenden'}
            onPress={() => void hideRudel(db, me, rudel.id, !rudel.hidden)}
          />
          {canLeave ? (
            <ConfirmButton
              testID="rudel-leave"
              label="Rudel verlassen"
              confirmLabel="Wirklich verlassen?"
              onConfirm={() => {
                void leaveRudel(db, me, rudel.id);
                router.replace('/rudel');
              }}
            />
          ) : null}
        </Row>
      ) : null}
      {member && !canLeave && rudel.archived_at === null ? <Muted>Aus diesem Rudel kann man nicht austreten.</Muted> : null}
      {isClubAdmin && member && rudel.kind !== 'all_members' && rudel.archived_at === null ? (
        <ConfirmButton testID="rudel-archive" label="Rudel archivieren" confirmLabel="Wirklich archivieren?" onConfirm={() => void archiveRudel(db, rudel.id)} />
      ) : null}
    </Scroll>
  );
}
