/** Profil: eigenes Konto und Kalender-Abo (SPEC.md F-CAL-01). Das Abo braucht eine Verbindung. */
import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, Share } from 'react-native';

import { useMe, useSession } from '../src/session';
import { Avatar, Body, Button, Card, Muted, Row, Screen, Title } from '../src/ui/kit';

interface IcalToken {
  url: string;
  webcal_url: string;
  scope: { mode: 'mine' | 'all' | 'rudel'; rudel_ids: string[] };
}

export default function Profile() {
  const me = useMe();
  const { auth, logout } = useSession();
  const { data } = useQuery<{ display_name: string; avatar_color: string | null }>(
    'SELECT display_name, avatar_color FROM member WHERE id = ?',
    [me],
  );
  const [token, setToken] = useState<IcalToken | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const run = useCallback(
    (p: Promise<IcalToken | null>) =>
      p.then((t) => {
        setToken(t);
        setError(null);
      }).catch(() => setError('Kalender-Abo nicht erreichbar (offline?).')),
    [],
  );

  useEffect(() => {
    void run(auth.apiGet<IcalToken | null>('/api/v1/me/ical-token'));
  }, [auth, run]);

  const copy = async () => {
    if (!token) return;
    if (Platform.OS === 'web') await navigator.clipboard.writeText(token.url);
    else await Share.share({ message: token.url });
    setCopied(true);
  };

  return (
    <Screen testID="profile">
      <Row>
        <Avatar id={me} name={data[0]?.display_name} color={data[0]?.avatar_color} size={48} />
        <Title>{data[0]?.display_name ?? 'Profil'}</Title>
      </Row>

      <Card testID="profile-card">
        <Body style={{ fontWeight: '700' }}>Mein Profil</Body>
        <Muted>Anzeigename und optionale Angaben wie Telefon oder Strava. Du entscheidest pro Feld, wer es sieht.</Muted>
        <Button testID="profile-edit-open" label="Profil bearbeiten" onPress={() => router.push('/profil/bearbeiten')} />
      </Card>

      <Card testID="profile-notifications">
        <Body style={{ fontWeight: '700' }}>Benachrichtigungen</Body>
        <Muted>Push, Mail und Glocke pro Ereignis sowie deine Ruhezeit.</Muted>
        <Button testID="profile-notifications-open" label="Benachrichtigungen einstellen" onPress={() => router.push('/profil/benachrichtigungen')} />
      </Card>

      <Card testID="ical">
        <Body style={{ fontWeight: '700' }}>Kalender-Abo</Body>
        <Muted>
          Deine Termine in Apple, Google oder Outlook Kalender. Der Link ist geheim – wer ihn kennt, sieht diese Termine.
        </Muted>
        {error ? <Muted>{error}</Muted> : null}
        {!token ? (
          <Button testID="ical-create" label="Kalender-Abo einrichten" onPress={() => void run(auth.apiSend('POST', '/api/v1/me/ical-token'))} />
        ) : (
          <>
            <Row style={{ flexWrap: 'wrap' }}>
              <Button
                kind="toggle"
                testID="ical-mode-mine"
                label="Nur meine Zusagen"
                active={token.scope.mode === 'mine'}
                onPress={() => void run(auth.apiSend('PATCH', '/api/v1/me/ical-token', { mode: 'mine', rudel_ids: [] }))}
              />
              <Button
                kind="toggle"
                testID="ical-mode-all"
                label="Alle meine Termine"
                active={token.scope.mode === 'all'}
                onPress={() => void run(auth.apiSend('PATCH', '/api/v1/me/ical-token', { mode: 'all', rudel_ids: [] }))}
              />
            </Row>
            <Muted testID="ical-url" style={{ fontSize: 12 }}>
              {token.url}
            </Muted>
            <Row style={{ flexWrap: 'wrap' }}>
              <Button kind="secondary" label="In Apple Kalender öffnen" onPress={() => void Linking.openURL(token.webcal_url)} />
              <Button
                kind="secondary"
                label="Zu Google Kalender hinzufügen"
                onPress={() => void Linking.openURL(`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(token.webcal_url)}`)}
              />
              <Button kind="secondary" testID="ical-copy" label={copied ? 'Kopiert' : 'Link kopieren'} onPress={() => void copy()} />
            </Row>
            <Button
              kind="secondary"
              testID="ical-rotate"
              label="Neuen Link erzeugen (alter wird ungültig)"
              onPress={() => void run(auth.apiSend('POST', '/api/v1/me/ical-token'))}
            />
          </>
        )}
      </Card>

      <Button kind="secondary" testID="profile-logout" label="Abmelden" onPress={() => void logout()} />
    </Screen>
  );
}
