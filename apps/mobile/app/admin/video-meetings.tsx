/** Verwaltung › Videotreffen (Server `meet.py`): ein Google-Konto des Vereins verbinden, damit „Google Meet erstellen“ im Formular steht. */
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { GoogleAccountResult, GoogleAccountSection, type GoogleAccountStatus } from '../../src/ui/google-account';
import { Button, Card, Section, Skeleton, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

interface MeetStatus extends GoogleAccountStatus {
  cohost_errors?: { name: string; email: string; error: string }[];
}

const ERRORS = ['invalid_state', 'meet_denied', 'meet_scope_missing', 'meet_refused', 'forbidden', 'meet_unreachable'];

export default function MeetAdmin() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const event = useAllTerms().event.one;
  const { auth } = useSession();
  const a = useAdminAction();
  const { wrap } = a;
  const [s, setS] = useState<MeetStatus | null>(null);

  const load = useCallback(async () => setS(await wrap(() => auth.apiGet<MeetStatus>('/api/v1/admin/meet'))), [auth, wrap]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <AdminPage testID="admin-meet" title={tr('admin.home.meet')} subtitle={tr('admin.home.meetSub', { event })} action={a}>
      <View style={{ gap: 22, maxWidth: 760 }}>
        <Hint>{tr('admin.meet.intro', { event })}</Hint>
        <GoogleAccountResult name="meet" connected={!!s?.connected} done={tr('admin.meet.done')} errors={Object.fromEntries(ERRORS.map((k) => [k, tr(`admin.meet.error.${k}`)]))} />
        {!s ? (
          a.error ? <Button kind="secondary" label={tr('plugins.page.reload')} onPress={() => void load()} /> : <Skeleton />
        ) : (
          <GoogleAccountSection name="meet" status={s} action={a} reload={load} disconnectConfirm={tr('admin.meet.disconnectConfirm')} webOnly={tr('admin.meet.webOnly')}>
            <Hint>{tr('admin.meet.access')}</Hint>
            <Hint>{tr('admin.meet.cohosts', { event })}</Hint>
          </GoogleAccountSection>
        )}
        {s?.cohost_errors?.length ? (
          <Section title={tr('admin.meet.cohostErrors')} testID="meet-cohost-errors">
            <Card>
              <View style={{ gap: 14 }}>
                <Hint>{tr('admin.meet.cohostErrorsHelp')}</Hint>
                {s.cohost_errors.map((e) => (
                  <View key={e.email} style={{ gap: 2 }}>
                    <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{e.name}</Text>
                    <Hint>{e.email}</Hint>
                    <Hint>{e.error}</Hint>
                  </View>
                ))}
              </View>
            </Card>
          </Section>
        ) : null}
      </View>
    </AdminPage>
  );
}
