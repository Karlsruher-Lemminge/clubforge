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
  setRudelPreview,
  setRudelRole,
  updateRudel,
  cap as up,
  type GroupTerms,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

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
import { FAMILY, FS } from '../../src/ui/fonts';
import { Avatar, Badge, Button, Card, Chip, EmptyState, Group, ListRow, Loading, NavyHeader, Section, Segmented, StatusPill, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { ReportQueue } from '../../src/ui/report-queue';
import { RudelNews } from '../../src/ui/news';
import { RudelForm } from '../../src/ui/rudel-form';
import { CAPABILITY_LABEL, iconEmoji, VISIBILITY } from '../../src/ui/rudel-meta';
import { useTheme } from '../../src/ui/theme';
import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';

type Tab = 'kanal' | 'themen' | 'mitglieder' | 'info';

const wrap = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, alignItems: 'center' as const };

/** Zweistufig: erst „Sicher?“, dann ausführen – für Austreten, Entfernen, Archivieren. */
function ConfirmButton({ label, confirmLabel = 'Wirklich?', onConfirm, testID }: { label: string; confirmLabel?: string; onConfirm: () => void; testID: string }) {
  const [armed, setArmed] = useState(false);
  return (
    <Button
      testID={testID}
      kind={armed ? 'danger' : 'secondary'}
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
  const g = useTerms();
  const terms = useAllTerms();
  const M = terms.member;
  const db = usePowerSync();
  const me = useMe();
  const { rudel, isLoading } = useRudel(id);
  const isClubAdmin = useIsClubAdmin();
  const [tab, setTab] = useState<Tab | null>(null);
  const back = () => (router.canGoBack() ? router.back() : router.replace('/rudel'));

  if (isLoading || !rudel)
    return (
      <View testID="rudel-page" style={{ flex: 1, backgroundColor: t.bg }}>
        <NavyHeader onBack={back} />
        {isLoading ? <Loading /> : <EmptyState>{up(g.this.nom)} gibt es (für dich) nicht.</EmptyState>}
      </View>
    );

  const member = rudel.my_role !== null;
  const canManage = rudel.my_role === 'admin' || (isClubAdmin && member);
  const archived = rudel.archived_at !== null;
  const active: Tab = tab ?? (member ? 'kanal' : 'info');
  const tabs: { key: Tab; label: string; testID: string }[] = [
    ...(member
      ? ([
          { key: 'kanal', label: terms.channel.one, testID: 'tab-kanal' },
          { key: 'themen', label: terms.topic.other, testID: 'tab-themen' },
        ] as const)
      : []),
    { key: 'mitglieder', label: M.other, testID: 'tab-mitglieder' },
    { key: 'info', label: 'Infos', testID: 'tab-info' },
  ];

  return (
    <View testID="rudel-page" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader onBack={back}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Avatar name={rudel.name} color={rudel.color} size={44} />
          <View style={{ flex: 1 }}>
            <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xl, lineHeight: 27, color: t.onNavy }}>
              {rudel.name}
            </Text>
            <Text testID="rudel-meta" style={{ fontSize: FS.sm, color: t.mutedOnNavy }}>
              {[rudel.department_name, VISIBILITY[rudel.visibility].label, `${rudel.member_count} ${rudel.member_count === 1 ? M.one : M.other}`].filter(Boolean).join(', ')}
            </Text>
          </View>
          {archived ? <StatusPill testID="rudel-archived-pill" label="Archiviert" color={t.declined} /> : null}
        </View>
        {!member && !archived ? (
          <View style={{ alignSelf: 'flex-start' }}>
            {rudel.request_status === 'pending' ? (
              <StatusPill testID="rudel-requested" label={`Angefragt, ein ${g.compound}-Admin entscheidet`} color={t.waitlist} />
            ) : (
              <Button
                testID="rudel-join"
                onNavy
                kind="toggle"
                active
                label={rudel.visibility === 'open' ? 'Beitreten' : 'Beitritt anfragen'}
                onPress={() => void joinRudel(db, me, rudel.id, rudel.visibility)}
              />
            )}
          </View>
        ) : null}
      </NavyHeader>
      <View style={{ paddingHorizontal: 16, paddingVertical: 10, backgroundColor: t.bg, alignItems: 'center' }}>
        <View style={{ width: '100%', maxWidth: 960 }}>
          <Segmented value={active} onChange={setTab} options={tabs.map((x) => ({ key: x.key, label: x.label, testID: x.testID }))} />
        </View>
      </View>

      {active === 'kanal' && member ? <Chat conversationId={rudel.conversation_id} /> : null}
      {active === 'themen' && member ? <TopicsTab rudel={rudel} me={me} archived={archived} /> : null}
      {active === 'mitglieder' ? <MembersTab rudel={rudel} member={member} canManage={canManage && !archived} me={me} /> : null}
      {active === 'info' ? <InfoTab rudel={rudel} member={member} canManage={canManage && !archived} isClubAdmin={isClubAdmin} me={me} /> : null}
    </View>
  );
}

/** Eigene ScrollView statt Screen: Die Seite hat bereits einen festen Kopf. */
function Scroll({ children, testID }: { children: ReactNode; testID: string }) {
  return (
    <ScrollView testID={testID} contentContainerStyle={{ padding: 16, paddingTop: 4, gap: 20, maxWidth: 960, width: '100%', alignSelf: 'center' }}>
      {children}
    </ScrollView>
  );
}

// ---------------------------------------------------------------- Themen

/** Themen des Rudels (F-CHAT-01): Liste mit Ungelesen-Zähler, Anlegen mit Betreff und „nur Admins schreiben“. */
function TopicsTab({ rudel, me, archived }: { rudel: RudelRow; me: string; archived: boolean }) {
  const db = usePowerSync();
  const t = useTheme();
  const T = useAllTerms().topic;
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
      <View style={wrap}>
        {!archived ? <Button testID="topic-new" kind="toggle" label={T.new} active={open} onPress={() => setOpen(!open)} /> : null}
        <Chip
          testID="topics-subscribe-new"
          label={`Neue ${T.other} abonnieren: ${subscribeNew ? 'an' : 'aus'}`}
          selected={subscribeNew}
          onPress={() => void setRudelNotificationPref(db, me, rudel.id, !subscribeNew)}
        />
      </View>
      {open ? (
        <Card testID="topic-form">
          <TextField testID="topic-subject" label="Betreff" value={subject} onChangeText={setSubject} maxLength={120} />
          <SwitchRow testID="topic-admins-only" label="Nur Admins schreiben" value={adminsOnly} onChange={setAdminsOnly} />
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="topic-create" label={`${T.one} anlegen`} disabled={!subject.trim()} onPress={() => void create()} />
          </View>
        </Card>
      ) : null}
      {topics.data.length === 0 ? <EmptyState>{`Noch keine ${T.other}. Über „${T.new}“ legst du ${T.a.acc} an.`}</EmptyState> : null}
      {topics.data.length ? (
        <Group>
          {topics.data.map((c) => (
            <ListRow
              key={c.id}
              testID={`topic-${c.id}`}
              onPress={() => router.push(`/chats/${c.id}`)}
              title={c.subject ?? ''}
              titleStyle={{ fontWeight: c.unread > 0 ? '900' : '700' }}
              trailing={
                <View style={wrap}>
                  {c.locked ? <StatusPill label="gesperrt" color={t.declined} /> : null}
                  {c.admins_only_post ? <StatusPill label="nur Admins" color={t.waitlist} /> : null}
                  {c.unread > 0 ? <Badge testID="topic-unread" count={c.unread} /> : null}
                </View>
              }
            />
          ))}
        </Group>
      ) : null}
    </Scroll>
  );
}

// ---------------------------------------------------------------- Mitglieder

function MembersTab({ rudel, member, canManage, me }: { rudel: RudelRow; member: boolean; canManage: boolean; me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const g = useTerms();
  const M = useAllTerms().member;
  const members = useRudelMembers(rudel.id);
  const requests = useJoinRequests(rudel.id);
  const [search, setSearch] = useState('');
  const addable = useAddableMembers(rudel.id, search.trim());

  return (
    <Scroll testID="members-tab">
      {!member ? <Text style={{ fontSize: FS.md, color: t.muted }}>Die vollständige Liste sehen nur {M.other}. Hier stehen die Admins {g.the.gen}.</Text> : null}

      {canManage && requests.data.length > 0 ? (
        <Section title="Beitrittsanfragen" testID="join-requests">
          <Group>
            {requests.data.map((q) => (
              <ListRow
                key={q.id}
                testID={`request-${q.id}`}
                leading={<Avatar name={q.display_name} color={q.avatar_color} />}
                title={q.display_name ?? 'Unbekannt'}
                subtitle={
                  <View style={[wrap, { marginTop: 6 }]}>
                    <Button testID={`request-accept-${q.id}`} label="Annehmen" disabled={q.pending > 0} onPress={() => void decideJoinRequest(db, q.id, true)} />
                    <Button testID={`request-reject-${q.id}`} kind="secondary" label="Ablehnen" disabled={q.pending > 0} onPress={() => void decideJoinRequest(db, q.id, false)} />
                  </View>
                }
              />
            ))}
          </Group>
        </Section>
      ) : null}

      {canManage ? (
        <Section title="Meldungen" testID="rudel-reports">
          <ReportQueue rudelId={rudel.id} />
        </Section>
      ) : null}

      <Group>
        {members.data.map((m) => (
          <View key={m.id} testID={`member-${m.member_id}`}>
            <ListRow
              testID={`profile-link-${m.member_id}`}
              onPress={() => router.push(`/verzeichnis/${m.member_id}`)}
              leading={<Avatar id={m.member_id} name={m.display_name} color={m.avatar_color} />}
              title={m.display_name ?? 'Unbekannt'}
              trailing={m.role === 'admin' ? <StatusPill testID={`admin-pill-${m.member_id}`} label="Admin" color={t.primary} /> : undefined}
            />
            {canManage && m.member_id !== me ? (
              <View style={[wrap, { paddingHorizontal: 14, paddingBottom: 10 }]}>
                <Button
                  testID={`role-${m.member_id}`}
                  kind="secondary"
                  label={m.role === 'admin' ? `${up(M.to)} machen` : 'Zum Admin machen'}
                  onPress={() => void setRudelRole(db, rudel.id, m.member_id, m.role === 'admin' ? 'member' : 'admin')}
                />
                {rudel.kind !== 'all_members' ? (
                  <ConfirmButton testID={`remove-${m.member_id}`} label="Entfernen" onConfirm={() => void removeRudelMember(db, rudel.id, m.member_id)} />
                ) : null}
              </View>
            ) : null}
          </View>
        ))}
      </Group>

      {canManage ? (
        <Section title={`${M.one} hinzufügen`}>
          <TextField testID="add-member-search" label="Name suchen" value={search} onChangeText={setSearch} />
          {search.trim().length >= 2 && addable.data.length ? (
            <Group>
              {addable.data.map((a) => (
                <ListRow
                  key={a.id}
                  leading={<Avatar name={a.display_name} color={a.avatar_color} />}
                  title={a.display_name}
                  trailing={<Button testID={`add-${a.id}`} label="Hinzufügen" onPress={() => void addRudelMember(db, rudel.id, a.id).then(() => setSearch(''))} />}
                />
              ))}
            </Group>
          ) : null}
        </Section>
      ) : null}
    </Scroll>
  );
}

// ---------------------------------------------------------------- Infos

/** „Termine anlegen dürfen: Rudel-Admins und Trainer:innen“ (F-RUD-06 AK3). */
function sentence(g: GroupTerms, members: string, cap: Capability, grants: GrantRow[]): string {
  const who = grants
    .filter((x) => x.capability === cap)
    .map((x) => (x.subject_type === 'all_members' ? `alle ${members}` : x.subject_type === 'admins' ? `${g.compound}-Admins` : (x.role_name ?? x.member_name ?? 'einzelne Person')));
  const list = who.length ? who.join(', ') : `nur ${g.compound}-Admins`;
  return `${CAPABILITY_LABEL[cap]} dürfen: ${list}`;
}

/** Terminvorschau (Migration 0032): Gruppen- und Vereins-Admins zeigen Titel und Zeit der Termine allen im Verein. */
function PreviewSetting({ rudel }: { rudel: RudelRow }) {
  const db = usePowerSync();
  const t = useTheme();
  const g = useTerms();
  const { event: E, member: M } = useAllTerms();
  const on = !!rudel.preview_events;
  return (
    <Section title={`${E.other} als Vorschau`} testID="preview-setting">
      {rudel.visibility === 'private' ? (
        <Text testID="preview-setting-private" style={{ fontSize: FS.sm, color: t.muted }}>
          {`Private ${g.other} zeigen keine Vorschau. Dafür muss ${g.this.nom} offen oder auf Anfrage sein.`}
        </Text>
      ) : (
        <Card>
          <SwitchRow
            testID="preview-setting-toggle"
            label={`${E.other} für alle ${M.other} des Vereins zeigen`}
            help={`Alle ${M.other} des Vereins sehen Titel und Zeit eurer ${E.other}, nicht Ort und Details. Aus dem Kalender heraus können sie beitreten.`}
            value={on}
            onChange={(v) => void setRudelPreview(db, rudel.id, v)}
          />
        </Card>
      )}
    </Section>
  );
}

function InfoTab({ rudel, member, canManage, isClubAdmin, me }: { rudel: RudelRow; member: boolean; canManage: boolean; isClubAdmin: boolean; me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const g = useTerms();
  const M = useAllTerms().member;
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
      {member ? <RudelNews rudelId={rudel.id} /> : null}
      <View style={{ gap: 8, maxWidth: 720 }}>
        <Text testID="rudel-description" style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>
          {rudel.description || 'Keine Beschreibung.'}
        </Text>
        <Text style={{ fontSize: FS.sm, color: t.muted }}>
          {iconEmoji(rudel.icon)} {rudel.department_name ?? 'Abteilungsübergreifend'}, {VISIBILITY[rudel.visibility].label}: {VISIBILITY[rudel.visibility].hint(g)}
        </Text>
      </View>

      <Section title="Admins">
        {admins.length ? (
          <Group>
            {admins.map((a) => (
              <ListRow key={a.id} leading={<Avatar name={a.display_name} color={a.avatar_color} />} title={a.display_name ?? ''} />
            ))}
          </Group>
        ) : (
          <Text style={{ fontSize: FS.md, color: t.muted }}>Nicht verfügbar.</Text>
        )}
      </Section>

      {member ? (
        <Section title="Wer darf was?" testID="capabilities">
          <Group>
            {CAPABILITIES.map((cap) => (
              <ListRow
                key={cap}
                title={
                  <Text testID={`cap-${cap}`} style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
                    {sentence(g, M.other, cap, grants.data)}
                  </Text>
                }
                subtitle={
                  canManage ? (
                    <View style={[wrap, { marginTop: 6 }]}>
                      <Chip testID={`cap-${cap}-all_members`} label={`Alle ${M.other}`} selected={has(cap, 'all_members')} onPress={() => toggle(cap, { type: 'all_members' })} />
                      <Chip testID={`cap-${cap}-admins`} label={`${g.compound}-Admins`} selected={has(cap, 'admins')} onPress={() => toggle(cap, { type: 'admins' })} />
                      {roles.data.map((r) => (
                        <Chip key={r.id} testID={`cap-${cap}-role-${r.name}`} label={r.name} selected={has(cap, 'role', r.id)} onPress={() => toggle(cap, { type: 'role', id: r.id })} />
                      ))}
                    </View>
                  ) : undefined
                }
              />
            ))}
          </Group>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{g.compound}-Admins und Vereins-Admins (als Mitglied) dürfen immer alles.</Text>
        </Section>
      ) : null}

      {canManage && rudel.kind !== 'all_members' && rudel.archived_at === null ? <PreviewSetting rudel={rudel} /> : null}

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
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="rudel-edit" kind="secondary" label={`${g.one} bearbeiten`} onPress={() => setEditing(true)} />
          </View>
        )
      ) : null}

      {member ? (
        <View style={wrap}>
          <Button
            testID="rudel-hide"
            kind="secondary"
            label={rudel.hidden ? `In „Meine ${g.other}“ einblenden` : `In „Meine ${g.other}“ ausblenden`}
            onPress={() => void hideRudel(db, me, rudel.id, !rudel.hidden)}
          />
          {canLeave ? (
            <ConfirmButton
              testID="rudel-leave"
              label={`${g.one} verlassen`}
              confirmLabel="Wirklich verlassen?"
              onConfirm={() => {
                void leaveRudel(db, me, rudel.id);
                router.replace('/rudel');
              }}
            />
          ) : null}
        </View>
      ) : null}
      {member && !canLeave && rudel.archived_at === null ? <Text style={{ fontSize: FS.sm, color: t.muted }}>Aus {g.this.dat} kann man nicht austreten.</Text> : null}
      {isClubAdmin && member && rudel.kind !== 'all_members' && rudel.archived_at === null ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <ConfirmButton testID="rudel-archive" label={`${g.one} archivieren`} confirmLabel="Wirklich archivieren?" onConfirm={() => void archiveRudel(db, rudel.id)} />
        </View>
      ) : null}
    </Scroll>
  );
}
