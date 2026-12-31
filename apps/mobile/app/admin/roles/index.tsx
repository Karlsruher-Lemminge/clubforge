/**
 * Verwaltung › Rollen und Admins (F-ADM-02, F-ADM-11): Vereins-Admin fest oben, darunter die Rollen des Vereins mit
 * Personen und Rechten. Die Reihenfolge gilt auch für „Ansprechpersonen“.
 */
import { uuid7 } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';

import { useI18n } from '../../../src/i18n';
import { useSession } from '../../../src/session';
import { AdminPage, Hint, SingleAdminWarning, useAdminAction } from '../../../src/ui/admin';
import { AddPanel, Topic } from '../../../src/ui/admin-forms';
import { ArrowUpDown, ChevronDown, ChevronUp, ShieldCheck } from '../../../src/ui/icons';
import { Button, Group, IconButton, Section, TextField } from '../../../src/ui/kit';
import { type ClubRole, Q_ADMIN_ROLES, type RoleOverview, useUntilSynced } from '../../../src/ui/role-admin';
import { useTheme } from '../../../src/ui/theme';

export default function AdminRoles() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const a = useAdminAction();
  const { data: roles } = useQuery<ClubRole>(Q_ADMIN_ROLES);
  const [info, setInfo] = useState<RoleOverview | null>(null);
  const [adding, setAdding] = useState(false);
  const [sorting, setSorting] = useState(false);
  const [name, setName] = useState('');
  useFocusEffect(
    useCallback(() => {
      // Zahlen gibt es nur online; ohne sie bleiben die Zeilen ohne Unterzeile
      void auth.apiGet<RoleOverview>('/api/v1/admin/club-roles').then(setInfo, () => undefined);
    }, [auth]),
  );
  const [order, setOrder] = useUntilSynced(roles.map((r) => r.id), (ids) => a.run('club_role.sort', { ids }, tr('admin.structure.orderSaved')));
  // Neue Rollen stehen hinten, bis die Reihenfolge sie kennt
  const at = (id: string) => (order.indexOf(id) + 1 || order.length + 1);
  const shown = [...roles].sort((x, y) => at(x.id) - at(y.id));
  const move = (i: number, d: -1 | 1) => {
    const ids = shown.map((r) => r.id);
    [ids[i], ids[i + d]] = [ids[i + d], ids[i]];
    setOrder(ids);
  };
  const sub = (id: string) => {
    const x = info?.roles.find((r) => r.id === id);
    return x && `${tr('admin.roles.people', { count: x.people })}, ${x.rights.length ? tr('admin.roles.rights', { count: x.rights.length }) : tr('admin.roles.noRights')}`;
  };

  return (
    <AdminPage testID="admin-roles" title={tr('admin.home.roles')} action={a}>
      <SingleAdminWarning activeAdmins={info?.admins} />
      <Section title={tr('admin.roles.builtIn')}>
        <Group>
          <Topic
            testID="role-club-admin"
            title={tr('admin.members.clubAdmin')}
            sub={info ? tr('admin.roles.adminSub', { people: tr('admin.roles.people', { count: info.admins }) }) : undefined}
            leading={<ShieldCheck size={20} color={t.text} strokeWidth={1.8} />}
            leads
            open={false}
            onToggle={() => router.push('/admin/roles/club-admin')}
          />
        </Group>
      </Section>
      <Section title={tr('admin.structure.roles')} testID="roles">
        <View style={{ gap: 12 }}>
          {shown.length ? (
            <Group>
              {shown.map((r, i) => (
                <Topic
                  key={r.id}
                  testID={`role-${r.id}`}
                  toggleID={`role-open-${r.id}`}
                  title={r.name}
                  sub={sub(r.id)}
                  leads
                  open={false}
                  onToggle={() => router.push(`/admin/roles/${r.id}`)}
                  trailing={!sorting ? undefined :
                    <View style={{ flexDirection: 'row' }}>
                      <IconButton testID={`role-up-${r.id}`} icon={ChevronUp} label={tr('admin.up', { name: r.name })} disabled={i === 0 || a.busy} onPress={() => move(i, -1)} />
                      <IconButton testID={`role-down-${r.id}`} icon={ChevronDown} label={tr('admin.down', { name: r.name })} disabled={i === shown.length - 1 || a.busy} onPress={() => move(i, 1)} />
                    </View>
                  }
                />
              ))}
            </Group>
          ) : null}
          {shown.length > 1 ? <View style={{ alignSelf: 'flex-start', marginLeft: -9 }}><Button testID="roles-sort" kind="ghost" icon={ArrowUpDown} label={tr(sorting ? 'admin.roles.orderDone' : 'admin.roles.orderChange')} onPress={() => setSorting(!sorting)} /></View> : null}
          {sorting ? <Hint>{tr('admin.roles.orderHint')}</Hint> : null}
          <AddPanel testID="role-add-open" label={tr('admin.structure.addRole')} open={adding} onOpen={(v) => (setAdding(v), setName(''))}>
            <TextField testID="role-new" label={tr('admin.structure.newRole')} value={name} onChangeText={setName} maxLength={80} placeholder={tr('admin.structure.rolePlaceholder')} />
            <View style={{ alignSelf: 'flex-start' }}>
              <Button
                testID="role-add"
                label={tr('admin.create')}
                disabled={!name.trim() || a.busy}
                onPress={() => void a.run('club_role.create', { id: uuid7(), name: name.trim() }, tr('admin.structure.roleCreated')).then((r) => r && (setName(''), setAdding(false)))}
              />
            </View>
          </AddPanel>
        </View>
      </Section>
    </AdminPage>
  );
}
