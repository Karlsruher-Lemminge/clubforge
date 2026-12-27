/**
 * Verwaltung › Struktur (F-ADM-01, F-ADM-02): Abteilungen benennen und sortieren, Abteilungs-Rudel festlegen,
 * Vereinsrollen anlegen, umbenennen und löschen. Gruppen ordnet man gesammelt zu: ankreuzen, dann die Abteilung antippen
 * (eine Gruppe gehört zu höchstens einer, `rudel.department_id`). Rudel selbst legt man unter „Rudel“ an und archiviert sie dort.
 */
import { cap, manifestText, matchesWords, type ManifestText, uuid7 } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { runOnline } from '../../src/online';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { AddPanel, CheckRow, SelectionBar, Topic } from '../../src/ui/admin-forms';
import { FS } from '../../src/ui/fonts';
import { ChevronDown, ChevronUp, Pencil } from '../../src/ui/icons';
import { Button, Group, IconButton, Section, SwitchRow, Tabs, Text, TextField } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

interface Dept {
  id: string;
  name: string;
  sort: number;
}
interface Role {
  id: string;
  name: string;
  description: string | null;
  show_in_profile: number;
  may_send_important: number;
}
interface RudelRow {
  id: string;
  name: string;
  color: string | null;
  department_id: string | null;
  kind: string;
}

export default function AdminStructure() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const terms = useAllTerms();
  const a = useAdminAction();
  const { data: depts } = useQuery<Dept>('SELECT id, name, sort FROM department ORDER BY sort, name');
  const { data: roles } = useQuery<Role>('SELECT id, name, description, show_in_profile, may_send_important FROM club_role ORDER BY name');
  const { data: rudel } = useQuery<RudelRow>("SELECT id, name, color, department_id, kind FROM rudel WHERE archived_at IS NULL AND kind <> 'all_members' ORDER BY name");
  const [addDept, setAddDept] = useState(false);
  const [addRole, setAddRole] = useState(false);
  const [deptName, setDeptName] = useState('');
  const [openDept, setOpenDept] = useState<string | null>(null);
  const [edit, setEdit] = useState<Record<string, string>>({});
  const [roleName, setRoleName] = useState('');
  const [roleEdit, setRoleEdit] = useState<Role | null>(null);
  /** Rückfrage vor dem Löschen: Was die Rolle freigibt, weiß nur der Server */
  const [inUse, setInUse] = useState<{ id: string; names: string[] } | null>(null);
  const editRole = (r: Role | null) => (setInUse(null), setRoleEdit(r));
  const askDelete = async (id: string) => {
    const r = await a.wrap(() => auth.apiGet<{ plugins: { name: ManifestText }[]; personal: string[]; apps: string[] }>(`/api/v1/admin/club-roles/${id}/access`));
    if (r) setInUse({ id, names: [...r.plugins.map((p) => manifestText(p.name, locale)), ...r.apps, ...r.personal.map((x) => tr(`admin.access.target.${x.replace('personal:', '')}`))] });
  };

  const move = (i: number, d: -1 | 1) => {
    const ids = depts.map((x) => x.id);
    const j = i + d;
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    void a.run('department.sort', { ids }, tr('admin.structure.orderSaved'));
  };
  const D = terms.department;

  return (
    <AdminPage testID="admin-structure" title={tr('admin.home.structure')} subtitle={tr('admin.home.structureHelp', { departments: D.other, groups: terms.group.other })} action={a}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 340, minWidth: 0 }}>
          <Section title={cap(D.other)} testID="departments">
            <View style={{ gap: 12 }}>
              <Hint>{tr('admin.structure.orderHint', { groups: terms.group.other })}</Hint>
              {depts.length ? (
                <Group>
                  {depts.map((d, i) => {
                    const name = edit[d.id] ?? d.name;
                    return (
                      <Topic
                        key={d.id}
                        testID={`dept-${d.id}`}
                        title={d.name}
                        open={openDept === d.id}
                        onToggle={() => (setEdit({}), setOpenDept(openDept === d.id ? null : d.id))}
                        trailing={
                          <View style={{ flexDirection: 'row' }}>
                            <IconButton icon={ChevronUp} label={tr('admin.up', { name: d.name })} disabled={i === 0 || a.busy} onPress={() => move(i, -1)} />
                            <IconButton icon={ChevronDown} label={tr('admin.down', { name: d.name })} disabled={i === depts.length - 1 || a.busy} onPress={() => move(i, 1)} />
                          </View>
                        }
                        arrow={Pencil}
                      >
                        <TextField label={tr('admin.structure.nameOf', { gen: D.the.gen })} value={name} onChangeText={(v) => setEdit({ [d.id]: v })} maxLength={80} />
                        <View style={{ alignSelf: 'flex-start' }}>
                          <Button label={tr('common.save')} disabled={a.busy || !name.trim() || name.trim() === d.name} onPress={() => void a.run('department.update', { id: d.id, name: name.trim() }, tr('admin.saved')).then((r) => r && (setOpenDept(null), setEdit({})))} />
                        </View>
                      </Topic>
                    );
                  })}
                </Group>
              ) : null}
              <AddPanel testID="dept-add-open" label={tr('admin.structure.addDept', { one: D.one })} open={addDept} onOpen={(v) => (setAddDept(v), setDeptName(''))}>
                <TextField testID="dept-new" label={tr('admin.structure.newDept', { one: D.one })} value={deptName} onChangeText={setDeptName} maxLength={80} />
                <View style={{ alignSelf: 'flex-start' }}>
                  <Button
                    testID="dept-add"
                    label={tr('admin.create')}
                    disabled={!deptName.trim() || a.busy}
                    onPress={() => void a.run('department.create', { id: uuid7(), name: deptName.trim() }, tr('admin.structure.created', { name: cap(D.one) })).then((r) => r && (setDeptName(''), setAddDept(false)))}
                  />
                </View>
              </AddPanel>
            </View>
          </Section>
        </View>

        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 340, minWidth: 0 }}>
          <AssignGroups depts={depts} rudel={rudel} a={a} />
        </View>
      </View>

      <Section title={tr('admin.structure.roles')} testID="roles">
        <View style={{ gap: 12 }}>
          <Hint>{tr('admin.structure.rolesHint', { members: terms.member.other })}</Hint>
          {roles.length ? (
            <Group>
            {roles.map((r) => {
              const isOpen = roleEdit?.id === r.id;
              return (
                <Topic
                  key={r.id}
                  testID={`role-${r.id}`}
                  toggleID={`role-open-${r.id}`}
                  title={r.name}
                  sub={[r.description, tr(r.show_in_profile ? 'admin.structure.visible' : 'admin.structure.hidden'), r.may_send_important ? tr('admin.structure.mayImportant') : null].filter(Boolean).join(', ')}
                  open={isOpen}
                  onToggle={() => editRole(isOpen ? null : r)}
                >
                  {isOpen && roleEdit ? (
                    <View testID="role-edit" style={{ gap: 12 }}>
                      <TextField testID="role-edit-name" label={tr('admin.name')} value={roleEdit.name} onChangeText={(v) => setRoleEdit({ ...roleEdit, name: v })} maxLength={80} />
                      <TextField label={tr('admin.description')} value={roleEdit.description ?? ''} onChangeText={(v) => setRoleEdit({ ...roleEdit, description: v })} maxLength={500} multiline />
                      <View style={{ borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider }}>
                        <SwitchRow label={tr('admin.structure.showInProfile')} value={!!roleEdit.show_in_profile} onChange={(v) => setRoleEdit({ ...roleEdit, show_in_profile: v ? 1 : 0 })} />
                        <View style={{ height: 1, backgroundColor: t.divider }} />
                        <SwitchRow label={tr('admin.structure.maySend')} help={tr('admin.structure.maySendHelp')} value={!!roleEdit.may_send_important} onChange={(v) => setRoleEdit({ ...roleEdit, may_send_important: v ? 1 : 0 })} />
                      </View>
                      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                        <Button
                          testID="role-edit-save"
                          label={tr('common.save')}
                          disabled={!roleEdit.name.trim() || a.busy}
                          onPress={() =>
                            void a
                              .run('club_role.update', { id: roleEdit.id, name: roleEdit.name.trim(), description: roleEdit.description || null, show_in_profile: !!roleEdit.show_in_profile, may_send_important: !!roleEdit.may_send_important }, tr('admin.structure.roleSaved'))
                              .then((res) => res && editRole(null))
                          }
                        />
                        {inUse ? null : <Button testID="role-delete" kind="ghost" color={t.danger} label={tr('admin.structure.deleteRole')} disabled={a.busy} onPress={() => void askDelete(roleEdit.id)} />}
                      </View>
                      {inUse?.id === roleEdit.id ? (
                        <View testID="role-delete-ask" accessibilityRole="alert" style={{ gap: 8 }}>
                          {inUse.names.length ? (
                            <>
                              <Text style={{ fontSize: FS.md, color: t.text }}>{tr('admin.structure.roleGrants')}</Text>
                              {inUse.names.map((n) => (
                                <Text key={n} style={{ fontSize: FS.md, color: t.text }}>{`• ${n}`}</Text>
                              ))}
                              <Hint>{tr('admin.structure.roleGrantsHelp')}</Hint>
                            </>
                          ) : null}
                          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                            <Button testID="role-delete-confirm" kind="danger" label={tr('admin.structure.deleteRoleConfirm')} disabled={a.busy} onPress={() => void a.run('club_role.delete', { id: roleEdit.id }, tr('admin.structure.roleDeleted')).then((res) => res && editRole(null))} />
                            <Button testID="role-delete-cancel" kind="ghost" label={tr('common.cancel')} onPress={() => setInUse(null)} />
                          </View>
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </Topic>
              );
            })}
            </Group>
          ) : null}
          <AddPanel testID="role-add-open" label={tr('admin.structure.addRole')} open={addRole} onOpen={(v) => (setAddRole(v), setRoleName(''))}>
            <TextField testID="role-new" label={tr('admin.structure.newRole')} value={roleName} onChangeText={setRoleName} maxLength={80} placeholder={tr('admin.structure.rolePlaceholder')} />
            <View style={{ alignSelf: 'flex-start' }}>
              <Button
                testID="role-add"
                label={tr('admin.create')}
                disabled={!roleName.trim() || a.busy}
                onPress={() => void a.run('club_role.create', { id: uuid7(), name: roleName.trim() }, tr('admin.structure.roleCreated')).then((r) => r && (setRoleName(''), setAddRole(false)))}
              />
            </View>
          </AddPanel>
        </View>
      </Section>
    </AdminPage>
  );
}

const NONE = '';

/** Gruppen auf Abteilungen verteilen: Reiter je Abteilung, vorn, was noch keine hat. Die Suche geht über alle. */
function AssignGroups({ depts, rudel, a }: { depts: Dept[]; rudel: RudelRow[]; a: ReturnType<typeof useAdminAction> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const terms = useAllTerms();
  const D = terms.department;
  const [tab, setTab] = useState(NONE);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string[]>([]);
  // Zugeordnetes gleich am neuen Platz zeigen, der Sync braucht einen Moment
  const [moved, setMoved] = useState<Record<string, string>>({});
  useEffect(() => {
    setMoved((m) => {
      const left = Object.entries(m).filter(([id, d]) => (rudel.find((r) => r.id === id)?.department_id ?? NONE) !== d);
      return left.length === Object.keys(m).length ? m : Object.fromEntries(left);
    });
  }, [rudel]);

  const name = new Map(depts.map((d) => [d.id, d.name]));
  // eine unbekannte Abteilung (noch nicht geladen) zählt wie keine, sonst stünde die Gruppe in keinem Reiter
  const of = (r: RudelRow) => {
    const d = moved[r.id] ?? r.department_id ?? NONE;
    return name.has(d) ? d : NONE;
  };
  const current = name.has(tab) ? tab : NONE;
  const query = q.trim();
  const shown = rudel.filter((r) => (query ? matchesWords(r.name, query) : of(r) === current));
  const chosen = rudel.filter((r) => sel.includes(r.id));
  const without = tr('admin.structure.without', { one: D.one });

  const assign = async (d: string) => {
    const todo = chosen.filter((r) => of(r) !== d);
    const ok: string[] = [];
    await a.wrap(
      async () => {
        try {
          for (const r of todo) {
            await runOnline(auth, 'rudel.update', { rudel_id: r.id, department_id: d || null });
            ok.push(r.id);
          }
        } finally {
          // auch nach einem Fehler: Was schon zugeordnet ist, ist nicht mehr ausgewählt
          setMoved((m) => ({ ...m, ...Object.fromEntries(ok.map((id) => [id, d])) }));
          setSel((s) => s.filter((id) => !ok.includes(id) && todo.some((r) => r.id === id)));
        }
      },
      tr('admin.structure.assignedCount', { count: todo.length, name: d ? (name.get(d) ?? '') : without }),
    );
  };

  return (
    <Section title={tr('admin.structure.assign', { groups: cap(terms.group.other), departments: D.other })} testID="department-rudel">
      <View style={{ gap: 12 }}>
        <Hint>{tr('admin.structure.assignHint', { group: terms.group.one, department: D.one, deptGen: D.the.gen })}</Hint>
        <Tabs
          label={cap(D.other)}
          value={query ? null : current}
          onChange={(k) => (setTab(k), setQ(''), setSel([]))}
          options={[{ id: NONE, name: without }, ...depts].map((d) => ({ key: d.id, label: d.name, count: rudel.filter((r) => of(r) === d.id).length, testID: `dept-tab-${d.id || 'none'}` }))}
        />
        <TextField testID="dept-group-search" label={tr('admin.form.searchGroups', { groups: cap(terms.group.other) })} value={q} onChangeText={setQ} autoCapitalize="none" autoCorrect={false} />
        <View testID="dept-groups" style={{ borderRadius: CARD_RADIUS, overflow: 'hidden', backgroundColor: t.surface, borderWidth: 1, borderColor: t.divider }}>
          {shown.map((r, i) => (
            <View key={r.id} style={{ borderTopWidth: i ? 1 : 0, borderTopColor: t.divider }}>
              <CheckRow
                testID={`dept-group-${r.id}`}
                label={r.name}
                dot={r.color}
                sub={[query ? name.get(of(r)) ?? without : '', r.kind === 'department_auto' ? tr('admin.structure.autoGroup', { group: cap(terms.group.one) }) : ''].filter(Boolean).join(', ') || undefined}
                checked={sel.includes(r.id)}
                onChange={(on) => setSel(on ? [...sel, r.id] : sel.filter((x) => x !== r.id))}
              />
            </View>
          ))}
          {shown.length ? null : <View style={{ padding: 14 }}><Hint>{tr(query ? 'admin.form.noHits' : 'admin.structure.tabEmpty')}</Hint></View>}
        </View>
        <View style={{ alignSelf: 'flex-start' }}>
          <Button kind="ghost" label={tr('admin.structure.manageGroups', { groups: terms.group.other })} onPress={() => router.push('/rudel' as never)} />
        </View>
      </View>
      {depts.length && rudel.length ? (
        <SelectionBar testID="dept-assign" text={sel.length ? tr('admin.form.selected', { count: sel.length }) : tr('admin.structure.pickFirst', { groups: cap(terms.group.other) })}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 1, maxWidth: '100%' }} contentContainerStyle={{ gap: 8 }}>
            {depts.map((d) => (
              <Button key={d.id} testID={`dept-assign-${d.id}`} kind="secondary" label={d.name} disabled={!sel.length || a.busy} onPress={() => void assign(d.id)} />
            ))}
            <Button testID="dept-assign-none" kind="ghost" label={without} disabled={!chosen.some((r) => of(r) !== NONE) || a.busy} onPress={() => void assign(NONE)} />
          </ScrollView>
        </SelectionBar>
      ) : null}
    </Section>
  );
}
