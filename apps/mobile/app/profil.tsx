/**
 * Profil: eigenes Konto, Einstellungen, Verwaltung, Hilfe, Kalender-Abo (SPEC.md F-CAL-01) und Verein. Aufbau nach dem
 * Entwurf „Startblock“; das Abo braucht eine Verbindung.
 */
import { fmtTerms } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import * as L from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Linking, Platform, Share, View } from 'react-native';

import { useAllTerms, useClubConfig, useModule } from '../src/club-config';
import { useBranding, useTerms } from '../src/clubs/branding';
import { useClubs } from '../src/clubs/context';
import { SAME_ORIGIN } from '../src/config';
import { useIsClubAdmin, useProfile } from '../src/data';
import { lookOf, useCalm, useDisplay } from '../src/display';
import { useI18n } from '../src/i18n';
import { useMyPlugins } from '../src/plugins/data';
import { pushSupport } from '../src/push';
import { useMe, useSession } from '../src/session';
import { LogoImage } from '../src/ui/brand';
import { openLink } from '../src/ui/club-links';
import { ClubSwitcher } from '../src/ui/club-switcher';
import { ExtMenu } from '../src/ui/extensions';
import { FAMILY, FS } from '../src/ui/fonts';
import {
  Bell,
  CalendarDays,
  Download,
  ExternalLink,
  FileText,
  Flag,
  Info,
  type IconType,
  KeyRound,
  Pencil,
  Plug,
  Settings,
  Shield,
  Smartphone,
  Trash2,
  Users,
  Wrench,
} from '../src/ui/icons';
import { Avatar, Button, Screen, ScreenHeader, Text } from '../src/ui/kit';
import { LanguageSwitch } from '../src/ui/language';
import { ChoiceGrid, MenuRow, MenuSection, Panel } from '../src/ui/profile-kit';
import { RADIUS, useTheme } from '../src/ui/theme';

const Eye = L.Eye as unknown as IconType;
const CircleHelp = L.CircleHelp as unknown as IconType;
const CirclePlay = L.CirclePlay as unknown as IconType;
const CircleX = L.CircleX as unknown as IconType;

interface IcalToken {
  url: string;
  webcal_url: string;
  scope: { mode: 'mine' | 'all' | 'rudel'; rudel_ids: string[] };
}

/** Kopf des Profils: Avatar, Name, Abteilungen, eigene Gruppen und „Profil bearbeiten“ als Hauptaktion. */
function MeCard() {
  const t = useTheme();
  const calm = useCalm();
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const me = useMe();
  const { data } = useQuery<{ display_name: string; avatar_color: string | null }>('SELECT display_name, avatar_color FROM member WHERE id = ?', [me]);
  const { row, rudel } = useProfile(me);
  const mine = rudel.filter((r) => r.role);
  return (
    <Panel testID="profile-card" style={{ gap: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Avatar id={me} name={data[0]?.display_name} color={data[0]?.avatar_color} size={64} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text testID="profile-me-name" style={{ fontFamily: FAMILY.display, fontSize: 28, lineHeight: 32, color: t.text }}>
            {data[0]?.display_name ?? ''}
          </Text>
          {row?.departments ? (
            <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{fmtTerms(tr('profile.edit.departments', { list: row.departments }), g, terms)}</Text>
          ) : null}
          {row?.joined_year ? (
            <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{fmtTerms(tr('profile.edit.memberSince', { year: row.joined_year }), g, terms)}</Text>
          ) : null}
        </View>
      </View>
      {mine.length ? (
        <View testID="profile-my-rudel" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {mine.map((r) => (
            <View key={r.id} style={{ minHeight: 30, paddingHorizontal: calm ? 0 : 10, marginRight: calm ? 8 : 0, borderRadius: RADIUS, backgroundColor: calm ? 'transparent' : t.chip, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <View style={{ width: 9, height: 9, borderRadius: 2, backgroundColor: r.color && /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : t.primary }} />
              <Text numberOfLines={1} style={{ fontSize: FS.sm, color: calm ? t.text : t.onChip }}>
                {r.name}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
      <Button testID="profile-edit-open" icon={Pencil} label={tr('profile.editOpen')} onPress={() => router.push('/profil/bearbeiten')} style={{ minHeight: 48, ...(calm ? { alignSelf: 'flex-start' } : null) }} />
      {calm ? null : <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr('profile.editOpenHint')}</Text>}
    </Panel>
  );
}

/** Kalender-Abo (F-CAL-01): Link anlegen, Umfang wählen, öffnen, kopieren, erneuern. */
function IcalCard() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const { auth } = useSession();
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
    void run(auth.apiGet<IcalToken | null>('/api/v1/me/ical-token'));
  }, [auth, run]);

  const copy = async () => {
    if (!token) return;
    if (Platform.OS === 'web') await navigator.clipboard.writeText(token.url);
    else await Share.share({ message: token.url });
    setCopied(true);
  };
  const setMode = (mode: 'mine' | 'all') => void run(auth.apiSend('PATCH', '/api/v1/me/ical-token', { mode, rudel_ids: [] }));
  const half = { flexGrow: 1, flexBasis: 0, minWidth: 140 } as const;

  return (
    <Panel testID="ical">
      <Text accessibilityRole="header" style={{ fontSize: FS.lg + 1, fontWeight: '700', color: t.text }}>
        {tr('profile.ical.title')}
      </Text>
      <Text style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 21 }}>{fmtTerms(tr('profile.ical.body'), terms.group, terms)}</Text>
      {unreachable ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{tr('profile.ical.unreachable')}</Text> : null}
      {loaded && !token ? (
        <Button testID="ical-create" label={tr('profile.ical.create')} onPress={() => void run(auth.apiSend('POST', '/api/v1/me/ical-token'))} />
      ) : null}
      {loaded && token ? (
        <>
          <ChoiceGrid
            label={tr('profile.ical.title')}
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
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <Button kind="secondary" style={half} label={tr('profile.ical.apple')} onPress={() => void Linking.openURL(token.webcal_url)} />
            <Button
              kind="secondary"
              style={half}
              label={tr('profile.ical.google')}
              onPress={() => void Linking.openURL(`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(token.webcal_url)}`)}
            />
          </View>
          <Button kind="secondary" testID="ical-copy" label={copied ? tr('profile.ical.copied') : tr('profile.ical.copy')} onPress={() => void copy()} />
          <Button kind="ghost" testID="ical-rotate" style={{ alignSelf: 'flex-start', paddingHorizontal: 0 }} label={tr('profile.ical.rotate')} onPress={() => void run(auth.apiSend('POST', '/api/v1/me/ical-token'))} />
        </>
      ) : null}
    </Panel>
  );
}

/** Info-Seiten und Links des Vereins (wie `ClubLinks`, hier als Zeilen des Profils). */
function FromClub() {
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const pages = cfg.info_pages?.pages ?? [];
  const links = cfg.menu_links?.links ?? [];
  if (!pages.length && !links.length) return null;
  return (
    <MenuSection title={tr('profile.fromClub')} testID="club-links">
      {pages.map((p) => (
        <MenuRow key={`info-${p.id}`} testID={`info-${p.id}`} icon={FileText} title={p.title} onPress={() => router.navigate(`/info/${p.id}` as never)} />
      ))}
      {links.map((l, i) => (
        <MenuRow key={`link-${i}`} testID={`link-${i}`} icon={ExternalLink} title={l.title} onPress={() => openLink(l.url)} />
      ))}
    </MenuSection>
  );
}

/** Verein: Abmelden, bei mehreren Vereinen wechseln und von diesem Gerät entfernen. */
function ClubBlock() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const brand = useBranding();
  const { logout, removeClub } = useSession();
  const { multi, active } = useClubs();
  const [switching, setSwitching] = useState(false);
  const remove = () =>
    Alert.alert(tr('profile.club.removeTitle', { name: brand.name }), tr('profile.club.removeBody'), [
      { text: tr('common.cancel'), style: 'cancel' },
      { text: tr('profile.remove'), style: 'destructive', onPress: () => void removeClub() },
    ]);
  const half = { flexGrow: 1, flexBasis: 0, minWidth: 140, minHeight: 48 } as const;
  return (
    <View testID={multi ? 'club-section' : 'profile-club'} style={{ gap: 10 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.muted }}>
        {tr('profile.clubSection')}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: RADIUS, borderWidth: 1, borderColor: t.divider }}>
        <View style={{ width: 40, height: 40, borderRadius: RADIUS, backgroundColor: t.navy, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
          {brand.logo ? (
            <LogoImage uri={brand.logo} size={34} />
          ) : (
            <Text style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: t.onNavy }}>{brand.name.slice(0, 1)}</Text>
          )}
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{brand.name}</Text>
          {active?.host ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{active.host}</Text> : null}
        </View>
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <Button kind="secondary" testID="profile-logout" style={half} label={tr('nav.logout')} onPress={() => void logout()} />
        {multi ? <Button kind="secondary" testID="profile-club-switch" style={half} label={tr('auth.login.switchClub')} onPress={() => setSwitching(true)} /> : null}
      </View>
      {multi ? (
        <>
          <Button kind="ghost" color={t.danger} testID="club-remove" style={{ alignSelf: 'flex-start', paddingHorizontal: 0 }} label={tr('profile.club.remove')} onPress={remove} />
          <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr('profile.club.body', { name: brand.name })}</Text>
          <ClubSwitcher visible={switching} onClose={() => setSwitching(false)} />
        </>
      ) : null}
    </View>
  );
}

export default function Profile() {
  const calm = useCalm();
  const { t: tr } = useI18n();
  const { data: plugins } = useMyPlugins();
  const terms = useAllTerms();
  const admin = useIsClubAdmin();
  const ical = useModule('ical');
  const integrations = useModule('integrations');
  const gcal = useModule('gcal');
  const { active } = useClubs();
  const privacyUrl = active?.manifest?.legal?.privacy ?? null;
  const brand = useBranding();
  const { prefs } = useDisplay();
  const displayHint = tr('profile.displayHint', {
    mode: tr(`profile.display.${lookOf(prefs)}`),
    scheme:
      brand.scheme !== 'choice'
        ? tr(`profile.display.scheme.${brand.scheme}`)
        : prefs.scheme === 'club'
          ? tr(`profile.display.scheme.${brand.schemeDefault}`)
          : tr(`profile.display.scheme.${prefs.scheme}`),
  });

  const devicesHint = SAME_ORIGIN
    ? tr('profile.devicesOpenHint')
    : pushSupport() === 'unsupported'
      ? tr('profile.devices.app.listHint')
      : tr('profile.devices.app.openHint');

  return (
    <Screen testID="profile">
      <ScreenHeader title={tr('nav.profile')} />
      <View style={{ maxWidth: 720, width: '100%', gap: 22 }}>
        <MeCard />

        <MenuSection title={tr('profile.settingsSection')}>
          <View testID="profile-notifications">
            <MenuRow
              testID="profile-notifications-open"
              icon={Bell}
              title={tr('profile.notifications')}
              hint={tr('profile.notificationsHint')}
              onPress={() => router.push('/profil/benachrichtigungen')}
            />
            <MenuRow
              testID="profile-devices-open"
              icon={Smartphone}
              title={tr('profile.devicesOpen')}
              hint={devicesHint}
              onPress={() => router.push('/profil/geraete')}
            />
          </View>
          <MenuRow
            testID="profile-identities-open"
            icon={KeyRound}
            title={tr('profile.identities.title')}
            hint={tr('profile.identities.hint')}
            onPress={() => router.push('/profil/anmeldewege' as never)}
          />
          {plugins?.length ? (
            <MenuRow testID="profile-plugins-open" icon={Plug} title={tr('plugins.title')} hint={tr('plugins.hint')} onPress={() => router.push('/profil/plugins' as never)} />
          ) : null}
          <MenuRow testID="profile-display-open" icon={Eye} title={tr('profile.displayOpen')} hint={displayHint} onPress={() => router.push('/profil/darstellung' as never)} />
          {/* Sprache: LanguageSwitch, nicht entfernen */}
          <LanguageSwitch />
        </MenuSection>

        {admin ? (
          <MenuSection title={tr('profile.adminSection')} note={calm ? undefined : tr('profile.adminNote')} testID="profile-admin">
            <MenuRow
              testID="profile-admin-open"
              icon={Settings}
              title={tr('nav.admin')}
              hint={fmtTerms(tr('profile.adminHint'), terms.group, terms)}
              onPress={() => router.push('/admin' as never)}
            />
            <MenuRow
              testID="profile-admin-reports-open"
              icon={Flag}
              title={tr('profile.reviewReports')}
              hint={tr('profile.reviewReportsHint')}
              onPress={() => router.push('/admin/meldungen' as never)}
            />
            <MenuRow
              testID="profile-admin-maintenance"
              icon={Wrench}
              title={tr('profile.maintenance')}
              hint={tr('profile.maintenanceHint')}
              onPress={() => router.push('/admin/wartung')}
            />
            <MenuRow
              testID="profile-admin-member-source"
              icon={Users}
              title={tr('profile.memberSource')}
              hint={tr('profile.memberSourceHint')}
              onPress={() => router.push('/admin/mitgliederquelle')}
            />
            {integrations ? (
              <MenuRow
                testID="profile-admin-integrations"
                icon={Plug}
                title={tr('profile.integrations')}
                hint={tr('profile.integrationsHint')}
                onPress={() => router.push('/admin/integrationen' as never)}
              />
            ) : null}
            <MenuRow
              testID="profile-admin-deletion-requests"
              icon={Trash2}
              title={tr('profile.deletionRequests')}
              hint={fmtTerms(tr('profile.deletionRequestsHint'), terms.group, terms)}
              onPress={() => router.push('/admin/loeschanfragen')}
            />
            {gcal ? (
              <MenuRow
                testID="profile-admin-gcal"
                icon={CalendarDays}
                title={tr('profile.gcal')}
                hint={fmtTerms(tr('profile.gcalHint'), terms.group, terms)}
                onPress={() => router.push('/admin/google-kalender' as never)}
              />
            ) : null}
          </MenuSection>
        ) : null}

        <FromClub />
        {integrations ? <ExtMenu /> : null}

        {/* F-CHAT-08 AK10: Verhaltensregeln und Kontakt jederzeit erreichbar; eigene Meldungen mit Stand (AK7) */}
        <MenuSection title={tr('profile.helpSection')}>
          <View testID="profile-help">
            <MenuRow
              testID="profile-rules-open"
              icon={CircleHelp}
              title={tr('profile.help')}
              hint={tr('profile.helpHint')}
              onPress={() => router.push('/profil/regeln' as never)}
            />
            <MenuRow
              testID="profile-reports-open"
              icon={Flag}
              title={tr('profile.reportsOpen')}
              hint={tr('profile.reportsOpenHint')}
              onPress={() => router.push('/profil/meldungen' as never)}
            />
          </View>
          <View testID="profile-privacy">
            <MenuRow
              testID="profile-export-open"
              icon={Download}
              title={tr('profile.exportOpen')}
              hint={tr('profile.exportOpenHint')}
              onPress={() => router.push('/profil/daten')}
            />
            {privacyUrl ? (
              <MenuRow
                testID="profile-privacy-open"
                icon={Shield}
                title={tr('auth.privacy')}
                hint={tr('profile.privacyHint')}
                onPress={() => void Linking.openURL(privacyUrl)}
              />
            ) : null}
            <MenuRow
              testID="profile-delete-open"
              icon={CircleX}
              title={tr('profile.deleteOpen')}
              hint={tr('profile.deleteOpenHint')}
              onPress={() => router.push('/profil/konto-loeschen')}
            />
          </View>
          <View testID="profile-about">
            <MenuRow
              testID="profile-onboarding-open"
              icon={CirclePlay}
              title={tr('profile.intro')}
              hint={tr('profile.introHint')}
              onPress={() => router.push('/willkommen' as never)}
            />
            <MenuRow
              testID="profile-about-open"
              icon={Info}
              title={tr('profile.aboutOpen')}
              hint={tr('profile.aboutOpenHint')}
              onPress={() => router.push('/profil/ueber')}
            />
          </View>
        </MenuSection>

        {ical ? <IcalCard /> : null}

        <ClubBlock />
      </View>
    </Screen>
  );
}
