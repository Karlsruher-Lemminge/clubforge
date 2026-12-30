/**
 * Verwaltung › Videotreffen (Server `meet.py`): ein Google-Konto des Vereins verbinden, damit „Google Meet erstellen“ im
 * Formular steht. Verbunden wird nur im Browser, der Rückweg von Google ist an ihn gebunden.
 */
import { router, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Platform, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Card, ConfirmButton, Section, Skeleton, Tag, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

interface MeetStatus {
  connected: boolean;
  email: string | null;
  last_error: string | null;
  login_client: boolean;
  redirect_uri: string;
  cohost_errors?: { name: string; email: string; error: string }[];
}

const BASE = '/api/v1/admin/meet';
const ERRORS = ['invalid_state', 'meet_denied', 'meet_scope_missing', 'meet_refused', 'forbidden', 'meet_unreachable'];

export default function MeetAdmin() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const event = useAllTerms().event.one;
  const { auth } = useSession();
  const a = useAdminAction();
  const { wrap } = a;
  const back = useLocalSearchParams<{ connected?: string; error?: string }>();
  const [s, setS] = useState<MeetStatus | null>(null);
  const [own, setOwn] = useState(false);
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');

  const load = useCallback(async () => setS(await wrap(() => auth.apiGet<MeetStatus>(BASE))), [auth, wrap]);
  useEffect(() => {
    void load();
  }, [load]);

  const connect = () =>
    wrap(async () => {
      const body = own || needsClient ? { client_id: id.trim(), client_secret: secret.trim() } : {};
      const { url } = await auth.apiSend<{ url: string }>('POST', `${BASE}/connect`, body);
      window.location.assign(url);
      return true;
    });
  const disconnect = async () => {
    if (await wrap(async () => (await auth.apiSend('DELETE', BASE), true), tr('admin.meet.disconnected'))) await load();
    router.setParams({ connected: undefined, error: undefined });
  };
  const needsClient = !!s && !s.connected && !s.login_client;
  const fields = own || needsClient;
  const text = { fontSize: FS.md, color: t.text, lineHeight: 22 };

  return (
    <AdminPage testID="admin-meet" title={tr('admin.home.meet')} subtitle={tr('admin.home.meetSub', { event })} action={a}>
      <View style={{ gap: 22, maxWidth: 760 }}>
        <Hint>{tr('admin.meet.intro', { event })}</Hint>
        {back.error ? (
          <Text testID="meet-error" accessibilityRole="alert" style={[text, { color: t.danger }]}>{tr(`admin.meet.error.${ERRORS.includes(back.error) ? back.error : 'meet_unreachable'}`)}</Text>
        ) : back.connected && s?.connected ? (
          <Text testID="meet-done" accessibilityLiveRegion="polite" style={[text, { color: t.goingInk }]}>{tr('admin.meet.done')}</Text>
        ) : null}
        {!s ? (
          a.error ? <Button kind="secondary" label={tr('plugins.page.reload')} onPress={() => void load()} /> : <Skeleton />
        ) : (
          <Section title={tr('admin.meet.state')} testID="meet-state" action={<Tag label={tr(s.connected ? 'admin.meet.connected' : 'admin.meet.notConnected')} tone={s.connected ? 'chip' : 'outline'} />}>
            <Card>
              <View style={{ gap: 14 }}>
                {s.connected && s.email ? <Text testID="meet-email" style={text}>{tr('admin.meet.connectedAs', { email: s.email })}</Text> : null}
                {s.last_error ? <Text testID="meet-last-error" style={[text, { color: t.danger }]}>{tr('admin.meet.lastError', { error: s.last_error })}</Text> : null}
                <Hint>{tr('admin.meet.access')}</Hint>
                <Hint>{tr('admin.meet.cohosts', { event })}</Hint>
                {Platform.OS === 'web' ? (
                  <>
                    <View style={{ gap: 4 }}>
                      <Hint>{tr(s.login_client && !fields && !s.connected ? 'admin.meet.useLogin' : 'admin.meet.ownClient')}</Hint>
                      <Text testID="meet-redirect" selectable style={text}>{s.redirect_uri}</Text>
                    </View>
                    {fields ? (
                      <>
                        <TextField testID="meet-client-id" label={tr('admin.meet.clientId')} value={id} onChangeText={setId} autoCapitalize="none" autoCorrect={false} />
                        <TextField testID="meet-client-secret" label={tr('admin.meet.clientSecret')} value={secret} onChangeText={setSecret} autoCapitalize="none" autoCorrect={false} secureTextEntry />
                      </>
                    ) : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      <Button testID="meet-connect" kind={s.connected ? 'secondary' : 'primary'} label={tr(s.connected ? 'admin.meet.reconnect' : 'admin.meet.connect')} disabled={a.busy || (fields && (!id.trim() || !secret.trim()))} onPress={() => void connect()} />
                      {fields ? null : <Button testID="meet-other-client" kind="ghost" label={tr('admin.meet.otherClient')} onPress={() => setOwn(true)} />}
                      {s.connected ? <ConfirmButton testID="meet-disconnect" label={tr('admin.meet.disconnect')} confirm={tr('admin.meet.disconnectConfirm')} disabled={a.busy} onPress={() => void disconnect()} /> : null}
                    </View>
                  </>
                ) : (
                  <Hint>{tr('admin.meet.webOnly')}</Hint>
                )}
              </View>
            </Card>
          </Section>
        )}
        {s?.cohost_errors?.length ? (
          <Section title={tr('admin.meet.cohostErrors')} testID="meet-cohost-errors">
            <Card>
              <View style={{ gap: 14 }}>
                <Hint>{tr('admin.meet.cohostErrorsHelp')}</Hint>
                {s.cohost_errors.map((e) => (
                  <View key={e.email} style={{ gap: 2 }}>
                    <Text style={text}>{e.name}</Text>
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
