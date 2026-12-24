/**
 * Verwaltung › Zugriff für Programme (Entwurf 0.9 § 4 und 6): je Recht, wer es für eigene Keys nutzen darf, und die Keys
 * der Mitglieder zum Widerrufen. Zu sehen sind Name, Person und letzte Nutzung, nie der Key. Nur online.
 */
import { type Access, mcpOn, PERSONAL_RIGHTS, type PersonalRight } from '@clubforge/core';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useIsClubAdmin } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AccessPicker } from '../../src/ui/access-picker';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { whenText } from '../../src/ui/integrations-admin';
import { Button, ConfirmButton, EmptyState, Loading, Section, SwitchRow, Text } from '../../src/ui/kit';
import { Panel } from '../../src/ui/profile-kit';
import { useTheme } from '../../src/ui/theme';

interface Overview {
  enabled: boolean;
  grants: Record<PersonalRight, Access>;
  keys: { id: string; name: string; member_id: string; member: string; last_used_at: string | null }[];
}

const BASE = '/api/v1/admin/personal-access';

export default function ProgramsAdmin() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { auth } = useSession();
  const admin = useIsClubAdmin();
  const a = useAdminAction();
  const cfg = useClubConfig();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      setData(await auth.apiGet<Overview>(BASE));
      setError(null);
    } catch (e) {
      setError(e);
    }
  }, [auth]);
  useEffect(() => {
    if (admin) void load();
  }, [admin, load]);

  const save = async (right: PersonalRight, access: Access) => {
    const stored = await a.wrap(() => auth.apiSend<Access>('PUT', `${BASE}/grants/${right}`, access), tr('personal.admin.saved'));
    if (stored) setData((d) => d && { ...d, grants: { ...d.grants, [right]: stored } });
    return !!stored;
  };
  const revoke = async (id: string) => {
    await a.wrap(() => auth.apiSend('DELETE', `${BASE}/keys/${id}`), tr('personal.admin.revoked'));
    await load();
  };

  return (
    <AdminPage testID="programs-admin" title={tr('personal.title')} subtitle={tr('personal.admin.subtitle')} action={a}>
      {error ? (
        <Text accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
          {showError(error)}
        </Text>
      ) : null}
      {!data ? (
        error ? null : <Loading />
      ) : (
        <>
          {data.enabled ? null : (
            <Panel testID="programs-admin-off" dashed>
              <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23 }}>{tr('personal.admin.off')}</Text>
              <View style={{ alignSelf: 'flex-start' }}>
                <Button label={tr('admin.toModules')} onPress={() => router.push('/admin/module' as never)} />
              </View>
            </Panel>
          )}
          <Hint>{tr('personal.admin.provider')}</Hint>
          <Section title={tr('personal.admin.mcp')} testID="programs-mcp-section">
            <SwitchRow
              testID="programs-mcp"
              label={tr('personal.admin.mcpSetting')}
              help={tr('personal.admin.mcpHelp')}
              value={mcpOn(cfg)}
              onChange={(on) => void a.save('personal_api', { mcp: on }, tr(on ? 'personal.admin.mcpOn' : 'personal.admin.mcpOff'))}
            />
          </Section>
          {PERSONAL_RIGHTS.map((r) => (
            <Grant key={r} right={r} stored={data.grants[r]} busy={a.busy} onSave={(v) => save(r, v)} />
          ))}
          <Section title={tr('personal.admin.keys')} testID="programs-admin-keys">
            {data.keys.length ? null : <EmptyState>{tr('personal.admin.none')}</EmptyState>}
            {data.keys.map((k) => (
              <View key={k.id} testID={`admin-key-${k.id}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.divider }}>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, gap: 2 }}>
                  <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{k.name}</Text>
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>
                    {k.member}
                    {' · '}
                    {k.last_used_at ? tr('personal.lastUsed', { when: whenText(k.last_used_at, tr, locale) }) : tr('personal.neverUsed')}
                  </Text>
                </View>
                <ConfirmButton testID={`admin-key-${k.id}-revoke`} label={tr('personal.revoke')} confirm={tr('personal.revokeConfirm')} disabled={a.busy} onPress={() => void revoke(k.id)} />
              </View>
            ))}
          </Section>
        </>
      )}
    </AdminPage>
  );
}

/** Ein Recht: zugeklappt nur, wer es nutzen darf. Vier offene Auswahlen wären in einem Verein mit vielen Gruppen unlesbar. */
function Grant({ right, stored, busy, onSave }: { right: PersonalRight; stored: Access; busy: boolean; onSave: (a: Access) => Promise<boolean> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const [draft, setDraft] = useState(stored);
  const [open, setOpen] = useState(false);
  useEffect(() => setDraft(stored), [stored]);
  return (
    <Section title={tr(`personal.right.${right}`)} testID={`grant-${right}`}>
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(`personal.rightHelp.${right}`, { events: terms.event.other, groups: terms.group.other })}</Text>
      <AccessPicker testID={`grant-${right}-picker`} value={draft} onChange={setDraft} closed={!open} />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {open ? (
          <>
            <Button testID={`grant-${right}-save`} label={tr('personal.admin.save')} disabled={busy || draft === stored} onPress={() => void onSave(draft).then((ok) => ok && setOpen(false))} />
            <Button kind="ghost" label={tr('common.cancel')} disabled={busy} onPress={() => (setDraft(stored), setOpen(false))} />
          </>
        ) : (
          <Button testID={`grant-${right}-edit`} kind="secondary" label={tr('personal.admin.edit')} a11yLabel={`${tr('personal.admin.edit')}: ${tr(`personal.right.${right}`)}`} onPress={() => setOpen(true)} />
        )}
      </View>
    </Section>
  );
}
