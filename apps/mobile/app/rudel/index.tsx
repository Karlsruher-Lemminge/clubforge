/**
 * Gruppen-Übersicht (F-RUD-01): eigene Gruppen nach Abteilungen, ausgeblendete, „Entdecken“ mit Beitreten/Anfragen und
 * archivierte. „Meine“ und „Entdecken“ sind zwei Reiter mit Anzahl; wer noch in keiner Gruppe ist, beginnt bei „Entdecken“.
 */
import { dateLocale, fmtDay, fmtTerms, fmtTime, forAll, joinRudel } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';

import { RudelView } from './[id]';
import { useGroupTone } from '../../src/group-tones';
import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { type RudelRow, useDiscoverRudel, useIsClubAdmin, useMyRudel } from '../../src/data';
import { useCalm } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Avatar, Button, EmptyState, Group, ListRow, PrimaryAction, Screen, ScreenHeader, Segmented, Tag, Text } from '../../src/ui/kit';
import { VISIBILITY } from '../../src/ui/rudel-meta';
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
function GhostAvatar({ name, dashed }: { name: string; dashed?: boolean }) {
  const t = useTheme();
  const initials = name
    .split(/\s+/)
    .map((p) => /[\p{L}\p{N}]/u.exec(p)?.[0] ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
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

function Groups({ rows, render }: { rows: RudelRow[]; render: (r: RudelRow) => ReactNode }) {
  const groups = useMemo(() => group(rows), [rows]);
  const none = forAll(useAllTerms().department);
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
        <Avatar name={r.name} color={tone(r.id, r.color)} size={44} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ fontSize: 17, fontWeight: '700', color: t.text }}>{r.name}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>
            {`${r.member_count} ${r.member_count === 1 ? M.one : M.other}, ${VISIBILITY[r.visibility].label}`}
          </Text>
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
  const calm = useCalm();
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
  const loc = dateLocale(locale);
  const [picked, setTab] = useState<'mine' | 'discover' | null>(null);
  const loading = mine.isLoading || discover.isLoading;
  const tab = picked ?? (!loading && !mine.data.length && discover.data.length ? 'discover' : 'mine');

  const members = (r: RudelRow) => `${r.member_count} ${r.member_count === 1 ? M.one : M.other}`;
  const mineRow = (r: RudelRow) => {
    const last = r.last_message_at ? tr('rudel.lastAt', { day: fmtDay(r.last_message_at, loc), time: fmtTime(r.last_message_at, loc) }) : '';
    return (
      <ListRow
        key={r.id}
        testID={`rudel-${r.id}`}
        onPress={() => router.push(`/rudel/${r.id}`)}
        selected={selected === r.id}
        chevron={false}
        leading={<Avatar name={r.name} color={tone(r.id, r.color)} size={44} />}
        title={r.name}
        subtitle={`${members(r)}${r.my_role === 'admin' ? `, ${tr('rudel.adminOf')}` : ''}${last}`}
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
      leading={<GhostAvatar name={r.name} dashed={isArchived} />}
      title={r.name}
      titleStyle={{ color: t.muted }}
      subtitle={isArchived ? tr('rudel.readOnly') : `${members(r)}${r.my_role === 'admin' ? `, ${tr('rudel.adminOf')}` : ''}`}
    />
  );

  return (
    <Screen testID="rudel-list">
      <ScreenHeader
        title={g.other}
        actions={isAdmin ? <PrimaryAction compact testID="rudel-create" label={tr('rudel.create', { one: g.one })} onPress={() => router.push('/rudel/neu')} /> : undefined}
      />

      <View style={{ alignSelf: 'flex-start', maxWidth: '100%' }}>
        <Segmented
          label={g.other}
          value={tab}
          onChange={setTab}
          options={[
            { key: 'mine', label: tr('rudel.tabMine', { count: visible.length }), testID: 'rudel-tab-mine' },
            { key: 'discover', label: tr('rudel.tabDiscover', { count: discover.data.length }), testID: 'rudel-tab-discover' },
          ]}
        />
      </View>

      {tab === 'mine' ? <View style={{ gap: 12 }}>
        {!mine.isLoading && visible.length === 0 ? <EmptyState>{fmtTerms(tr('rudel.emptyMine'), g)}</EmptyState> : null}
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
        {/* „Minimalistisch“: die Knöpfe „Beitreten“/„Anfragen“ sagen es schon */}
        {calm ? null : <DiscoverHint />}
        {!discover.isLoading && discover.data.length === 0 ? <EmptyState>{tr('rudel.emptyDiscover', { other: g.other })}</EmptyState> : null}
        <Groups
          rows={discover.data}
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
