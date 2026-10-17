/** Rudel-Seite (F-RUD-02): Kopf mit Beitreten/Verlassen, Tabs Kanal, Mitglieder und Infos. */
import {
  addRudelMember,
  archiveRudel,
  CAPABILITIES,
  type Capability,
  type CapabilitySubject,
  createTopic,
  decideJoinRequest,
  fmtTerms,
  forAll,
  type GroupTerms,
  hideRudel,
  joinRudel,
  leaveRudel,
  removeRudelMember,
  setRudelCapabilities,
  setRudelNotificationPref,
  setRudelPreview,
  setRudelRole,
  updateRudel,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { ScrollView, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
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
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { Chat } from '../../src/ui/chat';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Avatar, Badge, Button, Card, Chip, ConfirmButton, EmptyState, Group, ListRow, Loading, NavyHeader, Section, Segmented, StatusPill, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { RudelNews } from '../../src/ui/news';
import { ReportQueue } from '../../src/ui/report-queue';
import { RudelForm } from '../../src/ui/rudel-form';
import { CAPABILITY_LABEL, iconEmoji, VISIBILITY } from '../../src/ui/rudel-meta';
import { useTheme } from '../../src/ui/theme';

type Tab = 'kanal' | 'themen' | 'mitglieder' | 'info';
type Tr = ReturnType<typeof useI18n>['t'];

const wrap = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, alignItems: 'center' as const };

export default function RudelPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const { t: tr } = useI18n();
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
        {isLoading ? <Loading /> : <EmptyState>{fmtTerms(tr('rudel.notFound'), g)}</EmptyState>}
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
    { key: 'info', label: tr('rudel.infos'), testID: 'tab-info' },
  ];
  const joinLabel = rudel.visibility === 'open' ? tr('rudel.join') : tr('rudel.requestJoin');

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
          {archived ? <StatusPill testID="rudel-archived-pill" label={tr('rudel.archived')} color={t.declined} /> : null}
        </View>
        {!member && !archived ? (
          <View style={{ alignSelf: 'flex-start' }}>
            {rudel.request_status === 'pending' ? (
              <StatusPill testID="rudel-requested" label={tr('rudel.requestedAdmin', { compound: g.compound })} color={t.waitlist} />
            ) : (
              <Button
                testID="rudel-join"
                onNavy
                kind="toggle"
                active
                label={joinLabel}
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
  const { t: tr } = useI18n();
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
  const subscribeState = subscribeNew ? tr('rudel.topics.on') : tr('rudel.topics.off');
  return (
    <Scroll testID="topics-tab">
      <View style={wrap}>
        {!archived ? <Button testID="topic-new" kind="toggle" label={T.new} active={open} onPress={() => setOpen(!open)} /> : null}
        <Chip
          testID="topics-subscribe-new"
          label={tr('rudel.topics.subscribe', { topics: T.other, state: subscribeState })}
          selected={subscribeNew}
          onPress={() => void setRudelNotificationPref(db, me, rudel.id, !subscribeNew)}
        />
      </View>
      {open ? (
        <Card testID="topic-form">
          <TextField testID="topic-subject" label={tr('rudel.topics.subject')} value={subject} onChangeText={setSubject} maxLength={120} />
          <SwitchRow testID="topic-admins-only" label={tr('rudel.topics.adminsOnly')} value={adminsOnly} onChange={setAdminsOnly} />
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="topic-create" label={tr('rudel.create', { one: T.one })} disabled={!subject.trim()} onPress={() => void create()} />
          </View>
        </Card>
      ) : null}
      {topics.data.length === 0 ? <EmptyState>{fmtTerms(tr('rudel.topics.empty'), T)}</EmptyState> : null}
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
                  {c.locked ? <StatusPill label={tr('rudel.topics.locked')} color={t.declined} /> : null}
                  {c.admins_only_post ? <StatusPill label={tr('rudel.topics.adminsOnlyPill')} color={t.waitlist} /> : null}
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
  const { t: tr } = useI18n();
  const g = useTerms();
  const M = useAllTerms().member;
  const members = useRudelMembers(rudel.id);
  const requests = useJoinRequests(rudel.id);
  const [search, setSearch] = useState('');
  const addable = useAddableMembers(rudel.id, search.trim());
  const unknown = tr('rudel.members.unknown');

  return (
    <Scroll testID="members-tab">
      {!member ? <Text style={{ fontSize: FS.md, color: t.muted }}>{fmtTerms(tr('rudel.members.listHint'), g, { member: M })}</Text> : null}

      {canManage && requests.data.length > 0 ? (
        <Section title={tr('rudel.members.requests')} testID="join-requests">
          <Group>
            {requests.data.map((q) => (
              <ListRow
                key={q.id}
                testID={`request-${q.id}`}
                leading={<Avatar name={q.display_name} color={q.avatar_color} />}
                title={q.display_name ?? unknown}
                subtitle={
                  <View style={[wrap, { marginTop: 6 }]}>
                    <Button testID={`request-accept-${q.id}`} label={tr('rudel.members.accept')} disabled={q.pending > 0} onPress={() => void decideJoinRequest(db, q.id, true)} />
                    <Button testID={`request-reject-${q.id}`} kind="secondary" label={tr('rudel.members.reject')} disabled={q.pending > 0} onPress={() => void decideJoinRequest(db, q.id, false)} />
                  </View>
                }
              />
            ))}
          </Group>
        </Section>
      ) : null}

      {canManage ? (
        <Section title={tr('rudel.members.reports')} testID="rudel-reports">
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
              title={m.display_name ?? unknown}
              trailing={m.role === 'admin' ? <StatusPill testID={`admin-pill-${m.member_id}`} label={tr('rudel.admin')} color={t.primary} /> : undefined}
            />
            {canManage && m.member_id !== me ? (
              <View style={[wrap, { paddingHorizontal: 14, paddingBottom: 10 }]}>
                <Button
                  testID={`role-${m.member_id}`}
                  kind="secondary"
                  label={m.role === 'admin' ? fmtTerms(tr('rudel.members.makeMember'), M) : tr('rudel.members.makeAdmin')}
                  onPress={() => void setRudelRole(db, rudel.id, m.member_id, m.role === 'admin' ? 'member' : 'admin')}
                />
                {rudel.kind !== 'all_members' ? (
                  <ConfirmButton
                    testID={`remove-${m.member_id}`}
                    label={tr('rudel.members.remove')}
                    confirm={tr('rudel.members.removeConfirm', { name: m.display_name ?? tr('rudel.members.person') })}
                    onPress={() => void removeRudelMember(db, rudel.id, m.member_id)}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        ))}
      </Group>

      {canManage ? (
        <Section title={tr('rudel.members.add', { one: M.one })}>
          <TextField testID="add-member-search" label={tr('rudel.members.searchName')} value={search} onChangeText={setSearch} />
          {search.trim().length >= 2 && addable.data.length ? (
            <Group>
              {addable.data.map((a) => (
                <ListRow
                  key={a.id}
                  leading={<Avatar name={a.display_name} color={a.avatar_color} />}
                  title={a.display_name}
                  trailing={<Button testID={`add-${a.id}`} label={tr('rudel.members.addButton')} onPress={() => void addRudelMember(db, rudel.id, a.id).then(() => setSearch(''))} />}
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

function whoOf(tr: Tr, g: GroupTerms, members: string, row: GrantRow): string {
  if (row.subject_type === 'all_members') return tr('rudel.cap.whoAll', { members });
  if (row.subject_type === 'admins') return tr('rudel.cap.whoAdmins', { compound: g.compound });
  return row.role_name ?? row.member_name ?? tr('rudel.cap.whoOne');
}

/** „Termine anlegen dürfen: Rudel-Admins und Trainer:innen“ (F-RUD-06 AK3). */
function sentence(tr: Tr, g: GroupTerms, members: string, cap: Capability, grants: GrantRow[]): string {
  const who = grants.filter((x) => x.capability === cap).map((x) => whoOf(tr, g, members, x));
  const list = who.length ? who.join(', ') : tr('rudel.cap.onlyAdmins', { compound: g.compound });
  return tr('rudel.cap.sentence', { action: CAPABILITY_LABEL[cap], list });
}

/** Terminvorschau (Migration 0032): Gruppen- und Vereins-Admins zeigen Titel und Zeit der Termine allen im Verein. */
function PreviewSetting({ rudel }: { rudel: RudelRow }) {
  const db = usePowerSync();
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const { event: E, member: M } = useAllTerms();
  const on = !!rudel.preview_events;
  return (
    <Section title={fmtTerms(tr('rudel.preview.title'), E)} testID="preview-setting">
      {rudel.visibility === 'private' ? (
        <Text testID="preview-setting-private" style={{ fontSize: FS.sm, color: t.muted }}>
          {fmtTerms(tr('rudel.preview.private'), g)}
        </Text>
      ) : (
        <Card>
          <SwitchRow
            testID="preview-setting-toggle"
            label={tr('rudel.preview.toggle', { events: E.other, members: M.other })}
            help={tr('rudel.preview.help', { events: E.other, members: M.other })}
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
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const M = terms.member;
  const members = useRudelMembers(rudel.id);
  const grants = useCapabilityGrants(rudel.id);
  const roles = useClubRoles();
  const [editing, setEditing] = useState(false);
  const admins = members.data.filter((m) => m.role === 'admin');
  const canLeave = member && rudel.kind === 'normal' && rudel.my_source !== 'auto' && rudel.archived_at === null;

  const toggle = (cap: Capability, subject: CapabilitySubject) => {
    const current: CapabilitySubject[] = grants.data
      .filter((row) => row.capability === cap)
      .map((row) => (row.subject_type === 'role' || row.subject_type === 'member' ? { type: row.subject_type, id: row.subject_id! } : { type: row.subject_type }));
    const same = (a: CapabilitySubject, b: CapabilitySubject) => a.type === b.type && ('id' in a ? 'id' in b && a.id === b.id : true);
    const next = current.some((c) => same(c, subject)) ? current.filter((c) => !same(c, subject)) : [...current, subject];
    void setRudelCapabilities(db, rudel.id, cap, next);
  };
  const has = (cap: Capability, type: string, id?: string) => grants.data.some((row) => row.capability === cap && row.subject_type === type && (id === undefined || row.subject_id === id));

  return (
    <Scroll testID="info-tab">
      {member ? <RudelNews rudelId={rudel.id} /> : null}
      <View style={{ gap: 8, maxWidth: 720 }}>
        <Text testID="rudel-description" style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>
          {rudel.description || tr('rudel.noDescription')}
        </Text>
        <Text style={{ fontSize: FS.sm, color: t.muted }}>
          {iconEmoji(rudel.icon)} {rudel.department_name ?? forAll(terms.department)}, {VISIBILITY[rudel.visibility].label}: {VISIBILITY[rudel.visibility].hint(g)}
        </Text>
      </View>

      <Section title={tr('rudel.admins')}>
        {admins.length ? (
          <Group>
            {admins.map((a) => (
              <ListRow key={a.id} leading={<Avatar name={a.display_name} color={a.avatar_color} />} title={a.display_name ?? ''} />
            ))}
          </Group>
        ) : (
          <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('rudel.unavailable')}</Text>
        )}
      </Section>

      {member ? (
        <Section title={tr('rudel.whoCan')} testID="capabilities">
          <Group>
            {CAPABILITIES.map((cap) => (
              <ListRow
                key={cap}
                title={
                  <Text testID={`cap-${cap}`} style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
                    {sentence(tr, g, M.other, cap, grants.data)}
                  </Text>
                }
                subtitle={
                  canManage ? (
                    <View style={[wrap, { marginTop: 6 }]}>
                      <Chip testID={`cap-${cap}-all_members`} label={tr('rudel.allMembers', { members: M.other })} selected={has(cap, 'all_members')} onPress={() => toggle(cap, { type: 'all_members' })} />
                      <Chip testID={`cap-${cap}-admins`} label={tr('rudel.compoundAdmins', { compound: g.compound })} selected={has(cap, 'admins')} onPress={() => toggle(cap, { type: 'admins' })} />
                      {roles.data.map((r) => (
                        <Chip key={r.id} testID={`cap-${cap}-role-${r.name}`} label={r.name} selected={has(cap, 'role', r.id)} onPress={() => toggle(cap, { type: 'role', id: r.id })} />
                      ))}
                    </View>
                  ) : undefined
                }
              />
            ))}
          </Group>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('rudel.alwaysAll', { compound: g.compound })}</Text>
        </Section>
      ) : null}

      {canManage && rudel.kind !== 'all_members' && rudel.archived_at === null ? <PreviewSetting rudel={rudel} /> : null}

      {canManage ? (
        editing ? (
          <RudelForm
            full={isClubAdmin}
            submitLabel={tr('common.save')}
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
            <Button testID="rudel-edit" kind="secondary" label={tr('rudel.edit', { one: g.one })} onPress={() => setEditing(true)} />
          </View>
        )
      ) : null}

      {member ? (
        <View style={wrap}>
          <Button
            testID="rudel-hide"
            kind="secondary"
            label={rudel.hidden ? tr('rudel.showInMine', { other: g.other }) : tr('rudel.hideFromMine', { other: g.other })}
            onPress={() => void hideRudel(db, me, rudel.id, !rudel.hidden)}
          />
          {canLeave ? (
            <ConfirmButton
              testID="rudel-leave"
              label={tr('rudel.leave', { one: g.one })}
              confirm={tr('rudel.leaveConfirm')}
              onPress={() => {
                void leaveRudel(db, me, rudel.id);
                router.replace('/rudel');
              }}
            />
          ) : null}
        </View>
      ) : null}
      {member && !canLeave && rudel.archived_at === null ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('errors.cannot_leave', { thisGroup: g.this.dat })}</Text> : null}
      {isClubAdmin && member && rudel.kind !== 'all_members' && rudel.archived_at === null ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <ConfirmButton testID="rudel-archive" label={tr('rudel.archive', { one: g.one })} confirm={tr('rudel.archiveConfirm')} onPress={() => void archiveRudel(db, rudel.id)} />
        </View>
      ) : null}
    </Scroll>
  );
}
