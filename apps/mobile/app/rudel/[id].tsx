/**
 * Gruppen-Seite (F-RUD-02): Kopf in der Farbe der Gruppe mit Beitreten, Reiter Kanal, Themen, Mitglieder und Infos.
 * Aufbau nach dem Entwurf „Startblock“ (A-Rudel-Seite); der Kanal bleibt als Chat im Reiter statt als Verweis.
 */
import {
  addRudelMember,
  archiveRudel,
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
  ON_STRONG,
  strongFill,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useEffect, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { useGroupTone } from '../../src/group-tones';
import { useAllTerms, useModule } from '../../src/club-config';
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
import { useCalm, useDisplay } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { Chat } from '../../src/ui/chat';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Avatar, Badge, Button, Chip, ConfirmButton, EmptyState, Group, KEYBOARD_SCROLL, ListRow, Loading, NavyHeader, readableOn, SwitchFace, SwitchRow, Tag, Text, TextField } from '../../src/ui/kit';
import { ChannelNews, RudelNews } from '../../src/ui/news';
import { GroupPlugins } from '../../src/ui/extensions';
import { ImageApprovals } from '../../src/ui/image-approvals';
import { LAST_OPENED, useStored } from '../../src/ui/remember';
import { ReportQueue } from '../../src/ui/report-queue';
import { RudelForm } from '../../src/ui/rudel-form';
import { CAPABILITY_LABEL, iconEmoji, PALETTE, VISIBILITY } from '../../src/ui/rudel-meta';
import { accentText, CARD_RADIUS, focusRing, FONT, RADIUS, useTheme } from '../../src/ui/theme';

type Tab = 'kanal' | 'themen' | 'mitglieder' | 'info';
type Tr = ReturnType<typeof useI18n>['t'];

const wrap = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, alignItems: 'center' as const };
const isHex = (c: string | null | undefined): c is string => /^#[0-9a-f]{6}$/i.test(c ?? '');

export default function RudelPage() {
  const { id } = useLocalSearchParams<{ id: string }>();
  // Beim nächsten Öffnen der Übersicht steht sie am Rechner wieder rechts
  const [, setOpened] = useStored<string>(LAST_OPENED['/rudel']);
  useEffect(() => setOpened(id), [id, setOpened]);
  return <RudelView id={id} />;
}

/** Die Seite einer Gruppe. `resting`: steht nur neben der Liste, weil nichts gewählt ist (ohne Zurück; true: nichts gilt als gelesen). */
export function RudelView({ id, resting }: { id: string; resting?: boolean }) {
  const tone = useGroupTone();
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const M = terms.member;
  const { rudel, isLoading } = useRudel(id);
  const isClubAdmin = useIsClubAdmin();
  const [tab, setTab] = useState<Tab | null>(null);
  const back = resting !== undefined ? undefined : () => (router.canGoBack() ? router.back() : router.replace('/rudel'));
  const calm = useCalm();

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

  return (
    <View testID="rudel-page" style={{ flex: 1, backgroundColor: t.bg }}>
      {/* Leiste mit Zurück sowie (Handy) Sync, Suche und Glocke vom Rahmen; darunter der Kopf in der Gruppenfarbe
          („Minimalistisch“: beides eine Fläche in der kräftigen Gruppenfarbe) */}
      <NavyHeader onBack={back} tint={calm ? (isHex(rudel.color) ? tone(rudel.id, rudel.color) : null) : undefined} />
      <GroupBand rudel={{ ...rudel, color: tone(rudel.id, rudel.color) }} archived={archived} member={member} />
      <TabBar value={active} onChange={setTab} options={tabs} />

      {active === 'kanal' && member ? <ChannelNews rudelId={rudel.id} /> : null}
      {active === 'kanal' && member ? <Chat conversationId={rudel.conversation_id} resting={resting} /> : null}
      {active === 'themen' && member ? <TopicsTab rudel={rudel} archived={archived} /> : null}
      {active === 'mitglieder' ? <MembersTab rudel={rudel} member={member} canManage={canManage && !archived} /> : null}
      {active === 'info' ? <InfoTab rudel={rudel} member={member} canManage={canManage && !archived} isClubAdmin={isClubAdmin} /> : null}
    </View>
  );
}

/**
 * Kopf der Gruppe (Entwurf: Fläche in der Gruppenfarbe, Symbol, Name in Großbuchstaben, „Abteilung, Art, Mitglieder“).
 * Schrift je nach Farbe hell oder dunkel; ohne gültige Farbe die gewählte Fläche des Vereins.
 */
function GroupBand({ rudel, archived, member }: { rudel: RudelRow; archived: boolean; member: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const M = useAllTerms().member;
  const db = usePowerSync();
  const me = useMe();
  // Ansicht „Minimalistisch“: kräftige Gruppenfarbe mit weißer Schrift wie der Kopf darüber
  const calm = useCalm();
  const readable = useDisplay().prefs.readable;
  const bg = calm ? strongFill(isHex(rudel.color) ? rudel.color : null, t.primary, readable ? 7 : 4.5) : isHex(rudel.color) ? rudel.color : t.surface2;
  const fg = calm ? ON_STRONG : isHex(rudel.color) ? readableOn(rudel.color, t) : t.text;
  const joinLabel = rudel.visibility === 'open' ? tr('rudel.join') : tr('rudel.requestJoin');
  return (
    <View style={{ backgroundColor: bg }}>
      <View style={{ width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 16, paddingTop: 14, paddingBottom: 16, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 12 }}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ width: 56, height: 56, borderRadius: RADIUS, backgroundColor: t.bg, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ fontSize: 30, lineHeight: 36 }}>{iconEmoji(rudel.icon)}</Text>
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
            <Text accessibilityRole="header" style={[FONT.title, { fontSize: 32, lineHeight: 34, color: fg }]}>
              {rudel.name}
            </Text>
            <Text testID="rudel-meta" style={{ fontSize: 15, color: fg }}>
              {[rudel.department_name, VISIBILITY[rudel.visibility].label, `${rudel.member_count} ${rudel.member_count === 1 ? M.one : M.other}`].filter(Boolean).join(', ')}
            </Text>
          </View>
          {archived ? <Tag testID="rudel-archived-pill" label={tr('rudel.archived')} /> : null}
        </View>
        {!member && !archived ? (
          <View style={{ alignSelf: 'flex-start' }}>
            {rudel.request_status === 'pending' ? (
              <Tag testID="rudel-requested" label={tr('rudel.requestedAdmin', { compound: g.compound })} />
            ) : (
              <Button testID="rudel-join" kind="secondary" color={fg} label={joinLabel} onPress={() => void joinRudel(db, me, rudel.id, rudel.visibility)} />
            )}
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** Reiter mit Unterstrich in der Akzentfarbe (Entwurf: „Kanal · Termine · Mitglieder · Infos“). */
function TabBar({ value, onChange, options }: { value: Tab; onChange: (k: Tab) => void; options: { key: Tab; label: string; testID: string }[] }) {
  const t = useTheme();
  // „Minimalistisch“: gewählter Reiter dunkel mit Unterstrich in Textfarbe wie die übrigen Reiter
  const calm = useCalm();
  const accent = calm ? t.text : accentText(t);
  return (
    <View style={{ borderBottomWidth: 1, borderBottomColor: t.divider, backgroundColor: t.bg }}>
      <View accessibilityRole="tablist" style={{ width: '100%', maxWidth: 960, alignSelf: 'center', flexDirection: 'row', paddingHorizontal: 8 }}>
        {options.map((o) => {
          const on = o.key === value;
          return (
            <Pressable
              key={o.key}
              testID={o.testID}
              onPress={() => onChange(o.key)}
              accessibilityRole="tab"
              accessibilityState={{ selected: on }}
              style={(s) => [
                { flex: 1, minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, borderBottomWidth: 3, borderBottomColor: on ? accent : 'transparent' },
                (s as { focused?: boolean }).focused && focusRing(t),
                s.pressed && { opacity: 0.8 },
              ]}
            >
              <Text numberOfLines={1} style={{ fontSize: FS.md, fontWeight: on && calm ? '900' : '700', color: on ? accent : t.muted }}>
                {o.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Eigene ScrollView statt Screen: Die Seite hat bereits einen festen Kopf. */
function Scroll({ children, testID }: { children: ReactNode; testID: string }) {
  return (
    <ScrollView testID={testID} {...KEYBOARD_SCROLL} contentContainerStyle={{ padding: 16, paddingTop: 14, gap: 20, maxWidth: 960, width: '100%', alignSelf: 'center' }}>
      {children}
    </ScrollView>
  );
}

/** Überschrift eines Bereichs in der Titel-Schrift (Entwurf: „Themen“). */
function Heading({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: 24, lineHeight: 28, color: t.text, flexShrink: 1 }}>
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
        <Heading>{T.other}</Heading>
        {!archived ? <Button testID="topic-new" kind="secondary" label={T.new} active={open} onPress={() => setOpen(!open)} /> : null}
      </View>
      {open ? (
        <View testID="topic-form" style={{ gap: 10, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.text }}>
          <TextField testID="topic-subject" label={tr('rudel.topics.subject')} value={subject} onChangeText={setSubject} maxLength={120} />
          <SwitchRow testID="topic-admins-only" label={tr('rudel.topics.adminsOnly')} value={adminsOnly} onChange={setAdminsOnly} />
          <Button testID="topic-create" label={tr('rudel.create', { one: T.one })} disabled={!subject.trim()} onPress={() => void create()} />
        </View>
      ) : null}
      {topics.data.length === 0 ? <EmptyState>{fmtTerms(tr('rudel.topics.empty'), T)}</EmptyState> : null}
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
                    <Button testID={`request-accept-${q.id}`} label={tr('rudel.members.accept')} disabled={q.pending > 0} onPress={() => void decideJoinRequest(db, q.id, true)} />
                    <Button testID={`request-reject-${q.id}`} kind="secondary" label={tr('rudel.members.reject')} disabled={q.pending > 0} onPress={() => void decideJoinRequest(db, q.id, false)} />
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
        {canManage || requests.data.length > 0 ? <Heading>{M.other}</Heading> : null}
        <Group>
          {members.data.map((m) => (
            <View key={m.id} testID={`member-${m.member_id}`}>
              <ListRow
                testID={`profile-link-${m.member_id}`}
                onPress={() => router.push(`/verzeichnis/${m.member_id}`)}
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
          <TextField testID="add-member-search" label={tr('rudel.members.searchName')} value={search} onChangeText={setSearch} />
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
  const me = useMe();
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
          {iconEmoji(rudel.icon)} {rudel.department_name ?? forAll(terms.department)}, {VISIBILITY[rudel.visibility].label}: {VISIBILITY[rudel.visibility].hint(g)}
        </Text>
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
                full={isClubAdmin}
                submitLabel={tr('common.save')}
                initial={{
                  name: rudel.name,
                  description: rudel.description ?? '',
                  department_id: rudel.department_id,
                  icon: rudel.icon ?? 'allgemein',
                  color: rudel.color ?? PALETTE[0],
                  visibility: rudel.visibility,
                }}
                memberCount={rudel.member_count}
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

      {member ? (
        <View style={{ gap: 8 }}>
          <Button
            testID="rudel-hide"
            kind="secondary"
            label={rudel.hidden ? tr('rudel.showInMine', { other: g.other }) : tr('rudel.hideFromMine', { other: g.other })}
            onPress={() => void hideRudel(db, me, rudel.id, !rudel.hidden)}
          />
          {canLeave ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <ConfirmButton
                testID="rudel-leave"
                label={tr('rudel.leave', { one: g.one })}
                confirm={tr('rudel.leaveConfirm')}
                onPress={() => {
                  void leaveRudel(db, me, rudel.id);
                  router.replace('/rudel');
                }}
              />
            </View>
          ) : null}
          {!canLeave && rudel.archived_at === null ? (
            <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{tr('errors.cannot_leave', { thisGroup: g.this.dat })}</Text>
          ) : null}
        </View>
      ) : null}
    </Scroll>
  );
}
