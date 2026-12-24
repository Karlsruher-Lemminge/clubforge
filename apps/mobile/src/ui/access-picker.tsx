/**
 * „Wer darf es nutzen?“ (Entwurf 0.9 § 2): alle oder eine Auswahl aus Vereins-Admins, Vereinsrollen, Gruppen und Personen.
 * Für Plugins und für persönliche Keys und MCP. Gespeichert und geprüft wird auf dem Server (`clubforge/access.py`).
 */
import { type Access, accessSummary } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { StyleSheet, View } from 'react-native';

import { useTerms } from '../clubs/branding';
import { useI18n } from '../i18n';
import { Hint } from './admin';
import { MemberPicker } from './event-form';
import { FS } from './fonts';
import { Button, Chip, Text } from './kit';
import { useTheme } from './theme';

/** Gruppen, die sich freigeben lassen; der Server lehnt private und archivierte ab */
export const Q_OPEN_GROUPS = `SELECT id, name FROM rudel WHERE kind <> 'all_members' AND archived_at IS NULL AND visibility <> 'private' ORDER BY name`;

type Row = { id: string; name: string };

/** `closed` zeigt nur die Zusammenfassung, für Seiten mit mehreren Freigaben. */
export function AccessPicker({ value, onChange, testID, closed }: { value: Access; onChange: (a: Access) => void; testID: string; closed?: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const roles = useQuery<Row>('SELECT id, name FROM club_role ORDER BY name');
  const groups = useQuery<Row>(Q_OPEN_GROUPS);
  const people = useQuery<Row>('SELECT id, display_name AS name FROM member WHERE id IN (SELECT value FROM json_each(?)) ORDER BY display_name', [JSON.stringify(value.member_ids)]);
  const loading = roles.isLoading || groups.isLoading || people.isLoading;
  const hidden = groups.isLoading ? [] : value.rudel_ids.filter((id) => !groups.data.some((r) => r.id === id));
  const flip = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const label = (text: string) => <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{text}</Text>;
  return (
    <View testID={testID} style={{ gap: 12 }}>
      {closed ? null : (
        <View style={styles.row}>
          {/* die Auswahl bleibt stehen, falls „Alle“ ein Versehen war; der Server verwirft sie beim Speichern */}
          <Chip testID={`${testID}-everyone`} label={tr('admin.access.everyone')} selected={value.everyone} onPress={() => onChange({ ...value, everyone: true })} />
          <Chip testID={`${testID}-selection`} label={tr('admin.access.selection')} selected={!value.everyone} onPress={() => onChange({ ...value, everyone: false })} />
        </View>
      )}
      {closed || value.everyone ? null : (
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
              {label(g.other)}
              <View style={styles.row}>
                {groups.data.map((r) => (
                  <Chip key={r.id} testID={`${testID}-group-${r.id}`} label={r.name} selected={value.rudel_ids.includes(r.id)} onPress={() => onChange({ ...value, rudel_ids: flip(value.rudel_ids, r.id) })} />
                ))}
              </View>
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
      {loading ? null : (
        <Text testID={`${testID}-summary`} accessibilityLiveRegion="polite" style={{ fontSize: FS.md, color: t.text }}>
          {tr('admin.access.summary', { names: accessSummary(value, { club_roles: roles.data, rudel_ids: groups.data, member_ids: people.data }, locale) })}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({ row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } });
