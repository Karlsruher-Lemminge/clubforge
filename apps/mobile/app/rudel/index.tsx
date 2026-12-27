/**
 * Gruppen-Übersicht (F-RUD-01): eigene Gruppen in gewählter Reihenfolge, ausgeblendete, „Entdecken“ mit Beitreten/Anfragen und
 * archivierte. „Meine“ und „Entdecken“ sind zwei Reiter mit Anzahl; wer noch in keiner Gruppe ist, beginnt bei „Entdecken“.
 */
import { cap, dateLocale, fmtStamp, fmtTerms, forAll, type GroupSort, groupSortFor, groupSorts, joinRudel, sortGroups } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';

import { RudelView } from './[id]';
import { lastMessageLine } from '../../src/chat-preview';
import { useGroupTone } from '../../src/group-tones';
import { useAllTerms } from '../../src/club-config';
import { useGroupImage } from '../../src/attachment-context';
import { useTerms } from '../../src/clubs/branding';
import { type RudelRow, useDiscoverRudel, useIsClubAdmin, useMyRudel, useRudelLast } from '../../src/data';
import { useDisplay } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { FAMILY, FS } from '../../src/ui/fonts';
import { ArrowUpDown, Check, Lock, Users } from '../../src/ui/icons';
import { GroupAvatar } from '../../src/ui/group-icon';
import { Button, CONTROL_TEXT_MAX, EmptyState, Group, ListRow, PrimaryAction, Screen, ScreenHeader, Segmented, Tag, Text, useTextScale } from '../../src/ui/kit';
import { useRemembered } from '../../src/ui/remember';
import { VISIBILITY } from '../../src/ui/rudel-meta';
import { Sheet } from '../../src/ui/sheet';
import { RestingPane, useInSplit, useSelectedId } from '../../src/ui/split';
import { focusRing, RADIUS, useTheme } from '../../src/ui/theme';

/** Schlüssel für Gruppen ohne Abteilung; angezeigt als „Für alle Abteilungen“ */
const NONE = '';

function group(rows: RudelRow[]): [string, RudelRow[]][] {
  const map = new Map<string, RudelRow[]>();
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

/** Zweite Zeile, immer nur eine: letzte Nachricht, Beschreibung oder Mitgliederzahl. */
function SubLine({ children, testID }: { children: string; testID?: string }) {
  const t = useTheme();
  return (
    <Text testID={testID} numberOfLines={1} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md - 1, color: t.muted }}>
      {children}
    </Text>
  );
}

/** Name, daneben das Schloss privater Gruppen, rechts die Zeit der letzten Nachricht; große Schrift stellt sie darunter. */
function NameLine({ r, at }: { r: RudelRow; at?: string | null }) {
  const t = useTheme();
  const { locale } = useI18n();
  const stack = useTextScale() >= 1.5;
  return (
    <View style={stack ? { gap: 2 } : { flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
      <View style={{ flexGrow: 1, flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} numberOfLines={stack ? 2 : 1} style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text, flexShrink: 1 }}>
          {r.name}
        </Text>
        {r.visibility === 'private' ? <PrivateMark /> : null}
      </View>
      {at ? (
        <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ color: t.muted, fontSize: FS.xs + 1, fontVariant: ['tabular-nums'] }}>{fmtStamp(at, dateLocale(locale))}</Text>
      ) : null}
    </View>
  );
}

/** Schloss an privaten Gruppen; vorgelesen wird „Privat“. */
function PrivateMark() {
  const t = useTheme();
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={VISIBILITY.private.label}>
      <Lock size={15} color={t.muted} strokeWidth={2} />
    </View>
  );
}

/** Reihenfolge wählen (gilt für dieses Gerät); bei wenigen Gruppen lohnt sich der Knopf nicht. */
function SortButton({ rows, mine }: { rows: RudelRow[]; mine: boolean }) {
  const { t: tr } = useI18n();
  const D = useAllTerms().department;
  const { prefs, set } = useDisplay();
  const [open, setOpen] = useState(false);
  const t = useTheme();
  if (rows.length < 4) return null;
  const sort = groupSortFor(rows, mine, prefs.groupSort);
  const label = (s: GroupSort) => tr(`rudel.sort.${s}`, { department: D.one });
  return (
    <View style={{ alignSelf: 'flex-start' }}>
      <Button testID="rudel-sort" kind="ghost" icon={ArrowUpDown} label={tr('rudel.sort.by', { sort: label(sort) })} onPress={() => setOpen(true)} />
      {open ? (
        <Sheet testID="rudel-sort-sheet" title={tr('rudel.sort.title')} onClose={() => setOpen(false)}>
          <Group>
            {groupSorts(rows, mine).map((s) => (
              <ListRow
                key={s}
                testID={`rudel-sort-${s}`}
                title={label(s)}
                chevron={false}
                selected={s === sort}
                trailing={s === sort ? <Check size={20} color={t.text} strokeWidth={2.4} /> : undefined}
                onPress={() => {
                  set({ groupSort: s });
                  setOpen(false);
                }}
              />
            ))}
          </Group>
        </Sheet>
      ) : null}
    </View>
  );
}

/** Gruppen in der gewählten Reihenfolge; nur nach Abteilung stehen Überschriften darüber. */
function Groups({ rows, mine, render }: { rows: RudelRow[]; mine: boolean; render: (r: RudelRow) => ReactNode }) {
  const { locale } = useI18n();
  const sort = groupSortFor(rows, mine, useDisplay().prefs.groupSort);
  const groups = useMemo(() => group(sort === 'department' ? rows : []), [rows, sort]);
  const none = forAll(useAllTerms().department);
  if (sort !== 'department') return rows.length ? <Group>{sortGroups(rows, sort, dateLocale(locale)).map(render)}</Group> : null;
  return (
    <>
      {groups.map(([name, items]) => (
        <View key={name || 'none'} style={{ gap: 6 }}>
          <SubHeading>{name || none}</SubHeading>
          <Group>{items.map(render)}</Group>
        </View>
      ))}
    </>
  );
}

/**
 * Zeile unter „Entdecken“: Name und Angaben öffnen die Gruppe, der Knopf rechts tritt bei. Zwei getrennte Flächen statt
 * eines Knopfs im Knopf (im Web wären das verschachtelte `<button>`).
 */
function DiscoverRow({ r, action, selected }: { r: RudelRow; action: ReactNode; selected?: boolean }) {
  const tone = useGroupTone();
  const t = useTheme();
  const M = useAllTerms().member;
  return (
    <View testID={`discover-${r.id}`} style={[{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingRight: 14, minHeight: 56 }, selected && { backgroundColor: t.surface2 }]}>
      <Pressable
        onPress={() => router.push(`/rudel/${r.id}`)}
        accessibilityRole="link"
        accessibilityState={selected ? { selected } : undefined}
        style={(s) => [
          { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingLeft: 14 },
          (s as { focused?: boolean }).focused && focusRing(t),
          s.pressed && { opacity: 0.8 },
        ]}
      >
        <GroupAvatar id={r.id} name={r.name} color={tone(r.id, r.color)} size={44} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <NameLine r={r} />
          <SubLine testID={`rudel-about-${r.id}`}>{r.description?.trim().replace(/\s+/g, ' ') || `${r.member_count} ${r.member_count === 1 ? M.one : M.other}`}</SubLine>
        </View>
      </Pressable>
      {action}
    </View>
  );
}

/** Übersicht `/rudel`: am Handy die Liste; zweispaltig steht sie schon links (Layout), rechts dann die zuletzt geöffnete. */
export default function RudelIndex() {
  const { t: tr } = useI18n();
  const g = useTerms();
  if (useInSplit())
    return (
      <RestingPane section="/rudel" empty={fmtTerms(tr('nav.split.rudel'), g)}>
        {(id, resting) => <RudelView key={id} id={id} resting={resting} />}
      </RestingPane>
    );
  return <RudelList />;
}

export function RudelList() {
  const tone = useGroupTone();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const selected = useSelectedId('/rudel', ['neu']);
  const M = useAllTerms().member;
  const me = useMe();
  const db = usePowerSync();
  const mine = useMyRudel();
  const discover = useDiscoverRudel();
  const isAdmin = useIsClubAdmin();
  const visible = mine.data.filter((r) => !r.hidden && !r.archived_at);
  const hidden = mine.data.filter((r) => r.hidden && !r.archived_at);
  const archived = mine.data.filter((r) => r.archived_at);
  const last = useRudelLast();
  const [picked, setTab] = useRemembered<'mine' | 'discover' | null>(`rudel.tab.${me}`, null);
  const loading = mine.isLoading || discover.isLoading;
  const tab = picked ?? (!loading && !mine.data.length && discover.data.length ? 'discover' : 'mine');

  const members = (r: RudelRow) => `${r.member_count} ${r.member_count === 1 ? M.one : M.other}`;
  const mineRow = (r: RudelRow) => {
    const m = last.get(r.id);
    return (
      <ListRow
        key={r.id}
        testID={`rudel-${r.id}`}
        onPress={() => router.push(`/rudel/${r.id}`)}
        selected={selected === r.id}
        chevron={false}
        leading={<GroupAvatar id={r.id} name={r.name} color={tone(r.id, r.color)} size={44} />}
        title={<NameLine r={r} at={m?.last_at} />}
        subtitle={<SubLine testID={`rudel-last-${r.id}`}>{m ? lastMessageLine(m, me, tr, locale) : tr('chat.preview.none')}</SubLine>}
      />
    );
  };
  const ghostRow = (r: RudelRow, isArchived: boolean) => (
    <ListRow
      key={r.id}
      testID={`rudel-${r.id}`}
      onPress={() => router.push(`/rudel/${r.id}`)}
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
        actions={isAdmin ? <PrimaryAction compact testID="rudel-create" label={tr('rudel.create', { one: g.one })} onPress={() => router.push('/rudel/neu')} /> : undefined}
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
        <SortButton rows={visible} mine />
        <Groups rows={visible} mine render={mineRow} />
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
        {!discover.isLoading && discover.data.length === 0 ? <EmptyState icon={Users} title={tr('rudel.emptyDiscoverTitle')}>{fmtTerms(tr('rudel.emptyDiscover'), g)}</EmptyState> : null}
        <SortButton rows={discover.data} mine={false} />
        <Groups
          rows={discover.data}
          mine={false}
          render={(r) => (
            <DiscoverRow
              key={r.id}
              r={r}
              selected={selected === r.id}
              action={
                r.request_status === 'pending' ? (
                  <Tag testID={`requested-${r.id}`} tone="dashed" label={tr('rudel.requested')} />
                ) : (
                  <Button
                    testID={`join-${r.id}`}
                    // Wiederholt sich je Zeile, deshalb nie kräftig gefüllt
                    kind="secondary"
                    label={r.visibility === 'open' ? tr('rudel.join') : tr('rudel.request')}
                    onPress={() => void joinRudel(db, me, r.id, r.visibility)}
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
