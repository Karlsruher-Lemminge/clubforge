/**
 * Verwaltung › Profil und Sportarten (SPEC-plattform § 4.2): welche Profilfelder der Verein anbietet und welche
 * Sportarten bzw. Disziplinen zur Auswahl stehen. Gespeicherte Angaben bleiben, auch wenn ein Feld wegfällt.
 */
import { type Discipline, PROFILE_FIELDS, type ProfileField, slugify } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { AdminPage, Hint, SaveBar, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { ChevronDown, X } from '../../src/ui/icons';
import { Avatar, Button, IconButton, Section, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

export default function AdminProfile() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const M = useAllTerms().member;
  const cfg = useClubConfig();
  const a = useAdminAction();
  const me = useMe();
  const { data: meRow } = useQuery<{ display_name: string }>('SELECT display_name FROM member WHERE id = ?', [me]);
  const meName = meRow[0]?.display_name ?? '';
  const [list, setList] = useState<Discipline[]>([]);
  const [fields, setFields] = useState<ProfileField[]>([...PROFILE_FIELDS]);
  const [label, setLabel] = useState('');
  useEffect(() => {
    setList(cfg.profile?.disciplines ?? []);
    setFields(cfg.profile?.fields ?? [...PROFILE_FIELDS]);
  }, [cfg.profile]);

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
  const save = () => void a.save('profile', { disciplines: list, ...(fields.length === PROFILE_FIELDS.length ? {} : { fields }) }, tr('admin.saved'));

  const panel = { borderRadius: CARD_RADIUS, overflow: 'hidden', backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider } as const;
  const toggleField = (f: ProfileField) => setFields(fields.includes(f) ? fields.filter((x) => x !== f) : PROFILE_FIELDS.filter((x) => x === f || fields.includes(x)));
  // „Disziplinen“ zeigt die App nur mit Sportarten; die Vorschau folgt dem
  const shown = fields.filter((f) => f !== 'disciplines' || list.length > 0);

  return (
    <AdminPage testID="admin-profile" title={tr('admin.home.profile')} subtitle={tr('admin.profile.subtitle', { members: M.other })} action={a}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24, alignItems: 'flex-start' }}>
        <View style={{ flexGrow: 1, flexBasis: 340, minWidth: 0 }}>
          <Section title={tr('admin.profile.fields')} testID="profile-fields">
            <View style={{ gap: 12 }}>
              <View style={panel}>
                {PROFILE_FIELDS.map((f, i) => (
                  <View key={f} style={i > 0 ? { borderTopWidth: 1, borderTopColor: t.divider } : undefined}>
                    <SwitchRow testID={`field-${f}`} label={tr(`admin.profileField.${f}`)} value={fields.includes(f)} onChange={() => toggleField(f)} />
                  </View>
                ))}
              </View>
              <Hint>{tr('admin.profile.disciplinesHint')}</Hint>
              <Hint testID="fields-keep-data">{tr('admin.profile.keep')}</Hint>
            </View>
          </Section>
        </View>

        <View style={{ flexGrow: 1, flexBasis: 340, minWidth: 0, gap: 24 }}>
          <Section title={tr('admin.profile.sports')} testID="disciplines">
            <View style={{ gap: 12 }}>
              {list.length ? (
                <View style={panel}>
                  {list.map((d, i) => (
                    <View key={d.id} testID={`discipline-${d.id}`} style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 4, paddingVertical: 8, paddingHorizontal: 12, borderTopWidth: i > 0 ? 1 : 0, borderTopColor: t.divider }}>
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <TextField label={tr('admin.profile.sportN', { n: i + 1 })} value={d.label} onChangeText={(v) => setList(list.map((x, j) => (j === i ? { ...x, label: v } : x)))} maxLength={80} />
                      </View>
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
              <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                <View style={{ flexGrow: 1, flexBasis: 200 }}>
                  <TextField testID="discipline-new" label={tr('admin.profile.new')} value={label} onChangeText={setLabel} onSubmitEditing={add} maxLength={80} placeholder={tr('admin.profile.placeholder')} />
                </View>
                <Button testID="discipline-add" kind="secondary" label={tr('admin.add')} disabled={!label.trim() || list.length >= 40} onPress={add} />
              </View>
              <Hint>{tr('admin.profile.keepSport', { members: M.other })}</Hint>
            </View>
          </Section>

          <Section title={tr('admin.profile.preview')} testID="profile-preview">
            <View style={{ gap: 10, padding: 16, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.divider }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Avatar id={me} name={meName} size={44} />
                <Text style={{ flex: 1, fontSize: FS.lg, fontWeight: '700', color: t.text }}>{meName}</Text>
              </View>
              {shown.length ? (
                shown.map((f) => (
                  <View key={f} style={{ flexDirection: 'row', gap: 12, paddingTop: 8, borderTopWidth: 1, borderTopColor: t.divider }}>
                    <Text style={{ width: 130, fontSize: FS.sm, color: t.muted }}>{tr(`admin.profileField.${f}`)}</Text>
                    <Text style={{ flex: 1, fontSize: FS.sm, color: t.faint }}>{f === 'disciplines' ? list.map((d) => d.label).slice(0, 3).join(', ') : '…'}</Text>
                  </View>
                ))
              ) : (
                <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.profile.previewEmpty')}</Text>
              )}
            </View>
          </Section>
        </View>
      </View>

      <SaveBar note={tr('admin.profile.saveNote')}>
        <Button testID="profile-config-save" label={tr('common.save')} disabled={a.busy || list.some((d) => !d.label.trim())} onPress={save} />
      </SaveBar>
    </AdminPage>
  );
}
