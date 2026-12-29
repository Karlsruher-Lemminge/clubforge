/**
 * Gruppen-Seite (F-RUD-02): Kopf in der Farbe der Gruppe mit Beitreten, Reiter Kanal, Themen, Mitglieder und Infos.
 * Aufbau nach dem Entwurf „Startblock“ (A-Rudel-Seite); der Kanal bleibt als Chat im Reiter statt als Verweis.
 */
import {
  addRudelMember,
  archiveRudel,
  cap,
  CAPABILITIES,
  type Capability,
  type CapabilitySubject,
  createTopic,
  dateLocale,
  decideJoinRequest,
  fmtDay,
  fmtTerms,
  fmtTime,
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
  NO_GROUP_ICON,
  ttlDays,
  ttlLabel,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useEffect, useState } from 'react';
import { Keyboard, Platform, Pressable, View } from 'react-native';

import { useGroupImage } from '../../src/attachment-context';
import { useGroupTone } from '../../src/group-tones';
import { useAllTerms, useModule } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import {
  type GrantRow,
  type RudelRow,
  useAddableMembers,
  useCapabilityGrants,
  useClubRoles,
  useConversation,
  useIsClubAdmin,
  useJoinRequests,
  useRudel,
  useRudelMembers,
  useRudelSubscribeNewTopics,
  useTopics,
} from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { leave, leaveFromSheet } from '../../src/ui/back';
import { NextEventBar } from '../../src/ui/channel-bar';
import { Chat } from '../../src/ui/chat';
import { ChatDetails, type DetailsView } from '../../src/ui/chat-details';
import { FAMILY, FS } from '../../src/ui/fonts';
import { GroupAvatar } from '../../src/ui/group-icon';
import { Eye, EyeOff, Hash, type IconType, LogOut, MoreHorizontal, Timer, Users } from '../../src/ui/icons';
import { ReportGroupImage, useSaveGroupImage } from '../../src/ui/group-image';
import { Avatar, Badge, Button, Chip, ConfirmButton, CONTROL_TEXT_MAX, EmptyState, FormScroll, Group, IconButton, ListRow, Loading, NavyHeader, SearchToTop, SwitchFace, SwitchRow, Tabs, Tag, Text, TextField, useTightForKeyboard } from '../../src/ui/kit';
import { ChannelNews, RudelNews } from '../../src/ui/news';
import { GroupPlugins } from '../../src/ui/extensions';
import { ImageApprovals } from '../../src/ui/image-approvals';
import { LAST_OPENED, useStored } from '../../src/ui/remember';
import { ReportQueue } from '../../src/ui/report-queue';
import { RudelForm } from '../../src/ui/rudel-form';
import { CAPABILITY_LABEL, PALETTE, VISIBILITY } from '../../src/ui/rudel-meta';
import { Sheet } from '../../src/ui/sheet';
import { CARD_RADIUS, focusRing, useTheme } from '../../src/ui/theme';

type Tab = 'kanal' | 'themen' | 'mitglieder' | 'info';
type Tr = ReturnType<typeof useI18n>['t'];

const wrap = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, alignItems: 'center' as const };
const isHex = (c: string | null | undefined): c is string => /^#[0-9a-f]{6}$/i.test(c ?? '');

export default function RudelPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  // Beim nächsten Öffnen der Übersicht steht sie am Rechner wieder rechts
  const [, setOpened] = useStored<string>(LAST_OPENED['/groups']);
  useEffect(() => setOpened(id), [id, setOpened]);
  return <RudelView key={id} id={id} home="/groups" />;
}

/**
 * Die Seite einer Gruppe, unter `/groups/<id>` und für ihren Kanal unter `/chats/<id>`. `home`: Liste, aus der sie kommt.
 * `focusId`: Nachricht, zu der der Kanal springt. `resting`: steht nur neben der Liste, weil nichts gewählt ist (ohne
 * Zurück; true: nichts gilt als gelesen).
 */
export function RudelView({ id, home, focusId, resting }: { id: string; home: '/groups' | '/chats'; focusId?: string; resting?: boolean }) {
  const tone = useGroupTone();
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const M = terms.member;
  const { rudel, isLoading } = useRudel(id);
  const isClubAdmin = useIsClubAdmin();
  const tight = useTightForKeyboard();
  const [tab, setTab] = useState<Tab | null>(null);
  // Einmal springen: Wer die Reiter wechselt und zurückkommt, sieht wieder die neuesten Nachrichten
  const [focus, setFocus] = useState(focusId);
  const back = resting !== undefined ? undefined : () => (router.canGoBack() ? router.back() : router.replace(home));

  if (isLoading || !rudel)
    return (
      <View testID="rudel-page" style={{ flex: 1, backgroundColor: t.bg }}>
        <NavyHeader onBack={back} />
        {isLoading ? <Loading /> : <EmptyState icon={Users} title={fmtTerms(tr('rudel.notFoundTitle'), g)}>{tr('rudel.notFound')}</EmptyState>}
      </View>
    );

  const member = rudel.my_role !== null;
  const canManage = rudel.my_role === 'admin' || (isClubAdmin && member);
  const archived = rudel.archived_at !== null;
  const active: Tab = tab ?? (member ? 'kanal' : 'info');
  const tabs: { key: Tab; label: string; testID: string }[] = [
    ...(member
      ? ([
          { key: 'kanal', label: cap(terms.channel.one), testID: 'tab-kanal' },
          { key: 'themen', label: cap(terms.topic.other), testID: 'tab-themen' },
        ] as const)
      : []),
    { key: 'mitglieder', label: cap(M.other), testID: 'tab-mitglieder' },
    { key: 'info', label: tr('rudel.infos'), testID: 'tab-info' },
  ];

  return (
    <View testID="rudel-page" style={{ flex: 1, backgroundColor: t.bg }}>
      <GroupHead rudel={{ ...rudel, color: tone(rudel.id, rudel.color) }} archived={archived} member={member} home={home} back={back} />
      <Tabs
        value={active}
        onChange={(k) =>
          // „Gruppe bearbeiten“ steht im Reiter „Infos“ und verschwindet mit ihm
          leave(() => {
            setTab(k);
            if (k !== 'kanal') setFocus(undefined);
          })
        }
        options={tabs}
      />

      {active === 'kanal' && member && !tight ? <ChannelNews rudelId={rudel.id} /> : null}
      {active === 'kanal' && member && !tight ? <NextEventBar rudelId={rudel.id} /> : null}
      {active === 'kanal' && member ? <Chat conversationId={rudel.conversation_id} focusId={focus} resting={resting} /> : null}
      {active === 'themen' && member ? <TopicsTab rudel={rudel} archived={archived} /> : null}
      {active === 'mitglieder' ? <MembersTab rudel={rudel} member={member} canManage={canManage && !archived} /> : null}
      {active === 'info' ? <InfoTab rudel={rudel} member={member} canManage={canManage && !archived} isClubAdmin={isClubAdmin} /> : null}
    </View>
  );
}

/** Kopf der Gruppe: ihre Farbe nur als Streifen und im Bild, sonst wie jede Seite. „…“ sammelt Kanal und Mitgliedschaft. */
function GroupHead({ rudel, archived, member, home, back }: { rudel: RudelRow; archived: boolean; member: boolean; home: '/groups' | '/chats'; back?: () => void }) {
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const M = useAllTerms().member;
  const db = usePowerSync();
  const me = useMe();
  const { conversation: c } = useConversation(rudel.conversation_id ?? '');
  const joinLabel = rudel.visibility === 'open' ? tr('rudel.join') : tr('rudel.requestJoin');
  const members = `${rudel.member_count} ${rudel.member_count === 1 ? M.one : M.other}`;
  // Offene Ansicht des Menüs im Elternteil, wie in der Unterhaltung (chats/[id].tsx)
  const [menu, setMenu] = useState<DetailsView | null>(null);
  const openMenu = () => {
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setMenu('main');
  };
  const close = () => setMenu(null);
  const ttl = member ? ttlDays(c?.message_ttl) : null;
  const [joined, setJoined] = useState(false);
  const membership = <Membership rudel={rudel} home={home} onClose={close} />;
  return (
    <>
      <NavyHeader
        actions={member ? <IconButton testID="rudel-menu" icon={MoreHorizontal} label={tr('chat.menu.more')} onNavy onPress={openMenu} /> : undefined}
        onBack={back}
        stripe={isHex(rudel.color) ? rudel.color : null}
        leading={<GroupAvatar id={rudel.id} name={rudel.name} color={rudel.color} size={44} />}
        title={rudel.name}
        subtitle={
          <>
            <HeadNote testID="rudel-meta">{[rudel.department_name, members, VISIBILITY[rudel.visibility].label].filter(Boolean).join(', ')}</HeadNote>
            {ttl ? <HeadNote testID="ttl-badge" icon={Timer}>{ttlLabel(ttl, locale)}</HeadNote> : null}
          </>
        }
      >
        {archived ? <Tag testID="rudel-archived-pill" label={tr('rudel.archived')} /> : null}
        {member && joined ? (
          <View accessibilityLiveRegion="polite" style={{ alignSelf: 'flex-start' }}>
            <Tag testID="rudel-joined" label={tr('rudel.joinedNow')} />
          </View>
        ) : null}
        {member || archived ? null : (
          <View style={{ alignSelf: 'flex-start' }}>
            {rudel.request_status === 'pending' ? (
              <Tag testID="rudel-requested" label={tr('rudel.requestedAdmin', { compound: g.compound })} />
            ) : (
              <Button testID="rudel-join" label={joinLabel} onPress={() => void joinRudel(db, me, rudel.id, rudel.visibility).then(() => setJoined(true))} />
            )}
          </View>
        )}
      </NavyHeader>
      {menu === null ? null : c ? (
        <ChatDetails c={c} title={rudel.name} people={[]} group={false} view={menu} setView={setMenu} onClose={close} onLeave={back ?? (() => router.replace(home))}>
          {membership}
        </ChatDetails>
      ) : (
        // Gerade beigetreten: Der Kanal kommt erst mit dem Sync, verlassen geht schon
        <Sheet testID="rudel-menu-sheet" title={rudel.name} onClose={close}>
          {membership}
        </Sheet>
      )}
    </>
  );
}

/** Eigene Mitgliedschaft im Menü: ausblenden und verlassen. */
function Membership({ rudel, home, onClose }: { rudel: RudelRow; home: '/groups' | '/chats'; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const db = usePowerSync();
  const me = useMe();
  const [armed, setArmed] = useState(false);
  const canLeave = rudel.kind === 'normal' && rudel.my_source !== 'auto' && rudel.my_source !== 'google' && rudel.archived_at === null;
  return (
    <>
      <Group>
        <ListRow
          testID="rudel-hide"
          icon={rudel.hidden ? Eye : EyeOff}
          title={rudel.hidden ? tr('rudel.showInMine', { other: g.other }) : tr('rudel.hideFromMine', { other: g.other })}
          chevron={false}
          onPress={() => void hideRudel(db, me, rudel.id, !rudel.hidden)}
        />
      </Group>
      {canLeave ? (
        <Group>
          <ListRow
            testID={armed ? 'rudel-leave-confirm' : 'rudel-leave'}
            leading={<LogOut size={20} color={t.danger} strokeWidth={2} />}
            title={armed ? tr('rudel.leaveConfirm') : tr('rudel.leave', { one: g.one })}
            titleStyle={{ color: t.danger }}
            chevron={false}
            selected={armed}
            onPress={() => {
              if (!armed) return setArmed(true);
              void leaveRudel(db, me, rudel.id);
              onClose();
              leaveFromSheet(() => router.replace(home));
            }}
          />
          {armed ? <ListRow testID="rudel-leave-keep" title={tr('common.cancel')} chevron={false} onPress={() => setArmed(false)} /> : null}
        </Group>
      ) : rudel.archived_at === null ? (
        <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{rudel.my_source === 'google' ? tr('rudel.leaveGoogle') : tr('errors.cannot_leave', { thisGroup: g.this.dat })}</Text>
      ) : null}
    </>
  );
}

function HeadNote({ children, testID, icon: Icon }: { children: string; testID: string; icon?: IconType }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      {Icon ? <Icon size={14} color={t.mutedOnNavy} strokeWidth={2} /> : null}
      <Text testID={testID} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.sm, color: t.mutedOnNavy, flexShrink: 1 }}>{children}</Text>
    </View>
  );
}

/** `FormScroll` statt Screen: Die Seite hat bereits einen festen Kopf. */
function Scroll({ children, testID }: { children: ReactNode; testID: string }) {
  return (
    <FormScroll testID={testID} contentContainerStyle={{ padding: 16, paddingTop: 14, gap: 20, maxWidth: 960, width: '100%', alignSelf: 'center' }}>
      {children}
    </FormScroll>
  );
}

/** Überschrift eines Bereichs in der Titel-Schrift (Entwurf: „Themen“). */
function Heading({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontFamily: FAMILY.display, fontSize: 24, lineHeight: 28, color: t.text, flexShrink: 1 }}>
      {children}
    </Text>
  );
}

/** Leise Überschrift über Angaben (Entwurf: „Admins“, „Wer darf was?“). */
function Label({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: '500', color: t.muted }}>
      {children}
    </Text>
  );
}

/** Schalter in einer Fläche, die als Ganzes antippbar ist; der Zustand steht auch im Text („…: an“). */
function SwitchCard({ title, help, value, onPress, testID }: { title: string; help: string; value: boolean; onPress: () => void; testID: string }) {
  const t = useTheme();
  return (
    <Pressable
      testID={testID}
      onPress={onPress}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      style={(s) => [
        { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider },
        (s as { focused?: boolean }).focused && focusRing(t),
        s.pressed && { opacity: 0.8 },
      ]}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{title}</Text>
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{help}</Text>
      </View>
      <SwitchFace value={value} />
    </Pressable>
  );
}

// ---------------------------------------------------------------- Themen

/** Themen der Gruppe (F-CHAT-01): Liste mit Ungelesen-Zähler, Anlegen mit Betreff und „nur Admins schreiben“. */
function TopicsTab({ rudel, archived }: { rudel: RudelRow; archived: boolean }) {
  const db = usePowerSync();
  const me = useMe();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const T = useAllTerms().topic;
  const topics = useTopics(rudel.id);
  const subscribeNew = useRudelSubscribeNewTopics(rudel.id);
  const [open, setOpen] = useState(false);
  const [subject, setSubject] = useState('');
  const [adminsOnly, setAdminsOnly] = useState(false);
  const loc = dateLocale(locale);
  const create = async () => {
    const id = await createTopic(db, me, rudel.id, subject.trim(), adminsOnly);
    setSubject('');
    setOpen(false);
    router.push(`/chats/${id}`);
  };
  const subscribeState = subscribeNew ? tr('rudel.topics.on') : tr('rudel.topics.off');
  return (
    <Scroll testID="topics-tab">
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <Heading>{cap(T.other)}</Heading>
        {!archived ? <Button testID="topic-new" kind="secondary" label={T.new} active={open} onPress={() => setOpen(!open)} /> : null}
      </View>
      {open ? (
        <View testID="topic-form" style={{ gap: 10, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.text }}>
          <TextField testID="topic-subject" label={tr('rudel.topics.subject')} value={subject} onChangeText={setSubject} maxLength={120} />
          <SwitchRow testID="topic-admins-only" label={tr('rudel.topics.adminsOnly')} value={adminsOnly} onChange={setAdminsOnly} />
          <Button testID="topic-create" label={tr('rudel.create', { one: T.one })} disabled={!subject.trim()} onPress={() => void create()} />
        </View>
      ) : null}
      {!topics.isLoading && topics.data.length === 0 ? (
        <EmptyState icon={Hash} title={fmtTerms(tr('rudel.topics.emptyTitle'), T)}>{archived ? undefined : fmtTerms(tr('rudel.topics.empty'), T)}</EmptyState>
      ) : null}
      {topics.data.length ? (
        <Group>
          {topics.data.map((c) => (
            <ListRow
              key={c.id}
              testID={`topic-${c.id}`}
              onPress={() => router.push(`/chats/${c.id}`)}
              chevron={false}
              title={c.subject ?? ''}
              titleStyle={{ fontWeight: c.unread > 0 ? '900' : '700' }}
              subtitle={c.last_message_at ? tr('rudel.topics.lastAt', { day: fmtDay(c.last_message_at, loc), time: fmtTime(c.last_message_at, loc) }) : undefined}
              trailing={
                <View style={wrap}>
                  {c.locked ? <Tag tone="signal" label={tr('rudel.topics.locked')} /> : null}
                  {c.admins_only_post ? <Tag tone="outline" label={tr('rudel.topics.adminsOnlyPill')} /> : null}
                  {c.unread > 0 ? <Badge testID="topic-unread" count={c.unread} /> : null}
                </View>
              }
            />
          ))}
        </Group>
      ) : null}
      <SwitchCard
        testID="topics-subscribe-new"
        title={tr('rudel.topics.subscribe', { topics: T.other, state: subscribeState })}
        help={fmtTerms(tr('rudel.topics.subscribeHelp'), T)}
        value={subscribeNew}
        onPress={() => void setRudelNotificationPref(db, me, rudel.id, !subscribeNew)}
      />
    </Scroll>
  );
}

// ---------------------------------------------------------------- Mitglieder

function MembersTab({ rudel, member, canManage }: { rudel: RudelRow; member: boolean; canManage: boolean }) {
  const db = usePowerSync();
  const me = useMe();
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
      {!member ? <Text style={{ fontSize: 15, lineHeight: 21, color: t.muted }}>{fmtTerms(tr('rudel.members.listHint'), g, { member: M })}</Text> : null}

      {canManage && requests.data.length > 0 ? (
        <View testID="join-requests" style={{ gap: 8 }}>
          <Heading>{tr('rudel.members.requests')}</Heading>
          <Group>
            {requests.data.map((q) => (
              <ListRow
                key={q.id}
                testID={`request-${q.id}`}
                leading={<Avatar id={q.member_id} name={q.display_name} color={q.avatar_color} size={36} />}
                title={q.display_name ?? unknown}
                subtitle={
                  <View style={[wrap, { marginTop: 6 }]}>
                    <Button testID={`request-accept-${q.id}`} kind="secondary" label={tr('rudel.members.accept')} disabled={q.pending > 0} onPress={() => void decideJoinRequest(db, q.id, true)} />
                    <Button testID={`request-reject-${q.id}`} kind="ghost" label={tr('rudel.members.reject')} disabled={q.pending > 0} onPress={() => void decideJoinRequest(db, q.id, false)} />
                  </View>
                }
              />
            ))}
          </Group>
        </View>
      ) : null}

      {canManage ? (
        <View testID="rudel-reports" style={{ gap: 8 }}>
          <Heading>{tr('rudel.members.reports')}</Heading>
          <ImageApprovals rudelId={rudel.id} />
          <ReportQueue rudelId={rudel.id} />
        </View>
      ) : null}

      <View style={{ gap: 8 }}>
        {canManage || requests.data.length > 0 ? <Heading>{cap(M.other)}</Heading> : null}
        <Group>
          {members.data.map((m) => (
            <View key={m.id} testID={`member-${m.member_id}`}>
              <ListRow
                testID={`profile-link-${m.member_id}`}
                onPress={() => router.push(`/members/${m.member_id}`)}
                chevron={false}
                leading={<Avatar id={m.member_id} name={m.display_name} color={m.avatar_color} size={36} />}
                title={m.display_name ?? unknown}
                trailing={m.role === 'admin' ? <Tag testID={`admin-pill-${m.member_id}`} label={tr('rudel.admin')} /> : undefined}
              />
              {canManage && m.member_id !== me ? (
                <View style={[wrap, { paddingHorizontal: 14, paddingBottom: 10, paddingLeft: 62 }]}>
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
      </View>

      {canManage ? (
        <View style={{ gap: 8 }}>
          <Heading>{tr('rudel.members.add', { one: M.one })}</Heading>
          <SearchToTop hits={search.trim().length >= 2 ? addable.data.map((a) => a.id).join() : ''}>
            {(field) => <TextField testID="add-member-search" label={tr('rudel.members.searchName')} value={search} onChangeText={setSearch} {...field} />}
          </SearchToTop>
          {search.trim().length >= 2 && addable.data.length ? (
            <Group>
              {addable.data.map((a) => (
                <ListRow
                  key={a.id}
                  leading={<Avatar id={a.id} name={a.display_name} color={a.avatar_color} size={36} />}
                  title={a.display_name}
                  trailing={<Button testID={`add-${a.id}`} kind="secondary" label={tr('rudel.members.addButton')} onPress={() => void addRudelMember(db, rudel.id, a.id).then(() => setSearch(''))} />}
                />
              ))}
            </Group>
          ) : null}
        </View>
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

/** „Termine anlegen dürfen: Gruppen-Admins und Trainer:innen“ (F-RUD-06 AK3). */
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
    <View testID="preview-setting" style={{ gap: 8 }}>
      <Label>{fmtTerms(tr('rudel.preview.title'), E)}</Label>
      {rudel.visibility === 'private' ? (
        <Text testID="preview-setting-private" style={{ fontSize: FS.sm, lineHeight: 20, color: t.muted }}>
          {fmtTerms(tr('rudel.preview.private'), g)}
        </Text>
      ) : (
        <View style={{ borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.border }}>
          <SwitchRow
            testID="preview-setting-toggle"
            label={tr('rudel.preview.toggle', { events: E.other, members: M.other })}
            help={tr('rudel.preview.help', { events: E.other, members: M.other })}
            value={on}
            onChange={(v) => void setRudelPreview(db, rudel.id, v)}
          />
        </View>
      )}
    </View>
  );
}

function InfoTab({ rudel, member, canManage, isClubAdmin }: { rudel: RudelRow; member: boolean; canManage: boolean; isClubAdmin: boolean }) {
  const integrations = useModule('integrations');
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
  const image = useGroupImage(rudel.id);
  const saveImage = useSaveGroupImage();
  const admins = members.data.filter((m) => m.role === 'admin');
  const canArchive = isClubAdmin && member && rudel.kind !== 'all_members' && rudel.archived_at === null;
  const canPreview = canManage && rudel.kind !== 'all_members' && rudel.archived_at === null;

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
        <Text testID="rudel-description" style={{ fontSize: 17, lineHeight: 25, color: t.text }}>
          {rudel.description || tr('rudel.noDescription')}
        </Text>
        <Text style={{ fontSize: FS.sm, lineHeight: 20, color: t.muted }}>
          {rudel.department_name ?? forAll(terms.department)}, {VISIBILITY[rudel.visibility].label}: {VISIBILITY[rudel.visibility].hint(g)}
        </Text>
        <ReportGroupImage rudelId={rudel.id} name={rudel.name} />
      </View>

      <View style={{ gap: 6 }}>
        <Label>{tr('rudel.admins')}</Label>
        {admins.length ? (
          <Text testID="rudel-admins" style={{ fontSize: 17, lineHeight: 24, color: t.text }}>
            {admins.map((a) => a.display_name ?? tr('rudel.members.unknown')).join(', ')}
          </Text>
        ) : (
          <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('rudel.unavailable')}</Text>
        )}
      </View>

      {member ? (
        <View testID="capabilities" style={{ gap: 8 }}>
          <Label>{tr('rudel.whoCan')}</Label>
          <Group>
            {CAPABILITIES.map((cap) => (
              <ListRow
                key={cap}
                title={
                  <Text testID={`cap-${cap}`} style={{ fontSize: FS.md, color: t.text }}>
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
          <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{tr('rudel.alwaysAll', { compound: g.compound })}</Text>
        </View>
      ) : null}

      {integrations ? <GroupPlugins rudelId={rudel.id} /> : null}

      {canManage || canArchive ? (
        <View testID="rudel-manage" style={{ gap: 16 }}>
          <Heading>{tr('rudel.manage')}</Heading>
          {canPreview ? <PreviewSetting rudel={rudel} /> : null}
          {canManage ? (
            editing ? (
              <RudelForm
                rudelId={rudel.id}
                full={isClubAdmin}
                submitLabel={tr('common.save')}
                initial={{
                  name: rudel.name,
                  description: rudel.description ?? '',
                  department_id: rudel.department_id,
                  icon: rudel.icon ?? NO_GROUP_ICON,
                  color: rudel.color ?? PALETTE[0],
                  visibility: rudel.visibility,
                }}
                memberCount={rudel.member_count}
                onCancel={() => setEditing(false)}
                onSubmit={(v, change) => {
                  void updateRudel(db, {
                    rudel_id: rudel.id,
                    description: v.description || null,
                    icon: v.icon,
                    color: v.color,
                    ...(isClubAdmin ? { name: v.name, visibility: v.visibility, department_id: v.department_id } : {}),
                  }).then(() => saveImage(rudel.id, change, image));
                  setEditing(false);
                }}
              />
            ) : (
              <Button testID="rudel-edit" kind="secondary" label={tr('rudel.edit', { one: g.one })} onPress={() => setEditing(true)} />
            )
          ) : null}
          {canArchive ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <ConfirmButton testID="rudel-archive" label={tr('rudel.archive', { one: g.one })} confirm={tr('rudel.archiveConfirm')} onPress={() => void archiveRudel(db, rudel.id)} />
            </View>
          ) : null}
        </View>
      ) : null}
    </Scroll>
  );
}
