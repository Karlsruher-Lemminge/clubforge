/**
 * Vereins-Admins (F-ADM-11): was sie dürfen, wer es ist und wer unter „Hilfe zur App“ steht (F-MEM-06). Ernannt wird über
 * dasselbe Command wie unter „Mitglieder“; dort entzieht man das Recht auch.
 */
import { memberName } from '@clubforge/core';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../../src/club-config';
import { useI18n } from '../../../src/i18n';
import { useSession } from '../../../src/session';
import { AdminPage, Hint, SingleAdminWarning, useAdminAction } from '../../../src/ui/admin';
import { AddPanel, Topic } from '../../../src/ui/admin-forms';
import { FS } from '../../../src/ui/fonts';
import { Avatar, Button, Group, Section, Skeleton, Switch, Text } from '../../../src/ui/kit';
import { type ClubAdminPerson, PersonSearch } from '../../../src/ui/role-admin';
import { CARD_RADIUS, useTheme } from '../../../src/ui/theme';

export default function ClubAdmins() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const { auth } = useSession();
  const a = useAdminAction();
  const { wrap } = a;
  const [people, setPeople] = useState<ClubAdminPerson[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [chosen, setChosen] = useState<{ id: string; display_name: string } | null>(null);
  const load = useCallback(() => auth.apiGet<ClubAdminPerson[]>('/api/v1/admin/club-admins').then(setPeople), [auth]);
  useFocusEffect(useCallback(() => void wrap(load), [wrap, load]));
  const reload = () => void load().catch(() => undefined);

  // Wie der Server: Es zählt nur, wen andere auch sehen
  const last = (p: ClubAdminPerson) => p.app_help && !people?.some((x) => x.id !== p.id && x.app_help && x.listed);
  const show = (p: ClubAdminPerson, v: boolean) => {
    setPeople((l) => l && l.map((x) => (x.id === p.id ? { ...x, app_help: v } : x)));
    void a.run('member.set_app_help', { member_id: p.id, show: v }, tr('admin.saved')).then(reload);
  };
  const appoint = () =>
    chosen &&
    void a.run('member.set_club_admin', { member_id: chosen.id, admin: true }, tr('admin.roles.appointed', { name: chosen.display_name })).then((r) => {
      if (!r) return;
      setChosen(null);
      setAdding(false);
      reload();
    });

  return (
    <AdminPage testID="admin-club-admins" title={tr('admin.members.clubAdmin')} subtitle={tr('admin.roles.builtIn')} back="/admin/roles" action={a}>
      <SingleAdminWarning activeAdmins={people?.length} />
      <View style={{ gap: 4, padding: 16, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider }}>
        <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.roles.adminWhat')}</Text>
        <Text style={{ fontSize: FS.md, lineHeight: 23, color: t.muted }}>{tr('admin.roles.adminText', { members: terms.member.other, groups: terms.group.other })}</Text>
      </View>
      <Section title={tr('admin.roles.inHelp')} testID="club-admins">
        <View style={{ gap: 12 }}>
          {people ? (
            <Group>
              {people.map((p) => (
                <Topic
                  key={p.id}
                  testID={`club-admin-${p.id}`}
                  title={memberName(p).full}
                  sub={[p.roles.length ? tr('admin.roles.also', { roles: p.roles.join(', ') }) : '', p.listed ? '' : tr('admin.members.hidden')].filter(Boolean).join(', ') || undefined}
                  leading={<Avatar id={p.id} name={memberName(p).full} color={p.avatar_color} size={40} />}
                  open={false}
                  onToggle={() => undefined}
                  trailing={<Switch testID={`app-help-${p.id}`} label={tr('admin.roles.inHelpOf', { name: memberName(p).full })} value={p.app_help} disabled={a.busy || last(p)} onChange={(v) => show(p, v)} />}
                />
              ))}
            </Group>
          ) : a.error ? null : (
            <Skeleton rows={2} />
          )}
          <Hint>{tr('admin.roles.helpHint')}</Hint>
          {people ? (
            <AddPanel testID="admin-appoint" label={tr('admin.roles.appoint')} open={adding} onOpen={(v) => (setAdding(v), setChosen(null))}>
              {chosen ? (
                <View testID="admin-appoint-ask" style={{ gap: 12 }}>
                  <Text style={{ fontSize: FS.md, lineHeight: 23, color: t.text }}>{tr('admin.roles.appointAsk', { name: chosen.display_name })}</Text>
                  <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                    <Button testID="admin-appoint-yes" label={tr('admin.roles.appoint')} disabled={a.busy} onPress={() => void appoint()} />
                    <Button testID="admin-appoint-other" kind="ghost" label={tr('admin.roles.other')} onPress={() => setChosen(null)} />
                  </View>
                </View>
              ) : (
                <PersonSearch testID="admin-appoint-search" skip={people.map((p) => p.id)} onPick={setChosen} />
              )}
            </AddPanel>
          ) : null}
          <View style={{ alignItems: 'flex-start', gap: 4 }}>
            <Hint>{tr('admin.roles.revoke', { members: terms.member.other })}</Hint>
            <Button kind="ghost" label={tr('admin.nav.allMembers', { members: terms.member.other })} onPress={() => router.push('/admin/mitglieder')} />
          </View>
        </View>
      </Section>
    </AdminPage>
  );
}
