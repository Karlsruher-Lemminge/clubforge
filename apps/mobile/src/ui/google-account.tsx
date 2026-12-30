/**
 * Ein Google-Konto des Vereins verbinden (Server `google_account.py`), für Videotreffen und die Ablage. Verbunden wird nur
 * im Browser, der Rückweg von Google ist an ihn gebunden.
 */
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useState } from 'react';
import { Platform, View } from 'react-native';

import { useI18n } from '../i18n';
import { useSession } from '../session';
import { type AdminAction, Hint } from './admin';
import { FS } from './fonts';
import { Button, Card, ConfirmButton, Section, Tag, Text, TextField } from './kit';
import { useTheme } from './theme';

export interface GoogleAccountStatus {
  connected: boolean;
  email: string | null;
  last_error: string | null;
  login_client: boolean;
  redirect_uri: string;
}

interface Props {
  /** `meet` oder `drive`: Adresse der API und Anfang der testIDs */
  name: 'meet' | 'drive';
  status: GoogleAccountStatus;
  action: Pick<AdminAction, 'busy' | 'wrap'>;
  reload: () => Promise<void>;
  /** Was die Verbindung darf */
  children: ReactNode;
  disconnectConfirm: string;
  webOnly: string;
}

export function GoogleAccountSection({ name, status: s, action: a, reload, children, disconnectConfirm, webOnly }: Props) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const [own, setOwn] = useState(false);
  const [id, setId] = useState('');
  const [secret, setSecret] = useState('');
  const base = `/api/v1/admin/${name}`;
  const fields = own || (!s.connected && !s.login_client);
  const text = { fontSize: FS.md, color: t.text, lineHeight: 22 };

  const connect = () =>
    a.wrap(async () => {
      const body = fields ? { client_id: id.trim(), client_secret: secret.trim() } : {};
      const { url } = await auth.apiSend<{ url: string }>('POST', `${base}/connect`, body);
      window.location.assign(url);
      return true;
    });
  const disconnect = async () => {
    if (await a.wrap(async () => (await auth.apiSend('DELETE', base), true), tr('admin.meet.disconnected'))) await reload();
    router.setParams({ connected: undefined, error: undefined });
  };

  return (
    <Section title={tr('admin.meet.state')} testID={`${name}-state`} action={<Tag label={tr(s.connected ? 'admin.meet.connected' : 'admin.meet.notConnected')} tone={s.connected ? 'chip' : 'outline'} />}>
      <Card>
        <View style={{ gap: 14 }}>
          {s.connected && s.email ? <Text testID={`${name}-email`} style={text}>{tr('admin.meet.connectedAs', { email: s.email })}</Text> : null}
          {s.last_error ? <Text testID={`${name}-last-error`} style={[text, { color: t.danger }]}>{tr('admin.meet.lastError', { error: s.last_error })}</Text> : null}
          {children}
          {Platform.OS === 'web' ? (
            <>
              <View style={{ gap: 4 }}>
                <Hint>{tr(s.login_client && !fields && !s.connected ? 'admin.meet.useLogin' : 'admin.meet.ownClient')}</Hint>
                <Text testID={`${name}-redirect`} selectable style={text}>{s.redirect_uri}</Text>
              </View>
              {fields ? (
                <>
                  <TextField testID={`${name}-client-id`} label={tr('admin.meet.clientId')} value={id} onChangeText={setId} autoCapitalize="none" autoCorrect={false} />
                  <TextField testID={`${name}-client-secret`} label={tr('admin.meet.clientSecret')} value={secret} onChangeText={setSecret} autoCapitalize="none" autoCorrect={false} secureTextEntry />
                </>
              ) : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <Button testID={`${name}-connect`} kind={s.connected ? 'secondary' : 'primary'} label={tr(s.connected ? 'admin.meet.reconnect' : 'admin.meet.connect')} disabled={a.busy || (fields && (!id.trim() || !secret.trim()))} onPress={() => void connect()} />
                {fields ? null : <Button testID={`${name}-other-client`} kind="ghost" label={tr('admin.meet.otherClient')} onPress={() => setOwn(true)} />}
                {s.connected ? <ConfirmButton testID={`${name}-disconnect`} label={tr('admin.meet.disconnect')} confirm={disconnectConfirm} disabled={a.busy} onPress={() => void disconnect()} /> : null}
              </View>
            </>
          ) : (
            <Hint>{webOnly}</Hint>
          )}
        </View>
      </Card>
    </Section>
  );
}

/** Meldung nach dem Rückweg von Google; `errors` ordnet den Codes des Servers fertige Sätze zu */
export function GoogleAccountResult({ name, connected, done, errors }: { name: 'meet' | 'drive'; connected: boolean; done: string; errors: Record<string, string> }) {
  const t = useTheme();
  const back = useLocalSearchParams<{ connected?: string; error?: string }>();
  const text = { fontSize: FS.md, lineHeight: 22 };
  if (back.error) return <Text testID={`${name}-error`} accessibilityRole="alert" style={[text, { color: t.danger }]}>{errors[back.error] ?? errors[`${name}_unreachable`]}</Text>;
  if (back.connected && connected) return <Text testID={`${name}-done`} accessibilityLiveRegion="polite" style={[text, { color: t.goingInk }]}>{done}</Text>;
  return null;
}
