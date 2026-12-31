/**
 * „Wer darf es nutzen?“ (Entwurf 0.9 § 2): alle oder eine Auswahl aus Vereins-Admins, Vereinsrollen, Gruppen und Personen.
 * Für Plugins und für persönliche Keys und MCP. Gespeichert und geprüft wird auf dem Server (`clubforge/access.py`).
 */
import { type Access, accessSummary, cap, type PluginManagers } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { type ReactNode, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useTerms } from '../clubs/branding';
import { useI18n } from '../i18n';
import { Hint } from './admin';
import { GroupPicker, Topic } from './admin-forms';
import { MemberPicker } from './event-form';
import { FS } from './fonts';
import { Button, Chip, Text } from './kit';
import { ChoiceGrid } from './profile-kit';
import { useTheme } from './theme';

/** Gruppen, die sich freigeben lassen; der Server lehnt private und archivierte ab */
export const Q_OPEN_GROUPS = `SELECT id, name FROM rudel WHERE kind <> 'all_members' AND archived_at IS NULL AND visibility <> 'private' ORDER BY name`;

type Row = { id: string; name: string };

/** „Nutzen dürfen es: …“; null, solange die Namen laden. */
function useAccessSummary(value: Access): string | null {
  const { t: tr, locale } = useI18n();
  const roles = useQuery<Row>('SELECT id, name FROM club_role ORDER BY sort, name');
  const groups = useQuery<Row>(Q_OPEN_GROUPS);
  const people = useQuery<Row>('SELECT id, display_name AS name FROM member WHERE id IN (SELECT value FROM json_each(?)) ORDER BY display_name', [JSON.stringify(value.member_ids)]);
  if (roles.isLoading || groups.isLoading || people.isLoading) return null;
  return tr('admin.access.summary', { names: accessSummary(value, { club_roles: roles.data, rudel_ids: groups.data, member_ids: people.data }, locale) });
}

export function AccessPicker({ value, onChange, testID }: { value: Access; onChange: (a: Access) => void; testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const roles = useQuery<Row>('SELECT id, name FROM club_role ORDER BY sort, name');
  const groups = useQuery<Row>(Q_OPEN_GROUPS);
  const summary = useAccessSummary(value);
  const hidden = groups.isLoading ? [] : value.rudel_ids.filter((id) => !groups.data.some((r) => r.id === id));
  const flip = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const label = (text: string) => <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{text}</Text>;
  return (
    <View testID={testID} style={{ gap: 12 }}>
      {/* die Auswahl bleibt stehen, falls „Alle“ ein Versehen war; der Server verwirft sie beim Speichern */}
        <ChoiceGrid
          value={value.everyone ? 'everyone' : 'selection'}
          onChange={(k) => onChange({ ...value, everyone: k === 'everyone' })}
          options={(['everyone', 'selection'] as const).map((k) => ({ key: k, label: tr(`admin.access.${k}`), testID: `${testID}-${k}` }))}
        />
      {value.everyone ? null : (
        <>
          <View style={{ gap: 6 }}>
            {label(tr('admin.structure.roles'))}
            <View style={styles.row}>
              <Chip testID={`${testID}-club-admins`} label={tr('admin.access.clubAdmins')} selected={value.club_admins} onPress={() => onChange({ ...value, club_admins: !value.club_admins })} />
              {roles.data.map((r) => (
                <Chip key={r.id} testID={`${testID}-role-${r.id}`} label={r.name} selected={value.club_roles.includes(r.id)} onPress={() => onChange({ ...value, club_roles: flip(value.club_roles, r.id) })} />
              ))}
            </View>
            <Hint>{tr('admin.access.clubAdminsHelp')}</Hint>
          </View>
          {groups.data.length || hidden.length ? (
            <View style={{ gap: 6 }}>
              {groups.data.length ? <GroupPicker testID={`${testID}-groups`} itemTestID={`${testID}-group`} label={cap(g.other)} groups={groups.data} value={value.rudel_ids} onChange={(rudel_ids) => onChange({ ...value, rudel_ids })} /> : null}
              {hidden.length ? (
                <View testID={`${testID}-groups-hidden`} style={{ gap: 8, alignItems: 'flex-start' }}>
                  <Hint>{tr('admin.access.groupsHidden', { count: hidden.length })}</Hint>
                  <Button kind="secondary" label={tr('admin.plugins.groupsHiddenRemove')} onPress={() => onChange({ ...value, rudel_ids: value.rudel_ids.filter((id) => !hidden.includes(id)) })} />
                </View>
              ) : null}
            </View>
          ) : null}
          <MemberPicker testID={`${testID}-people`} label={tr('admin.access.people')} selected={value.member_ids} onChange={(ids) => onChange({ ...value, member_ids: ids })} />
        </>
      )}
      {summary === null ? null : (
        <Text testID={`${testID}-summary`} accessibilityLiveRegion="polite" style={{ fontSize: FS.md, color: t.text }}>
          {summary}
        </Text>
      )}
    </View>
  );
}

/** Freigabe als Zeile: zu nur, wer darf; ein Tipp klappt die Auswahl auf. Zuklappen verwirft, was nicht gespeichert ist. */
export function AccessTopic({ title, help, stored, busy, onSave, testID, children }: { title: string; help?: string; stored: Access; busy: boolean; onSave: (v: Access) => Promise<boolean>; testID: string; children?: ReactNode }) {
  const { t: tr } = useI18n();
  const summary = useAccessSummary(stored);
  const [draft, setDraft] = useState(stored);
  const [open, setOpen] = useState(false);
  useEffect(() => setDraft(stored), [stored]);
  return (
    <Topic title={title} sub={open ? undefined : (summary ?? ' ')} subID={`${testID}-picker-summary`} toggleID={`${testID}-edit`} open={open} onToggle={() => (setDraft(stored), setOpen(!open))}>
      {help ? <Hint>{help}</Hint> : null}
      <AccessPicker testID={`${testID}-picker`} value={draft} onChange={setDraft} />
      <View style={styles.row}>
        <Button testID={`${testID}-save`} label={tr('common.save')} disabled={busy || draft === stored} onPress={() => void onSave(draft).then((ok) => ok && setOpen(false))} />
        {children}
      </View>
    </Topic>
  );
}

/** Wie `AccessTopic`, aber ohne eigenes „Speichern“: Die Seite speichert die Auswahl zusammen mit allem Übrigen. */
export function AccessDraft({ title, help, value, onChange, testID, children }: { title: string; help?: string; value: Access; onChange: (a: Access) => void; testID: string; children?: ReactNode }) {
  const summary = useAccessSummary(value);
  const [open, setOpen] = useState(false);
  return (
    <Topic title={title} sub={open ? undefined : (summary ?? ' ')} subID={`${testID}-picker-summary`} toggleID={`${testID}-edit`} open={open} onToggle={() => setOpen(!open)}>
      {help ? <Hint>{help}</Hint> : null}
      <AccessPicker testID={`${testID}-picker`} value={value} onChange={onChange} />
      {children ? <View style={styles.row}>{children}</View> : null}
    </Topic>
  );
}

/** Wer Plugins betreut: nur Vereinsrollen und Personen. In Gruppen nehmen auch andere Leute auf, der Server lehnt sie ab. */
export function ManagersTopic({ title, help, stored, busy, onSave, testID }: { title: string; help: string; stored: PluginManagers; busy: boolean; onSave: (v: PluginManagers) => Promise<boolean>; testID: string }) {
  const { t: tr, locale } = useI18n();
  const roles = useQuery<Row>('SELECT id, name FROM club_role ORDER BY sort, name');
  const people = useQuery<Row>('SELECT id, display_name AS name FROM member WHERE id IN (SELECT value FROM json_each(?)) ORDER BY display_name', [JSON.stringify(stored.member_ids)]);
  const [draft, setDraft] = useState(stored);
  const [open, setOpen] = useState(false);
  useEffect(() => setDraft(stored), [stored]);
  const nobody = !stored.club_roles.length && !stored.member_ids.length;
  const names = accessSummary({ everyone: false, club_admins: false, rudel_ids: [], ...stored }, { club_roles: roles.data, rudel_ids: [], member_ids: people.data }, locale);
  const summary = nobody ? tr('admin.plugins.managersNobody') : roles.isLoading || people.isLoading ? ' ' : tr('admin.access.manageSummary', { names });
  const flip = (id: string) => setDraft({ ...draft, club_roles: draft.club_roles.includes(id) ? draft.club_roles.filter((x) => x !== id) : [...draft.club_roles, id] });
  return (
    <Topic testID={testID} title={title} sub={open ? undefined : summary} open={open} onToggle={() => (setDraft(stored), setOpen(!open))}>
      <Hint>{help}</Hint>
      {roles.data.length ? (
        <View style={styles.row}>
          {roles.data.map((r) => (
            <Chip key={r.id} testID={`${testID}-role-${r.id}`} label={r.name} selected={draft.club_roles.includes(r.id)} onPress={() => flip(r.id)} />
          ))}
        </View>
      ) : null}
      <MemberPicker testID={`${testID}-people`} label={tr('admin.access.people')} selected={draft.member_ids} onChange={(member_ids) => setDraft({ ...draft, member_ids })} />
      <View style={styles.row}>
        <Button testID={`${testID}-save`} label={tr('common.save')} disabled={busy || draft === stored} onPress={() => void onSave(draft).then((ok) => ok && setOpen(false))} />
      </View>
    </Topic>
  );
}

const styles = StyleSheet.create({ row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } });
