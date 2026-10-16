/** Profil: eigenes Konto und Kalender-Abo (SPEC.md F-CAL-01). Das Abo braucht eine Verbindung. */
import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Platform, Share, View } from 'react-native';

import { useAllTerms, useModule } from '../src/club-config';
import { useBranding } from '../src/clubs/branding';
import { useClubs } from '../src/clubs/context';
import { useIsClubAdmin } from '../src/data';
import { useMe, useSession } from '../src/session';
import { FAMILY, FS } from '../src/ui/fonts';
import { ClubLinks } from '../src/ui/club-links';
import { ExtMenu } from '../src/ui/extensions';
import { Bell, CalendarDays, Download, Flag, Info, Pencil, Plug, Settings, Shield, Smartphone, Trash2, Users, Wrench } from '../src/ui/icons';
import { Avatar, Button, Group, ListRow, Screen, Section, Segmented, Text } from '../src/ui/kit';
import { useTheme } from '../src/ui/theme';

interface IcalToken {
  url: string;
  webcal_url: string;
  scope: { mode: 'mine' | 'all' | 'rudel'; rudel_ids: string[] };
}

export default function Profile() {
  const t = useTheme();
  const { event: E, member: M } = useAllTerms();
  const admin = useIsClubAdmin();
  const ical = useModule('ical');
  const integrations = useModule('integrations');
  const gcal = useModule('gcal');
  const me = useMe();
  const { auth, logout, removeClub } = useSession();
  const { multi, active } = useClubs();
  const privacyUrl = active?.manifest?.legal?.privacy ?? null;
  const brand = useBranding();
  const { data } = useQuery<{ display_name: string; avatar_color: string | null }>(
    'SELECT display_name, avatar_color FROM member WHERE id = ?',
    [me],
  );
  const [token, setToken] = useState<IcalToken | null>(null);
  // Erst nach der ersten Antwort „einrichten“ anbieten, sonst würde ein Tippen einen vorhandenen Link erneuern
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const run = useCallback(
    (p: Promise<IcalToken | null>) =>
      p.then((t) => {
        setToken(t);
        setError(null);
      }).catch(() => setError('Kalender-Abo nicht erreichbar (offline?).')).finally(() => setLoaded(true)),
    [],
  );

  useEffect(() => {
    if (ical) void run(auth.apiGet<IcalToken | null>('/api/v1/me/ical-token'));
  }, [auth, run, ical]);

  const copy = async () => {
    if (!token) return;
    if (Platform.OS === 'web') await navigator.clipboard.writeText(token.url);
    else await Share.share({ message: token.url });
    setCopied(true);
  };
  const setMode = (mode: 'mine' | 'all') => void run(auth.apiSend('PATCH', '/api/v1/me/ical-token', { mode, rudel_ids: [] }));

  return (
    <Screen testID="profile">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64 }}>
        <Avatar id={me} name={data[0]?.display_name} color={data[0]?.avatar_color} size={56} />
        <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, color: t.text, flex: 1 }}>
          {data[0]?.display_name ?? 'Profil'}
        </Text>
      </View>

      <View style={{ maxWidth: 720, gap: 20 }}>
        <Group testID="profile-card">
          <ListRow
            testID="profile-edit-open"
            icon={Pencil}
            title="Profil bearbeiten"
            subtitle="Anzeigename und Angaben wie Telefon oder Strava. Du entscheidest pro Feld, wer es sieht."
            onPress={() => router.push('/profil/bearbeiten')}
          />
        </Group>

        <Group testID="profile-notifications">
          <ListRow
            testID="profile-notifications-open"
            icon={Bell}
            title="Benachrichtigungen einstellen"
            subtitle="Push, Mail und Glocke pro Ereignis sowie deine Ruhezeit."
            onPress={() => router.push('/profil/benachrichtigungen')}
          />
          <ListRow
            testID="profile-devices-open"
            icon={Smartphone}
            title="Geräte und Push"
            subtitle="Push in diesem Browser einschalten und deine Geräte verwalten."
            onPress={() => router.push('/profil/geraete')}
          />
        </Group>

        {/* F-CHAT-08 AK10: Verhaltensregeln und Kontakt jederzeit erreichbar; eigene Meldungen mit Stand (AK7) */}
        <Group testID="profile-help">
          <ListRow
            testID="profile-rules-open"
            icon={Info}
            title="Hilfe & Regeln"
            subtitle="Verhaltensregeln des Vereins und Kontakt für Meldungen."
            onPress={() => router.push('/profil/regeln' as never)}
          />
          <ListRow
            testID="profile-reports-open"
            icon={Flag}
            title="Meine Meldungen"
            subtitle="Was du gemeldet hast und was daraus geworden ist."
            onPress={() => router.push('/profil/meldungen' as never)}
          />
        </Group>

        {integrations ? <ExtMenu /> : null}
        <Group testID="profile-privacy">
          <ListRow
            testID="profile-export-open"
            icon={Download}
            title="Meine Daten herunterladen"
            subtitle="Alles, was die App über dich gespeichert hat, als ZIP-Datei."
            onPress={() => router.push('/profil/daten')}
          />
          {privacyUrl ? (
            <ListRow
              testID="profile-privacy-open"
              icon={Shield}
              title="Datenschutz"
              subtitle="Welche Daten der Verein in der App verarbeitet und welche Rechte du hast."
              onPress={() => void Linking.openURL(privacyUrl)}
            />
          ) : null}
          <ListRow
            testID="profile-delete-open"
            icon={Trash2}
            title="Konto und Daten löschen"
            subtitle="Wie die Löschung über den Verein läuft; Anfrage an die Admins."
            onPress={() => router.push('/profil/konto-loeschen')}
          />
        </Group>

        <Group testID="profile-about">
          <ListRow
            testID="profile-onboarding-open"
            icon={Info}
            title="Einführung erneut ansehen"
            subtitle="Anzeigename, Beitreten, Benachrichtigungen, Mail-Zusammenfassung und Kalender in wenigen Schritten."
            onPress={() => router.push('/willkommen' as never)}
          />
          <ListRow
            testID="profile-about-open"
            icon={Info}
            title="Über die App"
            subtitle="Version, Server, Lizenz und Quelltext."
            onPress={() => router.push('/profil/ueber')}
          />
        </Group>

        {admin ? (
          <Group testID="profile-admin">
            <ListRow
              testID="profile-admin-open"
              icon={Settings}
              title="Verwaltung"
              subtitle={`Nur für Vereins-Admins: Verein einstellen, Module, ${M.other}, Rollen und Orte.`}
              onPress={() => router.push('/admin' as never)}
            />
            <ListRow
              testID="profile-admin-maintenance"
              icon={Wrench}
              title="Wartung und Hinweise"
              subtitle="Nur für Vereins-Admins: Wartungsfenster ankündigen und Hinweise für alle setzen."
              onPress={() => router.push('/admin/wartung')}
            />
            <ListRow
              testID="profile-admin-reports-open"
              icon={Flag}
              title="Meldungen prüfen"
              subtitle="Warteschlange aller Meldungen und Verhaltensregeln pflegen."
              onPress={() => router.push('/admin/meldungen' as never)}
            />
            <ListRow
              testID="profile-admin-member-source"
              icon={Users}
              title="Mitgliederquelle"
              subtitle="Abgleich mit easyVerein oder CSV, Probelauf, Bericht und Konflikte."
              onPress={() => router.push('/admin/mitgliederquelle')}
            />
            {integrations ? (
              <ListRow
                testID="profile-admin-integrations"
                icon={Plug}
                title="Integrationen"
                subtitle="Dienstkonten, Tokens und Webhooks für externe Werkzeuge."
                onPress={() => router.push('/admin/integrationen' as never)}
              />
            ) : null}
            <ListRow
              testID="profile-admin-deletion-requests"
              icon={Trash2}
              title="Löschanfragen"
              subtitle={`Anfragen „Konto und Daten löschen“ der ${M.other}.`}
              onPress={() => router.push('/admin/loeschanfragen')}
            />
            {gcal ? (
              <ListRow
                testID="profile-admin-gcal"
                icon={CalendarDays}
                title="Google-Kalender"
                subtitle={`${E.other} automatisch in die Google-Kalender des Vereins übertragen.`}
                onPress={() => router.push('/admin/google-kalender' as never)}
              />
            ) : null}
          </Group>
        ) : null}

        <ClubLinks variant="profile" />

        {ical ? (
          <Section title="Kalender-Abo" testID="ical">
            <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
              Deine {E.other} in Apple, Google oder Outlook Kalender. Der Link ist geheim: Wer ihn kennt, sieht diese {E.other}.
            </Text>
            {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
            {!loaded ? null : !token ? (
              <Button testID="ical-create" label="Kalender-Abo einrichten" onPress={() => void run(auth.apiSend('POST', '/api/v1/me/ical-token'))} />
            ) : (
              <View style={{ gap: 12 }}>
                <Segmented
                  value={token.scope.mode === 'all' ? 'all' : 'mine'}
                  onChange={setMode}
                  options={[
                    { key: 'mine', label: 'Nur meine Zusagen', testID: 'ical-mode-mine' },
                    { key: 'all', label: `Alle meine ${E.other}`, testID: 'ical-mode-all' },
                  ]}
                />
                <Text testID="ical-url" selectable style={{ fontSize: FS.xs, color: t.muted }}>
                  {token.url}
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button kind="secondary" label="In Apple Kalender öffnen" onPress={() => void Linking.openURL(token.webcal_url)} />
                  <Button
                    kind="secondary"
                    label="Zu Google Kalender hinzufügen"
                    onPress={() => void Linking.openURL(`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(token.webcal_url)}`)}
                  />
                  <Button kind="secondary" testID="ical-copy" label={copied ? 'Kopiert' : 'Link kopieren'} onPress={() => void copy()} />
                </View>
                <Button kind="ghost" testID="ical-rotate" label="Neuen Link erzeugen, der alte wird ungültig" onPress={() => void run(auth.apiSend('POST', '/api/v1/me/ical-token'))} />
              </View>
            )}
          </Section>
        ) : null}

        <Button kind="secondary" testID="profile-logout" label="Abmelden" onPress={() => void logout()} />

        {multi ? (
          <Section title="Verein" testID="club-section">
            <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
              „Abmelden“ betrifft nur {brand.name}. Entfernst du den Verein, wirst du abgemeldet und die Daten dieses Vereins werden von diesem Gerät gelöscht.
            </Text>
            <Button
              kind="danger"
              testID="club-remove"
              label="Verein entfernen"
              onPress={() =>
                Alert.alert(`${brand.name} entfernen?`, 'Du wirst abgemeldet und die lokalen Daten dieses Vereins werden gelöscht. Nicht gesendete Änderungen gehen verloren.', [
                  { text: 'Abbrechen', style: 'cancel' },
                  { text: 'Entfernen', style: 'destructive', onPress: () => void removeClub() },
                ])
              }
            />
          </Section>
        ) : null}
      </View>
    </Screen>
  );
}
