/**
 * Verwaltung › Struktur (F-ADM-01): Abteilungen benennen und sortieren, Abteilungs-Rudel festlegen (Vereinsrollen: `roles/`).
 * Gruppen ordnet man gesammelt zu: ankreuzen, dann die Abteilung antippen
 * (eine Gruppe gehört zu höchstens einer, `rudel.department_id`). Rudel selbst legt man unter „Rudel“ an und archiviert sie dort.
 */
import { cap, matchesWords, uuid7 } from '@clubforge/core';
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
import { ChevronDown, ChevronUp, Pencil } from '../../src/ui/icons';
import { Button, Group, IconButton, Section, Tabs, TextField } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

interface Dept {
  id: string;
  name: string;
  sort: number;
}
interface RudelRow {
  id: string;
  name: string;
  color: string | null;
  department_id: string | null;
  kind: string;
}

export default function AdminStructure() {
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const a = useAdminAction();
  const { data: depts } = useQuery<Dept>('SELECT id, name, sort FROM department ORDER BY sort, name');
  const { data: rudel } = useQuery<RudelRow>("SELECT id, name, color, department_id, kind FROM rudel WHERE archived_at IS NULL AND kind <> 'all_members' ORDER BY name");
  const [addDept, setAddDept] = useState(false);
  const [deptName, setDeptName] = useState('');
  const [openDept, setOpenDept] = useState<string | null>(null);
  const [edit, setEdit] = useState<Record<string, string>>({});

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
          <Button kind="ghost" label={tr('admin.structure.manageGroups', { groups: terms.group.other })} onPress={() => router.push('/groups' as never)} />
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
