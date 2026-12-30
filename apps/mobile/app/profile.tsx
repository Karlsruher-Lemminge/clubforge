/**
 * „Ich“: eigene Karte, Einstellungen, alles vom Verein in einer Fläche, Hilfe und ganz unten, was nur dieses Gerät
 * betrifft (SPEC-darstellung). Aufbau nach dem Entwurf „Startblock“.
 */
import { dateLocale, fmtTerms } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { router } from 'expo-router';
import * as L from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';

import { useAllTerms, useClubConfig, useModule } from '../src/club-config';
import { useBranding, useTerms } from '../src/clubs/branding';
import { useClubs } from '../src/clubs/context';
import { SAME_ORIGIN } from '../src/config';
import { useProfile } from '../src/data';
import { lookOf, useDisplay } from '../src/display';
import { useI18n } from '../src/i18n';
import { useNotificationSummary } from '../src/notification-summary';
import { useMyPlugins } from '../src/plugins/data';
import { pushSupport } from '../src/push';
import { useMe, useSession } from '../src/session';
import { LogoImage } from '../src/ui/brand';
import { openLink } from '../src/ui/club-links';
import { DiscardDialog } from '../src/ui/confirm';
import { ClubSwitcher } from '../src/ui/club-switcher';
import { ProfilePlugins, useMenuItems } from '../src/ui/extensions';
import { FAMILY, FS } from '../src/ui/fonts';
import {
  AppWindow,
  Bell,
  CalendarDays,
  ChevronRight,
  Download,
  ExternalLink,
  FileText,
  Flag,
  Info,
  Plug,
  type IconType,
  KeyRound,
  LogOut,
  Pencil,
  Shield,
  Smartphone,
  Trash2,
} from '../src/ui/icons';
import { Avatar, Button, CONTROL_TEXT_MAX, Loading, Screen, ScreenHeader, Text, useTextScale } from '../src/ui/kit';
import { useDesktop } from '../src/ui/layout';
import { LanguageSwitch } from '../src/ui/language';
import { PhotoHint } from '../src/ui/photo-hint';
import { MyReceiptsRow } from '../src/ui/receipts';
import { MenuRow, MenuSection, Panel } from '../src/ui/profile-kit';
import { ProfileRoles } from '../src/ui/roles';
import { focusRing, RADIUS, useTheme } from '../src/ui/theme';

const ArrowLeftRight = L.ArrowLeftRight as unknown as IconType;
const Eye = L.Eye as unknown as IconType;
const CircleHelp = L.CircleHelp as unknown as IconType;
const CirclePlay = L.CirclePlay as unknown as IconType;
const CircleX = L.CircleX as unknown as IconType;

interface MemberRow {
  display_name: string;
  avatar_color: string | null;
}

/** Bis zu so vielen Gruppen stehen mit Namen da, sonst zwei und „… weitere“ */
const NAMED = 3;

/** Kopf des Profils: Avatar, Name, Abteilungen, Rollen, eine Zeile zu den eigenen Gruppen und „Profil bearbeiten“ als Hauptaktion. */
function MeCard({ member, profile }: { member?: MemberRow; profile: ReturnType<typeof useProfile> }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const me = useMe();
  const { row, rudel } = profile;
  const stack = useTextScale() >= 1.5;
  const mine = rudel.filter((r) => r.role);
  const names = mine.map((r) => r.name).sort((a, b) => a.localeCompare(b, dateLocale(locale)));
  return (
    <Panel testID="profile-card" style={{ gap: 14 }}>
      <View style={stack ? { gap: 10 } : { flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Avatar id={me} name={member?.display_name} color={member?.avatar_color} size={64} />
        <View style={[{ minWidth: 0, gap: 2 }, !stack && { flex: 1 }]}>
          <Text testID="profile-me-name" maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontFamily: FAMILY.display, fontSize: 28, lineHeight: 32, color: t.text }}>
            {member?.display_name ?? ''}
          </Text>
          {row?.departments ? (
            <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{row.departments}</Text>
          ) : null}
          {row?.joined_year ? (
            <Text style={{ fontSize: FS.md - 1, color: t.muted }}>{fmtTerms(tr('profile.edit.memberSince', { year: row.joined_year }), g, terms)}</Text>
          ) : null}
        </View>
      </View>
      <ProfileRoles testID="my" row={row} />
      {mine.length ? (
        <Pressable
          testID="profile-my-rudel"
          accessibilityRole="link"
          onPress={() => router.push('/groups')}
          style={(st) => [
            { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, borderTopWidth: 1, borderTopColor: t.divider },
            (st as { focused?: boolean }).focused && focusRing(t),
            st.pressed && { opacity: 0.8 },
          ]}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{`${mine.length} ${mine.length === 1 ? g.one : g.other}`}</Text>
            <Text numberOfLines={2} style={{ fontSize: FS.sm, lineHeight: 18, color: t.muted }}>
              {mine.length > NAMED ? tr('profile.groupsMore', { names: names.slice(0, NAMED - 1).join(', '), count: mine.length - NAMED + 1 }) : names.join(', ')}
            </Text>
          </View>
          <ChevronRight size={18} color={t.faint} strokeWidth={2.2} />
        </Pressable>
      ) : null}
      <Button testID="profile-edit-open" kind="secondary" icon={Pencil} label={tr('profile.editOpen')} onPress={() => router.push('/profile/edit')} style={{ minHeight: 48 }} />
    </Panel>
  );
}

/** Alles vom Verein in einer Fläche: wer er ist, dann Apps, Einträge von Plugins, Info-Seiten und Links. */
function ClubSection({ menu }: { menu: ReturnType<typeof useMenuItems>['items'] }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const brand = useBranding();
  const { active } = useClubs();
  const cfg = useClubConfig();
  const pages = cfg.info_pages?.pages ?? [];
  const links = cfg.menu_links?.links ?? [];
  const apps = useModule('apps');
  return (
    <MenuSection title={tr('profile.yourClub')} testID="club-links">
      <View testID="profile-club-head" style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 64, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.divider }}>
        <View style={{ width: 44, height: 44, borderRadius: RADIUS, backgroundColor: t.navy, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
          {brand.logo ? <LogoImage uri={brand.logo} size={38} /> : <Text style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: t.onNavy }}>{brand.name.slice(0, 1)}</Text>}
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{brand.name}</Text>
          {active?.host ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{active.host}</Text> : null}
        </View>
      </View>
      {apps ? <MenuRow testID="profile-apps-open" icon={AppWindow} title={tr('apps.title')} hint={tr('apps.hint')} onPress={() => router.push('/profile/apps' as never)} /> : null}
      {menu.length ? (
        <View testID="ext-menu">
          {menu.map((m) => (
            <MenuRow key={m.key} testID={`ext-menu-${m.key}`} icon={m.icon} title={m.title} hint={m.subtitle} onPress={m.open} />
          ))}
        </View>
      ) : null}
      {pages.map((p) => (
        <MenuRow key={`info-${p.id}`} testID={`info-${p.id}`} icon={FileText} title={p.title} onPress={() => router.navigate(`/info/${p.id}` as never)} />
      ))}
      {links.map((l, i) => (
        <MenuRow key={`link-${i}`} testID={`link-${i}`} icon={ExternalLink} title={l.title} onPress={() => openLink(l.url)} />
      ))}
    </MenuSection>
  );
}

/** Was nur dieses Gerät betrifft, ganz unten: abmelden, bei mehreren Vereinen wechseln und entfernen. */
function DeviceSection() {
  const { t: tr } = useI18n();
  const brand = useBranding();
  const { logout, removeClub } = useSession();
  const { multi } = useClubs();
  const [switching, setSwitching] = useState(false);
  // Kein `Alert`: Der tut im Web und in der Desktop-App nichts
  const [removing, setRemoving] = useState(false);
  return (
    <MenuSection title={tr('profile.deviceSection')} testID={multi ? 'club-section' : 'profile-club'}>
      {multi ? <MenuRow action testID="profile-club-switch" icon={ArrowLeftRight} title={tr('auth.login.switchClub')} hint={tr('profile.club.switchHint')} onPress={() => setSwitching(true)} /> : null}
      <MenuRow action testID="profile-logout" icon={LogOut} title={tr('nav.logout')} hint={multi ? tr('profile.club.logoutHint', { name: brand.name }) : undefined} onPress={() => void logout()} />
      {multi ? (
        <>
          <MenuRow action danger testID="club-remove" icon={Trash2} title={tr('profile.club.remove')} hint={tr('profile.club.removeHint')} onPress={() => setRemoving(true)} />
          <ClubSwitcher visible={switching} onClose={() => setSwitching(false)} />
          {removing ? (
            <DiscardDialog
              testID="club-remove-dialog"
              title={tr('profile.club.removeTitle', { name: brand.name })}
              body={tr('profile.club.removeBody')}
              stay={{ testID: 'club-remove-cancel', label: tr('common.cancel'), onPress: () => setRemoving(false) }}
              discard={{ testID: 'club-remove-confirm', label: tr('profile.remove'), onPress: () => (setRemoving(false), void removeClub()) }}
            />
          ) : null}
        </>
      ) : null}
    </MenuSection>
  );
}

/** „Wie System“ mitten in der Zeile: „Standard, wie System“ */
const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

/** So lange wartet die Seite höchstens auf lokale Datenbank und Plugins. Danach zeigt sie, was da ist: „Abmelden“ ist dann der Ausweg. */
const DB_WAIT_MS = 2500;

/** Hat die Person Schlüssel oder verbundene Assistenten? Wie `hasPlugins`. */
const hasKeys = new Map<string, boolean>();

/** Ist „Zugriff für Programme“ aus, ruhen Schlüssel und Verbindungen nur. Wer welche hat, muss sie weiter beenden können;
 * das weiß nur der Server. `undefined`: noch offen */
function useKeysLeft(me: string, off: boolean): boolean | undefined {
  const { auth } = useSession();
  const [left, setLeft] = useState(() => hasKeys.get(me));
  useEffect(() => {
    if (!off) return;
    let gone = false;
    auth
      .apiGet<{ keys: unknown[]; connections: unknown[] }>('/api/v1/me/personal-keys')
      .then((d) => d.keys.length + d.connections.length > 0)
      .then(
        (any) => {
          hasKeys.set(me, any);
          // Eine schon gezeigte Zeile bleibt bis zum nächsten Öffnen, wie bei den Plugins
          if (!gone) setLeft((was) => was || any);
        },
        () => !gone && setLeft((was) => was ?? false), // ohne Verbindung lässt sich ohnehin nichts beenden
      );
    return () => {
      gone = true;
    };
  }, [auth, me, off]);
  return left;
}

/** Hat die Person Plugins? Je Person bis zum Neustart gemerkt: Beim nächsten Öffnen wartet die Seite nicht mehr darauf. */
const hasPlugins = new Map<string, boolean>();

export default function Profile() {
  const { t: tr } = useI18n();
  const me = useMe();
  const member = useQuery<MemberRow>('SELECT display_name, avatar_color FROM member WHERE id = ?', [me]);
  const profile = useProfile(me);
  const menu = useMenuItems();
  // Welche Plugins es für die Person gibt, weiß nur der Server; ohne Verbindung kommt sofort ein Fehler
  const plugins = useMyPlugins();
  const [before] = useState(() => hasPlugins.get(me));
  if (plugins.data) hasPlugins.set(me, plugins.data.length > 0);
  const pluginsPending = !plugins.data && !plugins.error && before === undefined;
  // Ist das letzte Plugin weg, bleibt die Zeile bis zum nächsten Öffnen, statt unter dem Finger zu verschwinden
  const showPlugins = before || !!plugins.data?.length;
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(true), DB_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const ical = useModule('ical');
  const terms = useAllTerms();
  const integrations = useModule('integrations');
  const programsOn = useModule('personal_api');
  const keysLeft = useKeysLeft(me, !programsOn);
  const programs = programsOn || keysLeft;
  const { active } = useClubs();
  const privacyUrl = active?.manifest?.legal?.privacy ?? null;
  const brand = useBranding();
  const { prefs } = useDisplay();
  const notifications = useNotificationSummary();
  const columns = useDesktop();
  const displayHint = tr('profile.displayHint', {
    mode: tr(`profile.display.${lookOf(prefs)}`),
    scheme: lowerFirst(
      brand.scheme !== 'choice'
        ? tr(`profile.display.scheme.${brand.scheme}`)
        : prefs.scheme === 'club'
          ? tr(`profile.display.scheme.${brand.schemeDefault}`)
          : tr(`profile.display.scheme.${prefs.scheme}`),
    ),
  });

  const devicesHint = SAME_ORIGIN
    ? tr('profile.devicesOpenHint')
    : pushSupport() === 'unsupported'
      ? tr('profile.devices.app.listHint')
      : tr('profile.devices.app.openHint');

  // Erst zeigen, wenn alles da ist: Kämen Gruppen, Menü oder „Plugins“ nach, rutschte eine Zeile zwischen Drücken und
  // Loslassen unter dem Finger weg, und der Browser meldet dann keinen Klick auf ihr
  if (!waited && (member.isLoading || profile.isLoading || menu.isLoading || notifications.isLoading || pluginsPending || (!programsOn && keysLeft === undefined)))
    return (
      <Screen testID="profile">
        <ScreenHeader title={tr('nav.me')} />
        <Loading />
      </Screen>
    );

  const club = <ClubSection menu={integrations ? menu.items : []} />;
  return (
    <Screen testID="profile">
      <ScreenHeader title={tr('nav.me')} />
      {/* Am Rechner steht der Verein unter der eigenen Karte, neben den Einstellungen */}
      <View style={columns ? { flexDirection: 'row', alignItems: 'flex-start', gap: 24, maxWidth: 1080, width: '100%' } : { gap: 22 }}>
        <View style={columns ? { width: 320, gap: 22 } : { gap: 22 }}>
          <MeCard member={member.data[0]} profile={profile} />
          <PhotoHint name={member.data[0]?.display_name} />
          {columns ? club : null}
        </View>
        <View style={columns ? { flex: 1, minWidth: 0, gap: 22 } : { gap: 22 }}>

        <MenuSection title={tr('profile.settingsSection')}>
          <View testID="profile-notifications">
            <MenuRow
              testID="profile-notifications-open"
              icon={Bell}
              title={tr('profile.notifications')}
              hint={notifications.text}
              onPress={() => router.push('/profile/notifications')}
            />
            <MenuRow
              testID="profile-devices-open"
              icon={Smartphone}
              title={tr('profile.devicesOpen')}
              hint={devicesHint}
              onPress={() => router.push('/profile/devices')}
            />
          </View>
          <MenuRow
            testID="profile-identities-open"
            icon={KeyRound}
            title={tr('profile.identities.title')}
            hint={tr('profile.identities.hint')}
            onPress={() => router.push('/profile/sign-in' as never)}
          />
          {programs ? (
            <MenuRow testID="profile-programs-open" icon={KeyRound} title={tr('personal.title')} hint={tr('personal.hint')} onPress={() => router.push('/profile/programs' as never)} />
          ) : null}
          {ical ? <MenuRow testID="profile-ical-open" icon={CalendarDays} title={tr('profile.ical.title')} hint={fmtTerms(tr('profile.ical.hint'), terms.group, terms)} onPress={() => router.push('/profile/calendar' as never)} /> : null}
          <MenuRow testID="profile-display-open" icon={Eye} title={tr('profile.displayOpen')} hint={displayHint} onPress={() => router.push('/profile/appearance' as never)} />
          {/* Sprache: LanguageSwitch, nicht entfernen */}
          <LanguageSwitch />
          <MyReceiptsRow />
          {showPlugins ? (
            <MenuRow testID="profile-plugins-open" icon={Plug} title={tr('plugins.title')} hint={tr('plugins.hint')} onPress={() => router.push('/profile/plugins' as never)} />
          ) : null}
        </MenuSection>

        {columns ? null : club}
        {integrations ? <ProfilePlugins /> : null}

        {/* F-CHAT-08 AK10: Verhaltensregeln und Kontakt jederzeit erreichbar; eigene Meldungen mit Stand (AK7) */}
        <MenuSection title={tr('profile.helpSection')}>
          <View testID="profile-help">
            <MenuRow
              testID="profile-rules-open"
              icon={CircleHelp}
              title={tr('profile.help')}
              hint={tr('profile.helpHint')}
              onPress={() => router.push('/profile/rules' as never)}
            />
            <MenuRow
              testID="profile-reports-open"
              icon={Flag}
              title={tr('profile.reportsOpen')}
              hint={tr('profile.reportsOpenHint')}
              onPress={() => router.push('/profile/reports' as never)}
            />
          </View>
          <View testID="profile-privacy">
            <MenuRow
              testID="profile-export-open"
              icon={Download}
              title={tr('profile.exportOpen')}
              hint={tr('profile.exportOpenHint')}
              onPress={() => router.push('/profile/data')}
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
              onPress={() => router.push('/profile/delete-account')}
            />
          </View>
          <View testID="profile-about">
            <MenuRow
              testID="profile-onboarding-open"
              icon={CirclePlay}
              title={tr('profile.intro')}
              hint={tr('profile.introHint')}
              onPress={() => router.push('/welcome' as never)}
            />
            <MenuRow
              testID="profile-about-open"
              icon={Info}
              title={tr('profile.aboutOpen')}
              hint={tr('profile.aboutOpenHint')}
              onPress={() => router.push('/profile/about')}
            />
          </View>
        </MenuSection>

        <DeviceSection />
        </View>
      </View>
    </Screen>
  );
}
