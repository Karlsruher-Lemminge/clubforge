/**
 * Verwaltung › Profil und Sportarten (SPEC-plattform § 4.2): welche Profilfelder der Verein anbietet und welche
 * Sportarten bzw. Disziplinen zur Auswahl stehen. Gespeicherte Angaben bleiben, auch wenn ein Feld wegfällt.
 */
import { DEFAULT_PROFILE_FIELDS, type Discipline, type OwnField, ownFieldsOf, PROFILE_FIELDS, type ProfileField, slugify } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useState } from 'react';
import { Platform, View, type ViewStyle } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { AdminPage, Hint, useAdminAction, useAdminWide } from '../../src/ui/admin';
import { AddPanel, UnsavedBar, useDraft } from '../../src/ui/admin-forms';
import { FS } from '../../src/ui/fonts';
import { ChevronDown, Pencil, X } from '../../src/ui/icons';
import { Avatar, Button, IconButton, Section, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { ChoiceGrid } from '../../src/ui/profile-kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

/** Eigenes Feld beim Bearbeiten: die Möglichkeiten als Text, mit Komma getrennt */
interface Draft {
  id: string;
  label: string;
  kind: OwnField['kind'];
  options: string;
  /** Die Art gibt es nur beim Anlegen: Gespeicherte Angaben passten sonst nicht mehr */
  isNew?: boolean;
}
const optionsOf = (d: Draft) => d.options.split(',').map((o) => o.trim()).filter(Boolean);
const toDraft = (f: OwnField): Draft => ({ id: f.id, label: f.label, kind: f.kind, options: (f.options ?? []).join(', ') });
const toField = (d: Draft): OwnField => ({ id: d.id, label: d.label.trim(), kind: d.kind, ...(d.kind === 'select' ? { options: optionsOf(d) } : {}) });
const invalid = (d: Draft) => d.kind === 'select' && (!optionsOf(d).length || new Set(optionsOf(d)).size < optionsOf(d).length || optionsOf(d).some((o) => o.length > 80));

/** Freie, noch nicht vergebene Kennung aus einer Beschriftung */
function freeId(label: string, taken: readonly { id: string }[]): string {
  const base = slugify(label).slice(0, 36) || 'feld';
  let id = base;
  for (let n = 2; taken.some((x) => x.id === id); n++) id = `${base}-${n}`;
  return id;
}

export default function AdminProfile() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const M = useAllTerms().member;
  const cfg = useClubConfig();
  const a = useAdminAction();
  const me = useMe();
  const { data: meRow } = useQuery<{ display_name: string }>('SELECT display_name FROM member WHERE id = ?', [me]);
  const meName = meRow[0]?.display_name ?? '';
  const wide = useAdminWide(1000);
  const draft = useDraft<{ list: Discipline[]; fields: ProfileField[]; own: Draft[] }>({
    list: cfg.profile?.disciplines ?? [],
    fields: cfg.profile?.fields ?? [...DEFAULT_PROFILE_FIELDS],
    own: ownFieldsOf(cfg).map(toDraft),
  });
  const { list, fields, own } = draft.value;
  const setList = (v: Discipline[]) => draft.set((d) => ({ ...d, list: v }));
  const setFields = (v: ProfileField[]) => draft.set((d) => ({ ...d, fields: v }));
  const setOwn = (v: Draft[]) => draft.set((d) => ({ ...d, own: v }));
  const [label, setLabel] = useState('');
  const [ownLabel, setOwnLabel] = useState('');
  const [adding, setAdding] = useState<'sport' | 'own' | null>(null);
  // Sportarten stehen als kurze Liste da; ein Feld bekommt nur, was gerade umbenannt wird
  const [renaming, setRenaming] = useState<string | null>(null);

  const add = () => {
    const l = label.trim();
    if (!l) return;
    let id = slugify(l);
    for (let n = 2; list.some((d) => d.id === id); n++) id = `${slugify(l)}-${n}`;
    setList([...list, { id, label: l }]);
    setLabel('');
  };
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    const copy = [...list];
    [copy[i], copy[j]] = [copy[j], copy[i]];
    setList(copy);
  };
  const addOwn = () => {
    const l = ownLabel.trim();
    if (!l) return;
    // auch gelöschte, noch gespeicherte Felder nicht wiederverwenden: Ihre Angaben gehören zu einem anderen Feld
    setOwn([...own, { id: freeId(l, [...own, ...ownFieldsOf(cfg)]), label: l, kind: 'text', options: '', isNew: true }]);
    setOwnLabel('');
  };
  const edit = (i: number, change: Partial<Draft>) => setOwn(own.map((x, j) => (j === i ? { ...x, ...change } : x)));
  const save = async () => {
    const items = own.map(toField);
    const same = JSON.stringify(items) === JSON.stringify(ownFieldsOf(cfg).map((f) => toField(toDraft(f))));
    if (!same && !(await a.save('profile_fields', { items }, tr('admin.saved')))) return;
    if (!(await a.save('profile', { disciplines: list, ...(DEFAULT_PROFILE_FIELDS.join() === fields.join() ? {} : { fields }) }, tr('admin.saved')))) return;
    draft.reset();
    setRenaming(null);
  };

  const panel = { borderRadius: CARD_RADIUS, overflow: 'hidden', backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider } as const;
  const toggleField = (f: ProfileField) => setFields(fields.includes(f) ? fields.filter((x) => x !== f) : PROFILE_FIELDS.filter((x) => x === f || fields.includes(x)));
  // „Disziplinen“ zeigt die App nur mit Sportarten; die Vorschau folgt dem
  const shown = fields.filter((f) => f !== 'disciplines' || list.length > 0);

  const sticky = (Platform.OS === 'web' && wide ? { position: 'sticky', top: 16 } : {}) as ViewStyle;

  return (
    <AdminPage testID="admin-profile" title={tr('admin.home.profile')} subtitle={tr('admin.profile.subtitle', { members: M.other })} action={a}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}>
        <View style={{ flexGrow: 3, flexShrink: 1, flexBasis: 380, minWidth: 0, gap: 24 }}>
          <Section title={tr('admin.profile.fields')} testID="profile-fields">
            <View style={{ gap: 12 }}>
              <View style={panel}>
                {PROFILE_FIELDS.map((f, i) => (
                  <View key={f} style={i > 0 ? { borderTopWidth: 1, borderTopColor: t.divider } : undefined}>
                    <SwitchRow testID={`field-${f}`} label={tr(`admin.profileField.${f}`)} help={f === 'address' ? tr('admin.profile.addressHelp') : undefined} value={fields.includes(f)} onChange={() => toggleField(f)} />
                  </View>
                ))}
              </View>
              <Hint>{tr('admin.profile.disciplinesHint')}</Hint>
              <Hint testID="fields-keep-data">{tr('admin.profile.keep')}</Hint>
              {cfg.profile?.fields?.includes('address') && !fields.includes('address') ? <Hint testID="field-address-off">{tr('admin.profile.addressOff')}</Hint> : null}
            </View>
          </Section>

          <Section title={tr('admin.profile.sports')} testID="disciplines">
            <View style={{ gap: 12 }}>
              {list.length ? (
                <View style={panel}>
                  {list.map((d, i) => (
                    <View key={d.id} testID={`discipline-${d.id}`} style={{ flexDirection: 'row', alignItems: renaming === d.id ? 'flex-end' : 'center', gap: 4, paddingVertical: 4, paddingLeft: 14, paddingRight: 6, borderTopWidth: i > 0 ? 1 : 0, borderTopColor: t.divider }}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        {renaming === d.id ? <TextField testID={`discipline-label-${d.id}`} autoFocus onSubmitEditing={() => d.label.trim() && setRenaming(null)} label={tr('admin.profile.sportN', { n: i + 1 })} value={d.label} onChangeText={(v) => setList(list.map((x, j) => (j === i ? { ...x, label: v } : x)))} maxLength={80} /> : <Text style={{ fontSize: FS.md, color: t.text }}>{d.label}</Text>}
                      </View>
                      {renaming === d.id ? null : <IconButton testID={`discipline-rename-${d.id}`} icon={Pencil} label={tr('admin.profile.renameNamed', { name: d.label })} onPress={() => setRenaming(d.id)} />}
                      <View style={{ transform: [{ rotate: '180deg' }], opacity: i === 0 ? 0.4 : 1 }}>
                        <IconButton icon={ChevronDown} label={tr('admin.up', { name: d.label })} onPress={() => move(i, -1)} />
                      </View>
                      <View style={{ opacity: i === list.length - 1 ? 0.4 : 1 }}>
                        <IconButton icon={ChevronDown} label={tr('admin.down', { name: d.label })} onPress={() => move(i, 1)} />
                      </View>
                      <IconButton testID={`discipline-remove-${d.id}`} icon={X} label={tr('admin.profile.removeNamed', { name: d.label })} onPress={() => setList(list.filter((_, j) => j !== i))} />
                    </View>
                  ))}
                </View>
              ) : null}
              <AddPanel testID="discipline-open" label={tr('admin.profile.addSport')} open={adding === 'sport'} onOpen={(v) => setAdding(v ? 'sport' : null)}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                  <View style={{ flexGrow: 1, flexBasis: 200 }}>
                    <TextField testID="discipline-new" label={tr('admin.profile.new')} value={label} onChangeText={setLabel} onSubmitEditing={add} maxLength={80} placeholder={tr('admin.profile.placeholder')} />
                  </View>
                  <Button testID="discipline-add" kind="secondary" label={tr('admin.add')} disabled={!label.trim() || list.length >= 40} onPress={add} />
                </View>
              </AddPanel>
              <Hint>{tr('admin.profile.keepSport', { members: M.other })}</Hint>
            </View>
          </Section>

          <Section title={tr('admin.profile.own')} testID="own-fields">
            <View style={{ gap: 12 }}>
              <Hint>{tr('admin.profile.ownHint')}</Hint>
              {own.map((f, i) => (
                <View key={f.id} testID={`own-${f.id}`} style={[panel, { padding: 12, gap: 10 }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 4 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <TextField testID={`own-label-${f.id}`} label={tr('admin.profile.ownN', { n: i + 1 })} value={f.label} onChangeText={(v) => edit(i, { label: v })} maxLength={80} />
                    </View>
                    <IconButton testID={`own-remove-${f.id}`} icon={X} label={tr('admin.profile.removeNamed', { name: f.label })} onPress={() => setOwn(own.filter((_, j) => j !== i))} />
                  </View>
                  {f.isNew ? (
                    <ChoiceGrid label={tr('admin.profile.ownKind')} value={f.kind} onChange={(kind) => edit(i, { kind })} options={(['text', 'select', 'date'] as const).map((k) => ({ key: k, label: tr(`admin.profile.ownKinds.${k}`), testID: `own-kind-${f.id}-${k}` }))} />
                  ) : (
                    <Hint>{`${tr('admin.profile.ownKind')}: ${tr(`admin.profile.ownKinds.${f.kind}`)}`}</Hint>
                  )}
                  {f.kind === 'select' ? (
                    <TextField testID={`own-options-${f.id}`} label={tr('admin.profile.ownOptions')} value={f.options} onChangeText={(options) => edit(i, { options })} placeholder={tr('admin.profile.ownOptionsPlaceholder')} maxLength={2000} error={f.options && invalid(f) ? tr('admin.profile.ownNeedsOptions') : null} />
                  ) : null}
                </View>
              ))}
              <AddPanel testID="own-open" label={tr('admin.profile.addOwn')} open={adding === 'own'} onOpen={(v) => setAdding(v ? 'own' : null)}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                  <View style={{ flexGrow: 1, flexBasis: 200 }}>
                    <TextField testID="own-new" label={tr('admin.profile.ownNew')} value={ownLabel} onChangeText={setOwnLabel} onSubmitEditing={addOwn} maxLength={80} placeholder={tr('admin.profile.ownPlaceholder')} />
                  </View>
                  <Button testID="own-add" kind="secondary" label={tr('admin.add')} disabled={!ownLabel.trim() || own.length >= 20} onPress={addOwn} />
                </View>
              </AddPanel>
              {ownFieldsOf(cfg).some((f) => !own.some((x) => x.id === f.id)) ? <Hint testID="own-removed">{tr('admin.profile.ownRemove')}</Hint> : null}
            </View>
          </Section>
        </View>

        <View style={[{ flexGrow: 2, flexShrink: 1, flexBasis: 300, minWidth: 0 }, sticky]}>
          <Section title={tr('admin.profile.preview')} testID="profile-preview">
            <View style={{ gap: 10, padding: 16, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Avatar id={me} name={meName} size={44} />
                <Text style={{ flex: 1, fontSize: FS.lg, fontWeight: '700', color: t.text }}>{meName}</Text>
              </View>
              {shown.length + own.length ? (
                [...shown.map((f) => ({ key: f as string, label: tr(`admin.profileField.${f}`), text: f === 'disciplines' ? list.map((d) => d.label).slice(0, 3).join(', ') : '…' })), ...own.map((f) => ({ key: `own.${f.id}`, label: f.label, text: f.kind === 'select' ? (optionsOf(f)[0] ?? '…') : '…' }))].map((f) => (
                  <View key={f.key} style={{ flexDirection: 'row', gap: 12, paddingTop: 8, borderTopWidth: 1, borderTopColor: t.divider }}>
                    <Text style={{ width: 130, fontSize: FS.sm, color: t.muted }}>{f.label}</Text>
                    <Text style={{ flex: 1, fontSize: FS.sm, color: t.faint }}>{f.text}</Text>
                  </View>
                ))
              ) : (
                <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.profile.previewEmpty')}</Text>
              )}
            </View>
          </Section>
        </View>
      </View>

      <UnsavedBar testID="profile-config-save" dirty={draft.dirty} busy={a.busy} invalid={list.some((d) => !d.label.trim()) || own.some((d) => !d.label.trim() || invalid(d))} onDiscard={() => (draft.reset(), setRenaming(null))} onSave={() => void save()} />
    </AdminPage>
  );
}
