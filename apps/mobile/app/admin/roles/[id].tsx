/**
 * Eine Vereinsrolle (F-ADM-02): was sie darf, mit dem Weg zur Stelle, wo man es ändert, wo sie erscheint und wer sie hat.
 * Rechte vergibt diese Seite nicht, außer „Wichtig“, das an der Rolle selbst hängt.
 */
import { memberName } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../../src/club-config';
import { useI18n } from '../../../src/i18n';
import { useSession } from '../../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../../src/ui/admin';
import { AddPanel, ClosablePanel, Topic } from '../../../src/ui/admin-forms';
import { FS } from '../../../src/ui/fonts';
import { Pencil, Users, X } from '../../../src/ui/icons';
import { Avatar, Button, EmptyState, Group, IconButton, ListRow, Section, Skeleton, SwitchRow, Text, TextField } from '../../../src/ui/kit';
import { type ClubRole, groupNames, PersonSearch, Q_ADMIN_ROLES, RightRow, rightTitle, type RoleOverview, type RolePerson, type RoleRight, useUntilSynced } from '../../../src/ui/role-admin';
import { useTheme } from '../../../src/ui/theme';

/** So viele Personen stehen gleich da */
const FIRST = 6;

export default function AdminRole() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t: tr } = useI18n();
  const roles = useQuery<ClubRole>(Q_ADMIN_ROLES);
  const role = roles.data.find((r) => r.id === id);
  if (role) return <RolePage key={id} role={role} />;
  return (
    <AdminPage testID="admin-role" title={tr('admin.home.roles')} back="/admin/roles">
      {roles.isLoading ? <Skeleton /> : <EmptyState icon={Users} title={tr('admin.roles.gone')} />}
    </AdminPage>
  );
}

function RolePage({ role }: { role: ClubRole }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const { auth } = useSession();
  const a = useAdminAction();
  const [rights, setRights] = useState<RoleRight[] | null>(null);
  const [people, setPeople] = useState<RolePerson[] | null>(null);
  const [all, setAll] = useState(false);
  const [adding, setAdding] = useState(false);
  const [edit, setEdit] = useState<{ name: string; description: string } | null>(null);
  /** Rückfrage vor dem Löschen: was mit der Rolle entfällt, frisch vom Server */
  const [asking, setAsking] = useState<string[] | null>(null);

  const loadRights = useCallback(async () => {
    const r = await auth.apiGet<RoleOverview>('/api/v1/admin/club-roles');
    const found = r.roles.find((x) => x.id === role.id)?.rights ?? [];
    setRights(found);
    return found;
  }, [auth, role.id]);
  const { wrap } = a;
  const load = useCallback(
    () => Promise.all([loadRights(), auth.apiGet<RolePerson[]>(`/api/v1/admin/club-roles/${role.id}/members`).then(setPeople)]),
    [auth, loadRights, role.id],
  );
  useFocusEffect(useCallback(() => void wrap(load), [wrap, load]));
  const reload = () => void load().catch(() => undefined);

  const saved = { show_in_profile: !!role.show_in_profile, show_as_contact: role.show_as_contact !== 0, may_send_important: !!role.may_send_important };
  const [on, setOn] = useUntilSynced(saved, (v) =>
    a.run('club_role.update', { id: role.id, name: role.name, description: role.description, ...v }, tr('admin.structure.roleSaved')).then((r) => (reload(), r)),
  );
  const assign = (who: { id: string; display_name: string }, add: boolean) =>
    void a
      .run('club_role.set_members', { id: role.id, [add ? 'add' : 'remove']: [who.id] }, tr(add ? 'admin.roles.assigned' : 'admin.roles.unassigned', { name: who.display_name }))
      .then((r) => r && reload());
  const askDelete = async () => {
    const found = await a.wrap(loadRights);
    if (found) setAsking(found.map((r) => (r.kind === 'group' ? `${rightTitle(r, tr, locale)}: ${groupNames(r, tr)}` : rightTitle(r, tr, locale))));
  };
  const shown = all ? people : people?.slice(0, FIRST);

  return (
    <AdminPage
      testID="admin-role"
      title={role.name}
      subtitle={people ? tr('admin.roles.people', { count: people.length }) : undefined}
      back="/admin/roles"
      action={a}
      actions={edit ? undefined : <IconButton testID="role-rename" icon={Pencil} label={tr('admin.roles.edit')} onPress={() => setEdit({ name: role.name, description: role.description ?? '' })} />}
    >
      {edit ? (
        <ClosablePanel testID="role-edit" closeID="role-edit-close" title={tr('admin.roles.edit')} onClose={() => setEdit(null)}>
          <TextField testID="role-edit-name" label={tr('admin.name')} value={edit.name} onChangeText={(v) => setEdit({ ...edit, name: v })} maxLength={80} />
          <TextField testID="role-edit-description" label={tr('admin.description')} help={tr('admin.roles.descriptionHelp')} value={edit.description} onChangeText={(v) => setEdit({ ...edit, description: v })} maxLength={500} multiline />
          <View style={{ alignSelf: 'flex-start' }}>
            <Button
              testID="role-edit-save"
              label={tr('common.save')}
              disabled={!edit.name.trim() || a.busy}
              onPress={() => void a.run('club_role.update', { id: role.id, name: edit.name.trim(), description: edit.description.trim() || null, ...on }, tr('admin.structure.roleSaved')).then((r) => r && setEdit(null))}
            />
          </View>
        </ClosablePanel>
      ) : role.description ? (
        <Text testID="role-description" style={{ fontSize: FS.md, lineHeight: 23, color: t.muted }}>{role.description}</Text>
      ) : null}

      <Section title={tr('admin.roles.what')} testID="role-rights">
        {rights === null ? (
          a.error ? null : <Skeleton rows={2} />
        ) : rights.length ? (
          <View style={{ gap: 8 }}>
            <Group>
              {rights.map((r) => (
                <RightRow key={`${r.kind}-${r.key}`} right={r} />
              ))}
            </Group>
            {rights.some((r) => r.kind === 'group') ? <Hint>{tr('admin.roles.groupHint', { groupIn: terms.group.a.dat })}</Hint> : null}
          </View>
        ) : (
          <Hint testID="role-no-rights">{tr('admin.roles.none', { groups: terms.group.other })}</Hint>
        )}
      </Section>

      <Section title={tr('admin.roles.settings')}>
        <Group>
          <SwitchRow testID="role-important" label={tr('admin.roles.important')} help={tr('admin.structure.maySendHelp')} value={on.may_send_important} disabled={a.busy} onChange={(v) => setOn({ ...on, may_send_important: v })} />
          <SwitchRow testID="role-in-profile" label={tr('admin.structure.showInProfile')} value={on.show_in_profile} disabled={a.busy} onChange={(v) => setOn({ ...on, show_in_profile: v })} />
          <SwitchRow
            testID="role-as-contact"
            label={tr('admin.roles.asContact')}
            help={on.show_in_profile ? undefined : tr('admin.roles.asContactHidden')}
            value={on.show_in_profile && on.show_as_contact}
            disabled={a.busy || !on.show_in_profile}
            onChange={(v) => setOn({ ...on, show_as_contact: v })}
          />
        </Group>
      </Section>

      <Section title={tr('admin.roles.persons')} testID="role-people">
        <View style={{ gap: 12 }}>
          {people === null ? (
            a.error ? null : <Skeleton rows={2} />
          ) : people.length ? (
            <Group>
              {(shown ?? []).map((p) => (
                <Topic
                  key={p.id}
                  testID={`role-person-${p.id}`}
                  title={memberName(p).full}
                  sub={[p.google ? tr('admin.ggroups.via') : '', p.listed ? '' : tr('admin.members.hidden')].filter(Boolean).join(', ') || undefined}
                  leading={<Avatar id={p.id} name={memberName(p).full} color={p.avatar_color} size={40} />}
                  leads={p.listed}
                  open={false}
                  onToggle={() => router.push(`/members/${p.id}`)}
                  trailing={p.google ? undefined : <IconButton testID={`role-remove-${p.id}`} icon={X} label={tr('admin.roles.unassign', { name: memberName(p).full })} disabled={a.busy} onPress={() => assign({ id: p.id, display_name: memberName(p).full }, false)} />}
                />
              ))}
              {people.length > FIRST && !all ? <ListRow testID="role-people-all" icon={Users} title={tr('admin.roles.showAll', { count: people.length })} onPress={() => setAll(true)} /> : null}
            </Group>
          ) : (
            <Hint testID="role-no-people">{tr('admin.roles.nobody')}</Hint>
          )}
          {people ? (
            <AddPanel testID="role-assign" label={tr('admin.roles.assign')} open={adding} onOpen={setAdding}>
              <PersonSearch testID="role-assign-search" skip={people.map((p) => p.id)} disabled={a.busy} onPick={(p) => assign(p, true)} />
            </AddPanel>
          ) : null}
        </View>
      </Section>

      {asking ? (
        <View testID="role-delete-ask" accessibilityRole="alert" style={{ gap: 8 }}>
          {asking.length ? (
            <>
              <Text style={{ fontSize: FS.md, color: t.text }}>{tr('admin.structure.roleGrants')}</Text>
              {asking.map((n) => (
                <Text key={n} style={{ fontSize: FS.md, color: t.text }}>{`• ${n}`}</Text>
              ))}
              <Hint>{tr('admin.structure.roleGrantsHelp')}</Hint>
            </>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <Button testID="role-delete-confirm" kind="danger" label={tr('admin.structure.deleteRoleConfirm')} disabled={a.busy} onPress={() => void a.run('club_role.delete', { id: role.id }).then((r) => r && (router.canGoBack() ? router.back() : router.replace('/admin/roles')))} />
            <Button testID="role-delete-cancel" kind="ghost" label={tr('common.cancel')} onPress={() => setAsking(null)} />
          </View>
        </View>
      ) : (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="role-delete" kind="ghost" color={t.danger} label={tr('admin.structure.deleteRole')} disabled={a.busy} onPress={() => void askDelete()} />
        </View>
      )}
    </AdminPage>
  );
}
