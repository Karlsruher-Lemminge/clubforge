/** Profil: eigenes Konto und Kalender-Abo (SPEC.md F-CAL-01). Das Abo braucht eine Verbindung. */
import { fmtTerms } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Platform, Share, View } from 'react-native';

import { useAllTerms, useModule } from '../src/club-config';
import { useBranding } from '../src/clubs/branding';
import { useClubs } from '../src/clubs/context';
import { useIsClubAdmin } from '../src/data';
import { useI18n } from '../src/i18n';
import { useMe, useSession } from '../src/session';
import { ClubLinks } from '../src/ui/club-links';
import { ExtMenu } from '../src/ui/extensions';
import { FAMILY, FS } from '../src/ui/fonts';
import { Bell, CalendarDays, Download, Flag, Info, Pencil, Plug, Settings, Shield, Smartphone, Trash2, Users, Wrench } from '../src/ui/icons';
import { Avatar, Button, Group, ListRow, Screen, Section, Segmented, Text } from '../src/ui/kit';
import { LanguageSwitch } from '../src/ui/language';
import { useTheme } from '../src/ui/theme';

interface IcalToken {
  url: string;
  webcal_url: string;
  scope: { mode: 'mine' | 'all' | 'rudel'; rudel_ids: string[] };
}

export default function Profile() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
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
  // Boolesch, damit der Abruf nicht an der Sprache hängt und der Satz beim Umschalten neu entsteht
  const [unreachable, setUnreachable] = useState(false);
  const [copied, setCopied] = useState(false);

  const run = useCallback(
    (p: Promise<IcalToken | null>) =>
      p.then((next) => {
        setToken(next);
        setUnreachable(false);
      }).catch(() => setUnreachable(true)).finally(() => setLoaded(true)),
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
  const remove = () =>
    Alert.alert(tr('profile.club.removeTitle', { name: brand.name }), tr('profile.club.removeBody'), [
      { text: tr('common.cancel'), style: 'cancel' },
      { text: tr('profile.remove'), style: 'destructive', onPress: () => void removeClub() },
    ]);

  return (
    <Screen testID="profile">
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64 }}>
        <Avatar id={me} name={data[0]?.display_name} color={data[0]?.avatar_color} size={56} />
        <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, color: t.text, flex: 1 }}>
          {data[0]?.display_name ?? tr('nav.profile')}
        </Text>
      </View>

      <View style={{ maxWidth: 720, gap: 20 }}>
        <Group testID="profile-card">
          <ListRow
            testID="profile-edit-open"
            icon={Pencil}
            title={tr('profile.editOpen')}
            subtitle={tr('profile.editOpenHint')}
            onPress={() => router.push('/profil/bearbeiten')}
          />
        </Group>

        {/* Sprache: LanguageSwitch, nicht entfernen */}
        <LanguageSwitch />

        <Group testID="profile-notifications">
          <ListRow
            testID="profile-notifications-open"
            icon={Bell}
            title={tr('profile.notifications')}
            subtitle={tr('profile.notificationsHint')}
            onPress={() => router.push('/profil/benachrichtigungen')}
          />
          <ListRow
            testID="profile-devices-open"
            icon={Smartphone}
            title={tr('profile.devicesOpen')}
            subtitle={tr('profile.devicesOpenHint')}
            onPress={() => router.push('/profil/geraete')}
          />
        </Group>

        {/* F-CHAT-08 AK10: Verhaltensregeln und Kontakt jederzeit erreichbar; eigene Meldungen mit Stand (AK7) */}
        <Group testID="profile-help">
          <ListRow
            testID="profile-rules-open"
            icon={Info}
            title={tr('profile.help')}
            subtitle={tr('profile.helpHint')}
            onPress={() => router.push('/profil/regeln' as never)}
          />
          <ListRow
            testID="profile-reports-open"
            icon={Flag}
            title={tr('profile.reportsOpen')}
            subtitle={tr('profile.reportsOpenHint')}
            onPress={() => router.push('/profil/meldungen' as never)}
          />
        </Group>

        {integrations ? <ExtMenu /> : null}
        <Group testID="profile-privacy">
          <ListRow
            testID="profile-export-open"
            icon={Download}
            title={tr('profile.exportOpen')}
            subtitle={tr('profile.exportOpenHint')}
            onPress={() => router.push('/profil/daten')}
          />
          {privacyUrl ? (
            <ListRow
              testID="profile-privacy-open"
              icon={Shield}
              title={tr('auth.privacy')}
              subtitle={tr('profile.privacyHint')}
              onPress={() => void Linking.openURL(privacyUrl)}
            />
          ) : null}
          <ListRow
            testID="profile-delete-open"
            icon={Trash2}
            title={tr('profile.deleteOpen')}
            subtitle={tr('profile.deleteOpenHint')}
            onPress={() => router.push('/profil/konto-loeschen')}
          />
        </Group>

        <Group testID="profile-about">
          <ListRow
            testID="profile-onboarding-open"
            icon={Info}
            title={tr('profile.intro')}
            subtitle={tr('profile.introHint')}
            onPress={() => router.push('/willkommen' as never)}
          />
          <ListRow
            testID="profile-about-open"
            icon={Info}
            title={tr('profile.aboutOpen')}
            subtitle={tr('profile.aboutOpenHint')}
            onPress={() => router.push('/profil/ueber')}
          />
        </Group>

        {admin ? (
          <Group testID="profile-admin">
            <ListRow
              testID="profile-admin-open"
              icon={Settings}
              title={tr('nav.admin')}
              subtitle={fmtTerms(tr('profile.adminHint'), terms.group, terms)}
              onPress={() => router.push('/admin' as never)}
            />
            <ListRow
              testID="profile-admin-maintenance"
              icon={Wrench}
              title={tr('profile.maintenance')}
              subtitle={tr('profile.maintenanceHint')}
              onPress={() => router.push('/admin/wartung')}
            />
            <ListRow
              testID="profile-admin-reports-open"
              icon={Flag}
              title={tr('profile.reviewReports')}
              subtitle={tr('profile.reviewReportsHint')}
              onPress={() => router.push('/admin/meldungen' as never)}
            />
            <ListRow
              testID="profile-admin-member-source"
              icon={Users}
              title={tr('profile.memberSource')}
              subtitle={tr('profile.memberSourceHint')}
              onPress={() => router.push('/admin/mitgliederquelle')}
            />
            {integrations ? (
              <ListRow
                testID="profile-admin-integrations"
                icon={Plug}
                title={tr('profile.integrations')}
                subtitle={tr('profile.integrationsHint')}
                onPress={() => router.push('/admin/integrationen' as never)}
              />
            ) : null}
            <ListRow
              testID="profile-admin-deletion-requests"
              icon={Trash2}
              title={tr('profile.deletionRequests')}
              subtitle={fmtTerms(tr('profile.deletionRequestsHint'), terms.group, terms)}
              onPress={() => router.push('/admin/loeschanfragen')}
            />
            {gcal ? (
              <ListRow
                testID="profile-admin-gcal"
                icon={CalendarDays}
                title={tr('profile.gcal')}
                subtitle={fmtTerms(tr('profile.gcalHint'), terms.group, terms)}
                onPress={() => router.push('/admin/google-kalender' as never)}
              />
            ) : null}
          </Group>
        ) : null}

        <ClubLinks variant="profile" />

        {ical ? (
          <Section title={tr('profile.ical.title')} testID="ical">
            <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{fmtTerms(tr('profile.ical.body'), terms.group, terms)}</Text>
            {unreachable ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{tr('profile.ical.unreachable')}</Text> : null}
            {loaded && !token ? (
              <Button testID="ical-create" label={tr('profile.ical.create')} onPress={() => void run(auth.apiSend('POST', '/api/v1/me/ical-token'))} />
            ) : null}
            {loaded && token ? (
              <View style={{ gap: 12 }}>
                <Segmented
                  value={token.scope.mode === 'all' ? 'all' : 'mine'}
                  onChange={setMode}
                  options={[
                    { key: 'mine', label: tr('profile.ical.onlyMine'), testID: 'ical-mode-mine' },
                    { key: 'all', label: fmtTerms(tr('profile.ical.allMine'), terms.group, terms), testID: 'ical-mode-all' },
                  ]}
                />
                <Text testID="ical-url" selectable style={{ fontSize: FS.xs, color: t.muted }}>
                  {token.url}
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  <Button kind="secondary" label={tr('profile.ical.apple')} onPress={() => void Linking.openURL(token.webcal_url)} />
                  <Button
                    kind="secondary"
                    label={tr('profile.ical.google')}
                    onPress={() => void Linking.openURL(`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(token.webcal_url)}`)}
                  />
                  <Button kind="secondary" testID="ical-copy" label={copied ? tr('profile.ical.copied') : tr('profile.ical.copy')} onPress={() => void copy()} />
                </View>
                <Button kind="ghost" testID="ical-rotate" label={tr('profile.ical.rotate')} onPress={() => void run(auth.apiSend('POST', '/api/v1/me/ical-token'))} />
              </View>
            ) : null}
          </Section>
        ) : null}

        <Button kind="secondary" testID="profile-logout" label={tr('nav.logout')} onPress={() => void logout()} />

        {multi ? (
          <Section title={tr('profile.clubSection')} testID="club-section">
            <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{tr('profile.club.body', { name: brand.name })}</Text>
            <Button kind="danger" testID="club-remove" label={tr('profile.club.remove')} onPress={remove} />
          </Section>
        ) : null}
      </View>
    </Screen>
  );
}
