/**
 * Gruppen-Übersicht (F-RUD-01): eigene Gruppen in gewählter Reihenfolge, ausgeblendete, „Entdecken“ mit Beitreten/Anfragen und
 * archivierte. „Meine“ und „Entdecken“ sind zwei Reiter mit Anzahl; wer noch in keiner Gruppe ist, beginnt bei „Entdecken“.
 */
import { cap, dateLocale, fmtStart, fmtTerms, forAll, type GroupSort, groupSortFor, groupSorts, joinRudel, sortGroups } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';

import { RudelView } from './[id]';
import { useGroupTone } from '../../src/group-tones';
import { useAllTerms } from '../../src/club-config';
import { useGroupImage } from '../../src/attachment-context';
import { useTerms } from '../../src/clubs/branding';
import { type NextStart, type RudelRow, useDiscoverRudel, useIsClubAdmin, useMyRudel, useRudelNext } from '../../src/data';
import { useDisplay } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { FAMILY, FS } from '../../src/ui/fonts';
import { ArrowUpDown, Lock, Users } from '../../src/ui/icons';
import { Marked, StateMarks } from '../../src/ui/list-marks';
import { GroupAvatar } from '../../src/ui/group-icon';
import { Button, CONTROL_TEXT_MAX, EmptyState, Group, ListRow, PrimaryAction, Screen, ScreenHeader, Segmented, Tag, Text, useTextScale } from '../../src/ui/kit';
import { groupsTab, type GroupsTab, useStored } from '../../src/ui/remember';
import { VISIBILITY } from '../../src/ui/rudel-meta';
import { SortSheet } from '../../src/ui/sort-sheet';
import { RestingPane, useInSplit, useSelectedId } from '../../src/ui/split';
import { focusRing, RADIUS, useTheme } from '../../src/ui/theme';

/** Gruppe mit ihrem nächsten Termin, soweit bekannt; `next_at` für die Reihenfolge */
type ListedGroup = RudelRow & { next?: NextStart; next_at?: string };

/** Schlüssel für Gruppen ohne Abteilung; angezeigt als „Für alle Abteilungen“ */
const NONE = '';

function group(rows: ListedGroup[]): [string, ListedGroup[]][] {
  const map = new Map<string, ListedGroup[]>();
  for (const r of rows) map.set(r.department_name ?? NONE, [...(map.get(r.department_name ?? NONE) ?? []), r]);
  // Abteilungen in Reihenfolge ihrer Sortierung, die ohne Abteilung zuletzt
  return [...map.entries()].sort(([a, x], [b, y]) =>
    a === NONE ? 1 : b === NONE ? -1 : (x[0].department_sort ?? 0) - (y[0].department_sort ?? 0),
  );
}

/** Abteilung über ihren Gruppen: leise und halbfett wie im Entwurf. */
function SubHeading({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: '700', color: t.muted, marginTop: 4 }}>
      {children}
    </Text>
  );
}

/** Ausgeblendete und archivierte Gruppen: Kürzel im Rahmen statt Farbfläche (archiviert gestrichelt). */
function GhostAvatar({ id, name, dashed }: { id: string; name: string; dashed?: boolean }) {
  const t = useTheme();
  const image = useGroupImage(id);
  const initials = name
    .split(/\s+/)
    .map((p) => /[\p{L}\p{N}]/u.exec(p)?.[0] ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  if (image) return <GroupAvatar id={id} name={name} color={null} size={44} />;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: 44, height: 44, borderRadius: RADIUS, borderWidth: 1, borderColor: t.border, borderStyle: dashed ? 'dashed' : 'solid', alignItems: 'center', justifyContent: 'center' }}
    >
      <Text style={{ fontFamily: FAMILY.display, fontSize: 18, color: t.muted }}>{initials || '?'}</Text>
    </View>
  );
}

/** Worum es geht (fehlt ohne Beschreibung), darunter Größe und nächster Termin. Was es Neues gibt, steht in den Chats. */
function About({ r }: { r: ListedGroup }) {
  const { t: tr, locale } = useI18n();
  const { member: M, event: E } = useAllTerms();
  const about = r.description?.trim().replace(/\s+/g, ' ');
  // Von fremden Gruppen kennt das Gerät Termine nur aus der Vorschau: ohne sie nichts behaupten
  const size = `${r.member_count} ${r.member_count === 1 ? M.one : M.other}`;
  const facts = r.next ? `${size}, ${fmtStart(r.next, dateLocale(locale))}` : r.my_role ? fmtTerms(tr('rudel.noNext', { count: size }), E) : size;
  return (
    <>
      {about ? <SubLine testID={`rudel-about-${r.id}`}>{about}</SubLine> : null}
      <SubLine testID={`rudel-facts-${r.id}`} wrap>{facts}</SubLine>
    </>
  );
}

function SubLine({ children, testID, wrap }: { children: string; testID?: string; wrap?: boolean }) {
  const t = useTheme();
  return (
    <Text testID={testID} numberOfLines={wrap ? undefined : 1} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md - 1, color: t.muted }}>
      {children}
    </Text>
  );
}

/** Name, daneben, ob der Kanal stumm ist. */
function NameLine({ r }: { r: RudelRow }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} numberOfLines={2} style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text, flexShrink: 1 }}>
        {r.name}
      </Text>
      <StateMarks muted={!!r.muted} />
    </View>
  );
}

/** Bild der Gruppe, an privaten mit Schloss; vorgelesen wird „Privat“. */
function GroupPicture({ r }: { r: RudelRow }) {
  const tone = useGroupTone();
  const secret = r.visibility === 'private';
  return (
    <View {...(secret ? { accessible: true, accessibilityRole: 'image' as const, accessibilityLabel: VISIBILITY.private.label } : null)}>
      <Marked icon={secret ? Lock : null}>
        <GroupAvatar id={r.id} name={r.name} color={tone(r.id, r.color)} size={44} />
      </Marked>
    </View>
  );
}

/** Reihenfolge wählen (gilt für dieses Gerät); bei wenigen Gruppen lohnt sich der Knopf nicht. */
function SortButton({ rows }: { rows: ListedGroup[] }) {
  const { t: tr } = useI18n();
  const { department: D, event: E } = useAllTerms();
  const { prefs, set } = useDisplay();
  const [open, setOpen] = useState(false);
  if (rows.length < 4) return null;
  const sort = groupSortFor(rows, prefs.groupSort);
  const label = (s: GroupSort) => tr(`rudel.sort.${s}`, { department: D.one, events: E.other });
  return (
    <View style={{ alignSelf: 'flex-start' }}>
      <Button testID="rudel-sort" kind="ghost" icon={ArrowUpDown} label={tr('rudel.sort.by', { sort: label(sort) })} onPress={() => setOpen(true)} />
      {open ? (
        <SortSheet testID="rudel-sort" title={tr('rudel.sort.title')} options={groupSorts(rows)} value={sort} label={label} onPick={(s) => set({ groupSort: s })} onClose={() => setOpen(false)} />
      ) : null}
    </View>
  );
}

/** Gruppen in der gewählten Reihenfolge; nur nach Abteilung stehen Überschriften darüber. */
function Groups({ rows, render }: { rows: ListedGroup[]; render: (r: ListedGroup) => ReactNode }) {
  const { locale } = useI18n();
  const sort = groupSortFor(rows, useDisplay().prefs.groupSort);
  const groups = useMemo(() => group(sort === 'department' ? rows : []), [rows, sort]);
  const none = forAll(useAllTerms().department);
  if (sort !== 'department') return rows.length ? <Group>{sortGroups(rows, sort, dateLocale(locale)).map(render)}</Group> : null;
  return (
    <>
      {groups.map(([name, items]) => (
        <View key={name || 'none'} style={{ gap: 6 }}>
          <SubHeading>{name || none}</SubHeading>
          <Group>{sortGroups(items, 'name', dateLocale(locale)).map(render)}</Group>
        </View>
      ))}
    </>
  );
}

/**
 * Zeile unter „Entdecken“: Name und Angaben öffnen die Gruppe, der Knopf rechts tritt bei. Zwei getrennte Flächen statt
 * eines Knopfs im Knopf (im Web wären das verschachtelte `<button>`). Bei großer Schrift steht der Knopf darunter.
 */
function DiscoverRow({ r, action, selected }: { r: ListedGroup; action: ReactNode; selected?: boolean }) {
  const t = useTheme();
  const stack = useTextScale() >= 1.5;
  return (
    <View testID={`discover-${r.id}`} style={[{ minHeight: 56 }, stack ? { paddingBottom: 12 } : { flexDirection: 'row', alignItems: 'center', gap: 12, paddingRight: 14 }, selected && { backgroundColor: t.surface2 }]}>
      <Pressable
        onPress={() => router.push(`/groups/${r.id}`)}
        accessibilityRole="link"
        accessibilityState={selected ? { selected } : undefined}
        style={(s) => [
          { minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingLeft: 14 },
          stack ? { paddingRight: 14 } : { flex: 1 },
          (s as { focused?: boolean }).focused && focusRing(t),
          s.pressed && { opacity: 0.8 },
        ]}
      >
        <GroupPicture r={r} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <NameLine r={r} />
          <About r={r} />
        </View>
      </Pressable>
      {stack ? <View style={{ alignSelf: 'flex-start', marginLeft: 70 }}>{action}</View> : action}
    </View>
  );
}

/** Übersicht `/groups`: am Handy die Liste; zweispaltig steht sie schon links (Layout), rechts dann die zuletzt geöffnete. */
export default function RudelIndex() {
  const { t: tr } = useI18n();
  const g = useTerms();
  if (useInSplit())
    return (
      <RestingPane section="/groups" empty={fmtTerms(tr('nav.split.rudel'), g)}>
        {(id, resting) => <RudelView key={id} id={id} home="/groups" resting={resting} />}
      </RestingPane>
    );
  return <RudelList />;
}

export function RudelList() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const selected = useSelectedId('/groups', ['new']);
  const M = useAllTerms().member;
  const me = useMe();
  const db = usePowerSync();
  const mine = useMyRudel();
  const discover = useDiscoverRudel();
  const isAdmin = useIsClubAdmin();
  const next = useRudelNext();
  const listed = (rows: RudelRow[]): ListedGroup[] => rows.map((r) => ({ ...r, next: next.get(r.id), next_at: next.get(r.id)?.start_at }));
  const visible = listed(mine.data.filter((r) => !r.hidden && !r.archived_at));
  // Gerade beigetreten: Die Zeile bleibt mit Bestätigung stehen, statt unter dem Finger zu verschwinden
  const [joined, setJoined] = useState<RudelRow[]>([]);
  const others = listed([...discover.data, ...joined.filter((j) => !discover.data.some((r) => r.id === j.id))]);
  const hidden = mine.data.filter((r) => r.hidden && !r.archived_at);
  const archived = mine.data.filter((r) => r.archived_at);
  const [picked, setTab] = useStored<GroupsTab>(groupsTab(me));
  const loading = mine.isLoading || discover.isLoading;
  const tab = picked ?? (!loading && !mine.data.length && discover.data.length ? 'discover' : 'mine');

  const members = (r: RudelRow) => `${r.member_count} ${r.member_count === 1 ? M.one : M.other}`;
  const mineRow = (r: ListedGroup) => (
    <ListRow
      key={r.id}
      testID={`rudel-${r.id}`}
      onPress={() => router.push(`/groups/${r.id}`)}
      selected={selected === r.id}
      leading={<GroupPicture r={r} />}
      title={<NameLine r={r} />}
      subtitle={<About r={r} />}
    />
  );
  const ghostRow = (r: RudelRow, isArchived: boolean) => (
    <ListRow
      key={r.id}
      testID={`rudel-${r.id}`}
      onPress={() => router.push(`/groups/${r.id}`)}
      selected={selected === r.id}
      chevron={false}
      leading={<GhostAvatar id={r.id} name={r.name} dashed={isArchived} />}
      title={r.name}
      titleStyle={{ color: t.muted }}
      subtitle={isArchived ? tr('rudel.readOnly') : `${members(r)}${r.my_role === 'admin' ? `, ${tr('rudel.adminOf')}` : ''}`}
    />
  );

  return (
    <Screen testID="rudel-list" remember={`rudel.${me}`}>
      <ScreenHeader
        title={cap(g.other)}
        actions={isAdmin ? <PrimaryAction compact testID="rudel-create" label={tr('rudel.create', { one: g.one })} onPress={() => router.push('/groups/new')} /> : undefined}
      />

      <View style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
        <Segmented
          label={cap(g.other)}
          value={tab}
          onChange={setTab}
          options={[
            { key: 'mine', label: tr('rudel.tabMine', { count: visible.length }), testID: 'rudel-tab-mine' },
            { key: 'discover', label: tr('rudel.tabDiscover', { count: discover.data.length }), testID: 'rudel-tab-discover' },
          ]}
        />
      </View>

      {tab === 'mine' ? <View style={{ gap: 12 }}>
        {!mine.isLoading && visible.length === 0 ? (
          <EmptyState icon={Users} title={fmtTerms(tr('rudel.emptyMineTitle'), g)} action={discover.data.length ? { label: tr('rudel.toDiscover'), onPress: () => setTab('discover') } : undefined}>
            {fmtTerms(tr('rudel.emptyMine'), g)}
          </EmptyState>
        ) : null}
        <SortButton rows={visible} />
        <Groups rows={visible} render={mineRow} />
        {hidden.length ? (
          <View testID="rudel-hidden" style={{ gap: 6 }}>
            <SubHeading>{tr('rudel.hidden')}</SubHeading>
            <Group>{hidden.map((r) => ghostRow(r, false))}</Group>
          </View>
        ) : null}
        {archived.length ? (
          <View testID="rudel-archived" style={{ gap: 6 }}>
            <SubHeading>{tr('rudel.archived')}</SubHeading>
            <Group>{archived.map((r) => ghostRow(r, true))}</Group>
          </View>
        ) : null}
      </View> : null}

      {tab === 'discover' ? <View testID="discover-list" style={{ gap: 12 }}>
        <DiscoverHint />
        {!discover.isLoading && others.length === 0 ? <EmptyState icon={Users} title={tr('rudel.emptyDiscoverTitle')}>{fmtTerms(tr('rudel.emptyDiscover'), g)}</EmptyState> : null}
        <SortButton rows={others} />
        <Groups
          rows={others}
          render={(r) => (
            <DiscoverRow
              key={r.id}
              r={r}
              selected={selected === r.id}
              action={
                joined.some((j) => j.id === r.id) && !discover.data.some((d) => d.id === r.id) ? (
                  <View accessibilityLiveRegion="polite">
                    <Tag testID={`joined-${r.id}`} tone="chip" label={tr('rudel.joined')} />
                  </View>
                ) : r.request_status === 'pending' ? (
                  <Tag testID={`requested-${r.id}`} tone="dashed" label={tr('rudel.requested')} />
                ) : (
                  <Button
                    testID={`join-${r.id}`}
                    // Wiederholt sich je Zeile, deshalb nie kräftig gefüllt
                    kind="secondary"
                    label={r.visibility === 'open' ? tr('rudel.join') : tr('rudel.request')}
                    onPress={() => void joinRudel(db, me, r.id, r.visibility).then(() => r.visibility === 'open' && setJoined((cur) => [...cur, r]))}
                  />
                )
              }
            />
          )}
        />
      </View> : null}
    </Screen>
  );
}

/** Ein Satz über „Offen“ und „Auf Anfrage“ (Entwurf: Hinweis über den entdeckbaren Gruppen). */
function DiscoverHint() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  return (
    <Text style={{ fontSize: 15, lineHeight: 21, color: t.muted }}>
      {tr('rudel.discoverHint', { open: VISIBILITY.open.label, request: VISIBILITY.request.label, compound: g.compound })}
    </Text>
  );
}
