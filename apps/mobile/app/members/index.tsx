/**
 * Verzeichnis (F-MEM-01): alle aktiven Mitglieder mit vollem Namen, nach Anfangsbuchstaben des Nachnamens; am Rand springt ein
 * Tipp oder Ziehen zu einem Buchstaben. Suche nach Namen, Filter nach Gruppe, Abteilung und Rolle.
 * Aufbau nach dem Entwurf „Startblock“ (A-Mitglieder): Suchfeld mit Lupe, Filterknöpfe mit aufklappender Auswahl.
 */
import { cap, CLUB_ADMIN, firstSections, fmtTerms, memberName, memberSections } from '@clubforge/core';
import { router } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';

import { ProfileView } from './[id]';
import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useDepartments, useDirectory, useDirectoryRudel, useProfileRoles } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Check, ChevronDown, Search } from '../../src/ui/icons';
import { Avatar, Button, EmptyState, Group, HScroll, ListRow, Screen, ScreenHeader, ScreenScroll, Text, useTextScale } from '../../src/ui/kit';
import { scrollMemory } from '../../src/ui/remember';
import { ClubAdminTag, useDirectoryFilters } from '../../src/ui/roles';
import { SearchField } from '../../src/ui/search-field';
import { RestingPane, useInSplit, useSelectedId } from '../../src/ui/split';
import { CARD_RADIUS, choiceLook, focusRing, INPUT_RADIUS, useTheme } from '../../src/ui/theme';

interface Option {
  id: string;
  name: string;
}

/** Filterknopf mit aktuellem Wert; gesetzt getönt, aufgeklappt mit Ring. */
function FilterPicker({ id, label, options, value, emptyLabel, open, onToggle }: { id: string; label: string; options: Option[]; value: string; emptyLabel: string; open: boolean; onToggle: () => void }) {
  const t = useTheme();
  const current = options.find((o) => o.id === value);
  const on = !!value;
  const look = choiceLook(t, on);
  const fg = look.ink;
  return (
    <Pressable
      testID={`dir-filter-${id}`}
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityState={{ selected: on, expanded: open }} aria-expanded={open}
      style={(s) => [
        { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 10, borderRadius: INPUT_RADIUS, borderWidth: 1 },
        on ? look.box : open ? { backgroundColor: t.surface2, borderColor: t.text } : { borderColor: t.border },
        (s as { focused?: boolean }).focused && focusRing(t),
        s.pressed && { opacity: 0.8 },
      ]}
    >
      <Text numberOfLines={1} style={{ fontSize: 15, fontWeight: '700', color: fg }}>{`${label}: ${current?.name ?? emptyLabel}`}</Text>
      <ChevronDown size={14} color={fg} strokeWidth={2.5} />
    </Pressable>
  );
}

/** Übersicht `/members`: am Handy die Liste; zweispaltig steht sie schon links (Layout), rechts dann die zuletzt geöffnete Person. */
export default function DirectoryIndex() {
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  if (useInSplit())
    return (
      <RestingPane section="/members" empty={fmtTerms(tr('nav.split.directory'), g, terms)}>
        {(id) => <ProfileView key={id} id={id} resting />}
      </RestingPane>
    );
  return <Directory />;
}

/** So viele Zeilen stehen sofort da, der Rest folgt kurz darauf: Hunderte auf einmal ließen den Aufruf stocken. */
const FIRST = 80;
/** Ab so vielen Personen lohnt der Sprung zum Buchstaben. */
const RAIL_FROM = 40;

/**
 * Buchstaben am rechten Rand: Tippen oder Ziehen springt zum Abschnitt. Für Screenreader ausgeblendet, sie springen über die
 * Überschriften.
 */
function LetterRail({ letters, top, onPick }: { letters: string[]; /** Kopf der Seite, den sie frei lässt */ top: number; onPick: (letter: string) => void }) {
  const t = useTheme();
  const box = useRef<View>(null);
  const last = useRef('');
  const at = (pageY: number) =>
    box.current?.measureInWindow((_x, y, _w, h) => {
      const l = letters[Math.min(letters.length - 1, Math.max(0, Math.floor(((pageY - y) / h) * letters.length)))];
      if (!l || l === last.current) return;
      last.current = l;
      onPick(l);
    });
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', top, bottom: 0, right: 0, justifyContent: 'center' }}>
      <View
        ref={box}
        testID="dir-letters"
        aria-hidden
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={(e) => ((last.current = ''), at(e.nativeEvent.pageY))}
        onResponderMove={(e) => at(e.nativeEvent.pageY)}
        style={{ width: 26, maxHeight: '92%', flexShrink: 1, alignItems: 'center', borderRadius: 13, backgroundColor: t.bg }}
      >
        {letters.map((l) => (
          <View key={l} testID={`dir-letter-${l}`} style={{ height: 20, flexShrink: 1, width: 26, alignItems: 'center', justifyContent: 'center' }}>
            <Text maxFontSizeMultiplier={1} style={{ fontSize: 12, lineHeight: 15, fontWeight: '700', color: t.muted }}>{l}</Text>
          </View>
        ))}
      </View>
    </View>
  );
}

export function Directory() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const selected = useSelectedId('/members');
  const large = useTextScale() >= 1.5;
  // Suche, Filter und Scrollstand bleiben, wenn man aus einem Profil zurückkommt; je Person, die IDs gelten nur in ihrem Verein
  const me = useMe();
  const { search, setSearch, rudel, setRudel, department, setDepartment, role, setRole, reset } = useDirectoryFilters();
  const [open, setOpen] = useState<string | null>(null);
  const list = useDirectory(search.trim(), rudel, department, role);
  const rudelOptions = useDirectoryRudel();
  const departments = useDepartments();
  const roles = useProfileRoles();
  const filtered = !!(search.trim() || rudel || department || role);
  const sections = useMemo(() => memberSections(list.data), [list.data]);
  // Zurück weit unten in der Liste: gleich alle Zeilen, sonst stünde sie kurz am Anfang
  const [all, setAll] = useState(() => (scrollMemory.get(`directory.${me}`) ?? 0) > 2000);
  useEffect(() => {
    if (list.isLoading) return;
    const timer = setTimeout(() => setAll(true), 250);
    return () => clearTimeout(timer);
  }, [list.isLoading]);
  const shown = useMemo(() => (all ? sections : firstSections(sections, FIRST)), [all, sections]);
  const heads = useRef(new Map<string, View>());
  const scroll = useRef<(node: View | null) => void>(() => undefined);
  const jump = useCallback((l: string) => scroll.current(heads.current.get(l) ?? null), []);
  const rail = !search.trim() && all && list.data.length >= RAIL_FROM && sections.length > 3;
  // Platz für die Buchstaben neben Suche, Filtern und Liste; er bleibt beim Tippen, sonst spränge das Suchfeld
  const [railTop, setRailTop] = useState(0);
  const railed = useRef(false);
  if (rail) railed.current = true;
  const beside = railed.current ? 14 : 0;
  const allLabel = tr('directory.all');
  const accent = t.text;

  const pickers = [
    { id: 'rudel', label: cap(g.one), options: rudelOptions.data, value: rudel, set: setRudel },
    { id: 'abteilung', label: cap(terms.department.one), options: departments.data, value: department, set: setDepartment },
    { id: 'rolle', label: tr('directory.role'), options: [...roles.data, { id: CLUB_ADMIN, name: tr('directory.contacts.clubAdmins') }], value: role, set: setRole },
  ];
  const active = pickers.find((p) => p.id === open);
  const memberCount = `${list.data.length} ${list.data.length === 1 ? terms.member.one : terms.member.other}`;

  return (
    <View style={{ flex: 1 }}>
    <Screen testID="directory" remember={`directory.${me}`}>
      <ScreenScroll.Consumer>{(to) => ((scroll.current = to), null)}</ScreenScroll.Consumer>
      <ScreenHeader title={cap(terms.member.other)} />
      <View onLayout={(e) => setRailTop(Math.round(e.nativeEvent.layout.y))} style={{ gap: 10, paddingRight: beside }}>
        <SearchField testID="dir-search" value={search} onChange={setSearch} label={tr('directory.searchName')} placeholder={tr('directory.searchPlaceholder')} />
        <HScroll>
          {pickers.map((p) => (
            <FilterPicker
              key={p.id}
              id={p.id}
              label={p.label}
              options={p.options}
              value={p.value}
              emptyLabel={allLabel}
              open={open === p.id}
              onToggle={() => setOpen(open === p.id ? null : p.id)}
            />
          ))}
          {filtered ? (
            <Button
              kind="ghost"
              testID="dir-reset"
              label={tr('directory.resetFilters')}
              onPress={() => {
                reset();
                setOpen(null);
              }}
            />
          ) : null}
        </HScroll>
        {active ? (
          <View
            testID={`dir-filter-${active.id}-options`}
            style={{ maxWidth: 720, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface, overflow: 'hidden' }}
          >
            <ScrollView style={{ maxHeight: 320 }} contentContainerStyle={{ paddingVertical: 4 }}>
              {[{ id: '', name: allLabel }, ...active.options].map((o) => {
                const on = o.id === active.value;
                return (
                  <Pressable
                    key={o.id || 'alle'}
                    testID={`dir-filter-${active.id}-${o.id || 'alle'}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: on }}
                    onPress={() => {
                      active.set(o.id);
                      setOpen(null);
                    }}
                    style={(s) => [
                      { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14 },
                      (s as { focused?: boolean }).focused && focusRing(t),
                      s.pressed && { opacity: 0.8 },
                    ]}
                  >
                    <Text style={{ flex: 1, fontSize: FS.md, fontWeight: on ? '700' : '400', color: on ? accent : t.text }}>{o.name}</Text>
                    {on ? <Check size={16} color={accent} strokeWidth={3} /> : null}
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        ) : null}
        <Text testID="dir-count" accessibilityLiveRegion="polite" style={{ fontSize: 15, color: t.muted }}>
          {memberCount}
        </Text>
      </View>
      {!list.isLoading && list.data.length === 0 ? <EmptyState icon={Search} title={tr('directory.none')}>{tr('directory.noneHelp')}</EmptyState> : null}
      <View style={{ maxWidth: 720, gap: 14, paddingRight: beside }}>
        {shown.map((sec) => (
          <View key={sec.letter} testID={`dir-section-${sec.letter}`} ref={(n) => void (n ? heads.current.set(sec.letter, n) : heads.current.delete(sec.letter))} style={{ gap: 6 }}>
            <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: '700', color: t.muted }}>{sec.letter}</Text>
            <Group>
              {sec.rows.map((m) => {
                const { full, nick } = memberName(m);
                // Unter dem Namen, nicht daneben: Mit mehreren Rollen bliebe ihm sonst kein Platz
                const roles =
                  m.roles || m.is_club_admin ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4, marginTop: 4 }}>
                      {m.is_club_admin ? <ClubAdminTag testID="dir-club-admin" /> : null}
                      {m.roles ? <Text testID="dir-roles" style={{ flexShrink: 1, fontSize: FS.sm, color: t.text }}>{m.roles}</Text> : null}
                    </View>
                  ) : null;
                const departments = m.departments ? <Text numberOfLines={large ? 2 : 1} style={{ fontSize: FS.sm, color: t.muted }}>{m.departments}</Text> : undefined;
                return (
                  <ListRow
                    key={m.id}
                    testID={`dir-member-${m.id}`}
                    onPress={() => router.push(`/members/${m.id}`)}
                    selected={selected === m.id}
                    chevron={false}
                    leading={<Avatar id={m.id} name={full} color={m.avatar_color} size={44} />}
                    title={
                      <Text testID="dir-name" style={{ fontSize: 17, fontWeight: '700', color: t.text }}>
                        {full}
                        {nick ? <Text style={{ fontWeight: '400', color: t.muted }}>{` (${nick})`}</Text> : null}
                      </Text>
                    }
                    subtitle={departments || roles ? <>{departments}{roles}</> : undefined}
                  />
                );
              })}
            </Group>
          </View>
        ))}
      </View>
    </Screen>
    {rail ? <LetterRail letters={sections.map((x) => x.letter)} top={railTop} onPick={jump} /> : null}
    </View>
  );
}
