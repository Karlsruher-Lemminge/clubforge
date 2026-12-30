/**
 * Rollen für Mitglieder (F-MEM-06): Etiketten in Profil und Verzeichnis, das Blatt hinter einer Rolle und der Weg ins
 * gefilterte Verzeichnis. „Vereins-Admin“ ist ein Recht und keine Rolle und sieht deshalb anders aus: Rahmen und Schild.
 */
import { CLUB_ADMIN, CONTACT_LIMIT, type ContactPerson, type ContactRole, memberName, peopleOf, Q_CONTACT_PEOPLE, Q_CONTACT_ROLES } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { useAllTerms, useModule } from '../club-config';
import { useProfileRoles } from '../data';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { ShieldCheck, Users } from './icons';
import { Avatar, COMPACT_TARGET, CompactFace, CONTROL_TEXT_MAX, Group, ListRow, Skeleton, Text } from './kit';
import { scrollMemory, useStored } from './remember';
import { Sheet } from './sheet';
import { focusRing, RADIUS, useTheme } from './theme';

export function useContacts() {
  const roles = useQuery<ContactRole>(Q_CONTACT_ROLES);
  const people = useQuery<ContactPerson>(Q_CONTACT_PEOPLE);
  return { roles: roles.data, people: people.data, isLoading: roles.isLoading || people.isLoading };
}

/** Suche und Filter des Verzeichnisses. Sie bleiben beim Zurückkommen und lassen sich von anderen Seiten setzen. */
export function useDirectoryFilters() {
  const me = useMe();
  const [search = '', setSearch] = useStored<string>(`directory.search.${me}`);
  const [rudel = '', setRudel] = useStored<string>(`directory.rudel.${me}`);
  const [department = '', setDepartment] = useStored<string>(`directory.department.${me}`);
  const [role = '', setRole] = useStored<string>(`directory.role.${me}`);
  const reset = (to = '') => {
    setSearch('');
    setRudel('');
    setDepartment('');
    setRole(to);
  };
  const openRole = (id: string) => {
    reset(id);
    scrollMemory.delete(`directory.${me}`);
    router.navigate('/members');
  };
  return { search, setSearch, rudel, setRudel, department, setDepartment, role, setRole, reset, openRole };
}

/** Marke „Vereins-Admin“ in einer Liste. */
export function ClubAdminTag({ testID }: { testID?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View testID={testID} style={{ minHeight: 26, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, borderRadius: RADIUS, borderWidth: 1, borderColor: t.muted, maxWidth: '100%' }}>
      <ShieldCheck size={13} color={t.text} strokeWidth={2.2} />
      <Text numberOfLines={1} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ flexShrink: 1, fontSize: FS.sm - 1, fontWeight: '700', color: t.text }}>{tr('directory.contacts.clubAdmin')}</Text>
    </View>
  );
}

/** Rolle bzw. „Vereins-Admin“ im Profil; ein Tipp öffnet das Blatt dazu. */
export function RoleChip({ id, name, onPress, testID }: { id: string; name: string; onPress: () => void; testID?: string }) {
  const t = useTheme();
  const admin = id === CLUB_ADMIN;
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      onPress={onPress}
      style={(s) => [COMPACT_TARGET, { gap: 6, paddingHorizontal: 11, maxWidth: '100%', borderRadius: RADIUS }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.75 }]}
    >
      <CompactFace style={{ borderRadius: RADIUS, borderColor: admin ? t.muted : t.chip, backgroundColor: admin ? 'transparent' : t.chip }} />
      {admin ? <ShieldCheck size={15} color={t.text} strokeWidth={2.2} /> : null}
      <Text numberOfLines={1} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ flexShrink: 1, fontSize: FS.sm, fontWeight: '700', color: admin ? t.text : t.onChip }}>{name}</Text>
    </Pressable>
  );
}

/** „Vereins-Admin“ und Rollen einer Person als Reihe, im eigenen und in fremden Profilen; ohne beides steht nichts da. */
export function ProfileRoles({ row, testID }: { row?: { role_ids: string | null; is_club_admin: number } | null; testID: string }) {
  const { t: tr } = useI18n();
  const [open, setOpen] = useState<string | null>(null);
  const roles = useProfileRoles().data.filter((r) => row?.role_ids?.includes(r.id));
  if (!row || (!roles.length && !row.is_club_admin)) return null;
  return (
    <>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 6 }}>
        {row.is_club_admin ? <RoleChip testID={`${testID}-club-admin`} id={CLUB_ADMIN} name={tr('directory.contacts.clubAdmin')} onPress={() => setOpen(CLUB_ADMIN)} /> : null}
        {roles.map((r) => (
          <RoleChip key={r.id} testID={`${testID}-role`} id={r.id} name={r.name} onPress={() => setOpen(r.id)} />
        ))}
      </View>
      {open ? <RoleSheet role={open} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

export function PersonRow({ person, subtitle, onOpen, testID }: { person: ContactPerson; subtitle?: string | null; onOpen?: () => void; testID: string }) {
  const { full } = memberName(person);
  return (
    <ListRow
      testID={testID}
      leading={<Avatar id={person.id} name={full} color={person.avatar_color} size={40} />}
      title={full}
      subtitle={subtitle || undefined}
      onPress={() => (onOpen?.(), router.push(`/members/${person.id}`))}
    />
  );
}

/** Statt einer langen Liste die Zahl, mit dem Weg ins gefilterte Verzeichnis, wenn der Verein es zeigt. */
export function PeopleCount({ role, count, onOpen, testID }: { role: string; count: number; onOpen?: () => void; testID: string }) {
  const { t: tr } = useI18n();
  const directory = useModule('directory');
  const terms = useAllTerms();
  const { openRole } = useDirectoryFilters();
  return (
    <ListRow
      testID={testID}
      icon={Users}
      title={tr('directory.contacts.people', { count })}
      subtitle={directory ? tr('directory.contacts.showIn', { members: terms.member.other }) : undefined}
      onPress={directory ? () => (onOpen?.(), openRole(role)) : undefined}
    />
  );
}

/** Blatt zu einer Rolle: wofür sie da ist und wer sie hat. Rechte stehen bewusst nicht da. */
export function RoleSheet({ role, onClose }: { role: string; onClose: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { roles, people, isLoading } = useContacts();
  const admin = role === CLUB_ADMIN;
  const found = roles.find((r) => r.id === role);
  const list = peopleOf(role, people);
  const text = admin ? tr('directory.contacts.clubAdminText') : found?.description;
  return (
    <Sheet testID="role-sheet" title={admin ? tr('directory.contacts.clubAdmin') : (found?.name ?? tr('directory.role'))} onClose={onClose} visible background={t.bg}>
      <View style={{ gap: 14 }}>
        {text ? <Text testID="role-sheet-text" style={{ fontSize: FS.md, lineHeight: 23, color: t.muted }}>{text}</Text> : null}
        {isLoading ? (
          <Skeleton rows={2} />
        ) : list.length >= CONTACT_LIMIT ? (
          <Group>
            <PeopleCount testID="role-sheet-count" role={role} count={list.length} onOpen={onClose} />
          </Group>
        ) : list.length ? (
          <Group>
            {list.map((p) => (
              <PersonRow key={p.id} testID={`role-sheet-${p.id}`} person={p} subtitle={p.departments} onOpen={onClose} />
            ))}
          </Group>
        ) : null}
      </View>
    </Sheet>
  );
}
