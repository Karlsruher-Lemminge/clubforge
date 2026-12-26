/**
 * App-Rahmen: fünf Reiter unten am Handy und Tablet, Seitenleiste in der Kopffarbe ab Desktop-Breite (900 px,
 * Breitenstufen in core `layout.ts`). Am Handy bringt der Seitenkopf
 * (`ScreenHeader`, `NavyHeader`) Logo, Sync-Status, Suche und Glocke selbst mit (Entwurf „Startblock“: eine Zeile mit
 * Logo, Titel und Knöpfen); der Rahmen liefert sie über `HeaderBrand`/`HeaderExtras`. Dazu der Verbindungsstatus und Hinweise zu
 * abgelehnten Commands (SPEC-v2 § 2.5: optimistisch, Server entscheidet).
 */
import { cap, DESKTOP_MIN, type GroupTerms, Q_UNSEEN_RESULTS, reportResult, reportResultsSeen } from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AnswerKeeper } from '../answers';
import { useBranding, useTerms } from '../clubs/branding';
import { useClubs } from '../clubs/context';
import { useConnected } from '../connection';
import { useAllTerms, useModules } from '../club-config';
import { useCalm } from '../display';
import { useI18n } from '../i18n';
import { useIsClubAdmin, useUnreadNotifications, useUnreadTotal } from '../data';
import { setAppBadge, useShellUpdate } from '../pwa';
import { useSession } from '../session';
import { Logo, LogoTile } from './brand';
import { ClubLinks } from './club-links';
import { ClubSwitcher } from './club-switcher';
import { NoticeBanners, useMaintenance } from './banners';
import { Bell, Building, CalendarDays, ChevronDown, Contact, House, type IconType, Info, LogOut, MessageCircle, Search, Settings, User, Users, WifiOff } from './icons';
import { SidebarApps } from './extensions';
import { FAMILY, FS } from './fonts';
import { Badge, CHROME_TEXT_MAX, HeaderBrand, HeaderExtras, HeaderSearch, HeaderSync, IconButton, KeyboardRoom, Text } from './kit';
import { LogoutGuard } from './logout-guard';
import { useClaimedResults } from './report';
import { QuickSearchButton } from './quick-search';
import { useSplitSection } from './split';
import { brandText, CARD_RADIUS, focusRing, headerBg, INPUT_RADIUS, navBg, PatchTheme, RADIUS, type Theme, useCalmPatch, useTheme } from './theme';
import { useToastSpace } from './toast-space';

interface NavItem {
  href: '/' | '/kalender' | '/chats' | '/verein' | '/rudel' | '/verzeichnis' | '/profil' | '/admin';
  label: string;
  icon: IconType;
  /** Fest, nicht aus dem Label abgeleitet: E2E-Tests und Lesezeichen hängen daran. */
  testID: string;
  match: (p: string) => boolean;
}

const HOME: NavItem = { href: '/', label: 'Heute', icon: House, testID: 'nav-heute', match: (p) => p === '/' };
const CALENDAR: NavItem = { href: '/kalender', label: 'Kalender', icon: CalendarDays, testID: 'nav-kalender', match: (p) => /^\/(kalender|termin|vorschau)(\/|$)/.test(p) };
const CHATS: NavItem = { href: '/chats', label: 'Chats', icon: MessageCircle, testID: 'nav-chats', match: (p) => p.startsWith('/chats') };
/** Handy und Tablet: ein Reiter für alles, was am Desktop einzeln in der Seitenleiste steht */
const CLUB: NavItem = { href: '/verein', label: 'Verein', icon: Building, testID: 'nav-verein', match: (p) => /^\/(verein|rudel|verzeichnis|neuigkeiten|info|admin)(\/|$)/.test(p) };
const GROUPS: NavItem = { href: '/rudel', label: 'Gruppen', icon: Users, testID: 'nav-rudel', match: (p) => p.startsWith('/rudel') };
const MEMBERS: NavItem = { href: '/verzeichnis', label: 'Mitglieder', icon: Contact, testID: 'nav-verzeichnis', match: (p) => p.startsWith('/verzeichnis') };
const PROFILE: NavItem = { href: '/profil', label: 'Profil', icon: User, testID: 'nav-profil', match: (p) => p.startsWith('/profil') };

const SEARCH = { href: '/suche' as const, label: 'Suche', icon: Search, testID: 'nav-suche', match: (p: string) => p.startsWith('/suche') };
const BELL = { href: '/glocke' as const, label: 'Benachrichtigungen', icon: Bell, testID: 'nav-glocke', match: (p: string) => p.startsWith('/glocke') };
/** Verwaltung (F-ADM): nur Vereins-Admins, in der Seitenleiste; am Handy über „Verein“ */
const ADMIN: NavItem = { href: '/admin', label: 'Verwaltung', icon: Settings, testID: 'nav-admin', match: (p) => p.startsWith('/admin') };

/** Nur Termin und Vorschau haben einen Kopf in der Kopffarbe (`NavyHeader dark`); er färbt den Streifen der Statusleiste. */
const DARK_HEAD = /^\/(termin|vorschau)\/(?!neu$)[^/]+$/;

export function Shell({ children }: { children: ReactNode }) {
  const t = useTheme();
  // Ansicht „Minimalistisch“ (F-DAR-04): Seitenleiste und Reiterleiste auf dem Papier statt in der Kopffarbe
  const calm = useCalm();
  const paper = useCalmPatch();
  const n = useMemo(() => (paper ? ({ ...t, ...paper } as Theme) : t), [t, paper]);
  const { t: tr } = useI18n();
  const { width } = useWindowDimensions();
  const wide = width >= DESKTOP_MIN;
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const { logout } = useSession();
  const unread = useUnreadTotal();
  const bell = useUnreadNotifications();
  // Zweispaltig (Tablet) steht oben links die Liste mit dem Kopf einer Reiter-Seite, auch wenn rechts eine Detailseite offen ist
  const split = useSplitSection();
  const ownHeader = DARK_HEAD.test(path) && !split;
  const { multi, setUnread } = useClubs();
  const { club } = useSession();
  const g = useTerms();
  // Der Verein merkt sich den Zähler, damit ihn die Vereinsliste auch zeigt, wenn seine Datenbank geschlossen ist
  useEffect(() => {
    if (multi) setUnread(club.host, unread);
  }, [multi, setUnread, club.host, unread]);
  // Installierte Web-App: ungelesene Glocken-Einträge am App-Symbol; beim Abmelden weg
  useEffect(() => setAppBadge(bell), [bell]);
  useEffect(() => () => setAppBadge(0), []);
  const terms = useAllTerms();
  const modules = useModules();
  const admin = useIsClubAdmin();

  if (wide) {
    // Begriffe des Vereins für Gruppen und Mitglieder; ohne Verzeichnis (Modul aus) kein Eintrag dafür
    const main: (NavItem | typeof SEARCH | typeof BELL)[] = [
      { ...HOME, label: tr('nav.today') },
      { ...CALENDAR, label: tr('nav.calendar') },
      { ...CHATS, label: tr('nav.chats') },
      { ...GROUPS, label: g.other },
      ...(modules.directory ? [{ ...MEMBERS, label: terms.member.other }] : []),
      { ...SEARCH, label: tr('nav.search') },
      { ...BELL, label: tr('nav.notifications') },
    ];
    const own: NavItem[] = [...(admin ? [{ ...ADMIN, label: tr('nav.admin') }] : []), { ...PROFILE, label: tr('nav.me') }];
    const side = (e: (typeof main)[number]) => (
      <SideItem key={e.testID} item={e} active={e.match(path)} t={n} calm={calm} count={e.testID === 'nav-chats' ? unread : e.testID === 'nav-glocke' ? bell : 0} />
    );
    return (
      <View style={[styles.fill, { flexDirection: 'row', backgroundColor: t.bg }]}>
        <View style={[styles.sidebar, { backgroundColor: navBg(n) }, calm && { borderRightWidth: 1, borderRightColor: n.divider }]}>
          <View style={styles.sideBrand}>
            <Brand t={n} size={44} />
          </View>
          <View accessibilityRole="menu" style={{ gap: 2, paddingHorizontal: 12 }}>
            {main.map(side)}
            {modules.integrations ? (
              <PatchTheme patch={paper}>
                <SidebarApps />
              </PatchTheme>
            ) : null}
            <View style={{ height: 10 }} />
            {own.map(side)}
          </View>
          <PatchTheme patch={paper}>
            <ClubLinks variant="sidebar" />
          </PatchTheme>
          <View style={{ flex: 1 }} />
          <SyncStatus t={n} />
          <View style={{ paddingHorizontal: 12 }}>
            <Pressable
              testID="logout"
              onPress={() => void logout()}
              accessibilityRole="button"
              style={({ pressed, ...s }) => [styles.sideItem, (s as { focused?: boolean }).focused && focusRing(n, !calm), pressed && { opacity: 0.7 }]}
            >
              <LogOut size={20} color={n.mutedOnNavy} strokeWidth={1.8} />
              <Text style={{ color: n.mutedOnNavy, fontSize: FS.md, fontWeight: '700' }}>{tr('nav.logout')}</Text>
            </Pressable>
          </View>
        </View>
        <KeyboardRoom>
          <UpdateBanner />
          <ReloadBanner />
          <OfflineBanner />
          <NoticeBanners />
          {/* Auf der Seite „Suche“ steht das Feld schon da */}
          <HeaderSearch.Provider value={SEARCH.match(path) ? null : <QuickSearchButton />}>{children}</HeaderSearch.Provider>
          <ResultToasts />
          <AnswerKeeper />
          <LogoutGuard />
        </KeyboardRoom>
      </View>
    );
  }
  const nav: NavItem[] = [
    { ...HOME, label: tr('nav.today') },
    { ...CALENDAR, label: tr('nav.calendar') },
    { ...CHATS, label: tr('nav.chats') },
    { ...CLUB, label: tr('nav.club') },
    { ...PROFILE, label: tr('nav.me') },
  ];
  // Streifen der Statusleiste in der Farbe des Seitenkopfs: nur der Termin in der Kopffarbe
  // (in der Ansicht „Minimalistisch“ liegt auch er auf dem Hintergrund)
  const top = ownHeader && !calm ? headerBg(t) : t.bg;
  const lightTop = !t.dark && (!ownHeader || calm);
  return (
    <HeaderBrand.Provider value={<Brand t={t} size={40} compact />}>
    <HeaderExtras.Provider value={<MobileHeaderActions t={t} path={path} bell={bell} onNavy={ownHeader} />}>
    <HeaderSync.Provider value={<SyncStatus t={t} compact />}>
    <View style={[styles.fill, { backgroundColor: top, paddingTop: insets.top }]}>
      <StatusBar style={lightTop ? 'dark' : 'light'} />
      <KeyboardRoom style={{ backgroundColor: t.bg }}>
        <UpdateBanner />
        <ReloadBanner />
        <OfflineBanner />
        <NoticeBanners />
        <View style={styles.fill}>{children}</View>
        <ResultToasts />
        <AnswerKeeper />
        <LogoutGuard />
      </KeyboardRoom>
      <View
        style={[styles.tabbar, { backgroundColor: navBg(n), borderTopColor: t.dark || calm ? n.divider : navBg(n), paddingBottom: Math.max(insets.bottom, 6) }]}
        accessibilityRole="tablist"
      >
        {nav.map((e) => (
          <TabItem key={e.testID} item={e} active={e.match(path)} t={n} calm={calm} count={e.testID === 'nav-chats' ? unread : 0} />
        ))}
      </View>
    </View>
    </HeaderSync.Provider>
    </HeaderExtras.Provider>
    </HeaderBrand.Provider>
  );
}

/** Sync-Status, Suche und Glocke: rechts im Kopf jeder Seite (Handy). Auf Detailseiten liegt der Kopf auf der Kopffarbe. */
function MobileHeaderActions({ t, path, bell, onNavy }: { t: Theme; path: string; bell: number; onNavy: boolean }) {
  const { t: tr } = useI18n();
  return (
    <>
      <SyncStatus t={t} compact />
      <IconButton testID={SEARCH.testID} icon={Search} label={tr('nav.search')} onNavy={onNavy} onPress={() => router.push(SEARCH.href)} active={SEARCH.match(path)} />
      <IconButton testID={BELL.testID} icon={Bell} label={tr('nav.notifications')} onNavy={onNavy} count={bell} onPress={() => router.push(BELL.href)} active={BELL.match(path)} />
    </>
  );
}

/**
 * Logo und Name des aktiven Vereins; mit mehreren Vereinen öffnet ein Tipp den Vereinswechsel. `compact` (Kopf der
 * Reiter-Seiten am Handy): nur das Logo, ohne Logo die Kurzform des Namens, auf dem Seitenhintergrund.
 */
function Brand({ t, size, compact }: { t: Theme; size: number; compact?: boolean }) {
  const { multi } = useClubs();
  const brand = useBranding();
  const { t: tr } = useI18n();
  const [open, setOpen] = useState(false);
  // Lange Namen: kleiner und zweizeilig statt mit „…“ gekürzt (auch bei 390 px bis etwa 22 Zeichen ganz sichtbar)
  const long = brand.name.length > 14;
  const content = compact ? (
    <View style={styles.brand}>
      {brand.logo ? (
        <LogoTile size={size} />
      ) : (
        <View style={[styles.mark, { width: size, height: size, backgroundColor: t.dark ? t.surface2 : t.navy }]}>
          <Text testID="brand-name" style={{ fontFamily: FAMILY.display, fontSize: FS.lg, color: t.dark ? t.text : t.onNavy }}>
            {initialsOf(brand.name)}
          </Text>
        </View>
      )}
      {multi ? <ChevronDown size={16} color={t.muted} strokeWidth={2} /> : null}
    </View>
  ) : (
    <View style={styles.brand}>
      {t.navy === t.bg ? <LogoTile size={size} /> : <Logo size={size} />}
      <Text
        testID="brand-name"
        accessibilityRole="header"
        numberOfLines={long ? 2 : 1}
        style={{ fontFamily: FAMILY.display, fontSize: long ? FS.md : brand.logo ? FS.lg : FS.xl, lineHeight: long ? 19 : undefined, color: t.onNavy, flexShrink: 1 }}
      >
        {brand.name}
      </Text>
      {multi ? <ChevronDown size={18} color={t.mutedOnNavy} strokeWidth={2} /> : null}
    </View>
  );
  if (!multi) return content;
  return (
    <>
      <Pressable
        testID="club-switcher"
        accessibilityRole="button"
        accessibilityLabel={tr('nav.switchClub', { name: brand.name })}
        onPress={() => setOpen(true)}
        style={({ pressed, ...s }) => [{ minHeight: 44, justifyContent: 'center', borderRadius: INPUT_RADIUS, flexShrink: 1 }, (s as { focused?: boolean }).focused && focusRing(t, !compact), pressed && { opacity: 0.7 }]}
      >
        {content}
      </Pressable>
      <ClubSwitcher visible={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** Kurzform des Vereinsnamens für das Feld ohne Logo: Anfangsbuchstaben der ersten zwei Wörter. */
const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => /[\p{L}\p{N}]/u.exec(w)?.[0] ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();

function SideItem({ item, active, t, count, calm }: { item: NavItem | typeof SEARCH | typeof BELL; active: boolean; t: Theme; count: number; calm: boolean }) {
  const Icon = item.icon;
  return (
    <Pressable
      testID={item.testID}
      accessibilityRole="link"
      accessibilityState={{ selected: active }}
      {...{ 'aria-current': active ? 'page' : undefined }}
      onPress={() => router.navigate(item.href)}
      style={({ pressed, ...s }) => [
        styles.sideItem,
        active && { backgroundColor: calm ? t.surface2 : 'rgba(255,255,255,0.08)' },
        (s as { focused?: boolean }).focused && focusRing(t, !calm),
        pressed && { opacity: 0.7 },
      ]}
    >
      {active ? <View style={[styles.activeBar, { backgroundColor: calm ? brandText(t) : t.accent }]} /> : null}
      <Icon size={20} color={active ? t.onNavy : t.mutedOnNavy} strokeWidth={active ? 2 : 1.8} />
      <Text numberOfLines={1} style={{ flex: 1, color: active ? t.onNavy : t.mutedOnNavy, fontSize: FS.md, fontWeight: '700' }}>
        {item.label}
      </Text>
      {count > 0 ? <Badge testID={item.testID === 'nav-chats' ? 'chats-badge' : undefined} count={count} /> : null}
    </Pressable>
  );
}

function TabItem({ item, active, t, count, calm }: { item: NavItem; active: boolean; t: Theme; count: number; calm: boolean }) {
  const Icon = item.icon;
  const { t: tr } = useI18n();
  // Wie die Seitenleiste auf der Kopffarbe: aktiv im Akzent, sonst gedämpft. Auf dem Papier („Minimalistisch“) aktiv in Textfarbe
  // und fett, darüber ein kurzer Balken im Akzent: die Vereinsfarbe bleibt der Hauptaktion (F-DAR-04 AK6)
  const color = active ? (calm ? t.text : t.accent) : t.dark ? t.muted : t.mutedOnNavy;
  return (
    <Pressable
      testID={item.testID}
      accessibilityRole="tab"
      accessibilityLabel={count ? tr('nav.unread', { label: item.label, count }) : item.label}
      // react-native-web gibt accessibilityState nicht als aria-selected aus
      aria-selected={active}
      onPress={() => router.navigate(item.href)}
      style={({ pressed, ...s }) => [styles.tabItem, (s as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
    >
      {calm && active ? <View style={[styles.tabMark, { backgroundColor: brandText(t) }]} /> : null}
      <View>
        <Icon size={22} color={color} strokeWidth={active ? (calm ? 2.4 : 2) : 1.8} />
        {count > 0 ? <Badge testID="chats-badge" count={count} style={{ position: 'absolute', top: -6, left: 12 }} /> : null}
      </View>
      {/* Fünf Reiter teilen sich die Breite: große Schrift nur begrenzt, der Name steht auch im Screenreader-Text */}
      <Text numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ color, fontSize: FS.xs, fontWeight: calm && active ? '900' : '500' }}>
        {item.label}
      </Text>
    </Pressable>
  );
}

/**
 * Dezent: Punkt und Text nur, wenn nicht alles aktuell ist. Bei „aktuell“ bleibt der Text für Screenreader und
 * Tests im Baum, ist aber unsichtbar.
 */
function SyncStatus({ t, compact }: { t: Theme; compact?: boolean }) {
  const status = useStatus();
  const connected = useConnected();
  const { t: tr } = useI18n();
  const { data } = useQuery<{ n: number }>('SELECT count(*) AS n FROM pending_command');
  const pending = data[0]?.n ?? 0;
  const current = connected && status.hasSynced && pending === 0;
  const label = !connected ? tr('nav.offline') : !status.hasSynced ? tr('nav.syncing') : pending > 0 ? tr('nav.sending', { count: pending }) : tr('nav.synced');
  if (current)
    return (
      <Text testID="sync-status" accessibilityLiveRegion="polite" style={styles.srOnly}>
        {label}
      </Text>
    );
  const dot = <View style={[styles.syncDot, { backgroundColor: !connected ? t.signal : t.accent }]} />;
  // Auf dem Handy nur der Punkt: der Vereinsname braucht den Platz. Der Text bleibt für Screenreader und Tests im Baum.
  if (compact)
    return (
      <View testID="sync-dot" style={styles.sync} accessibilityLiveRegion="polite" accessibilityLabel={tr('nav.syncLabel', { label })}>
        {dot}
        <Text testID="sync-status" style={styles.srOnly}>
          {label}
        </Text>
      </View>
    );
  return (
    <View style={styles.sync} accessibilityLiveRegion="polite">
      {dot}
      <Text testID="sync-status" style={{ color: t.mutedOnNavy, fontSize: FS.xs }}>
        {label}
      </Text>
    </View>
  );
}

/** Der Server des aktiven Vereins verlangt eine neuere App (`min_app_version`): dauerhaft sichtbar, bis aktualisiert ist. */
function UpdateBanner() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { active, requiredApp } = useClubs();
  const min = active ? requiredApp(active.host) : null;
  if (!min) return null;
  return (
    <View testID="update-banner" accessibilityRole="alert" style={[styles.offline, { backgroundColor: t.surface2 }]}>
      <Info size={16} color={t.danger} strokeWidth={1.8} />
      <Text style={{ color: t.text, fontSize: FS.sm, flex: 1 }}>{tr('nav.updateBanner', { min })}</Text>
    </View>
  );
}

/** Web: neue Fassung der App geladen; gewechselt wird erst auf Tippen, nicht mitten in der Sitzung (public/sw.js). */
function ReloadBanner() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { ready, reload } = useShellUpdate();
  if (!ready) return null;
  return (
    <View testID="reload-banner" accessibilityRole="alert" style={[styles.offline, { backgroundColor: t.surface2 }]}>
      <Info size={16} color={t.muted} strokeWidth={1.8} />
      <Text style={{ color: t.text, fontSize: FS.sm, flex: 1 }}>{tr('nav.reloadBanner')}</Text>
      <Pressable
        testID="reload-banner-button"
        onPress={reload}
        accessibilityRole="button"
        hitSlop={8}
        style={({ pressed, ...s }) => [(s as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
      >
        <Text style={{ color: t.text, fontSize: FS.sm, fontWeight: '700', textDecorationLine: 'underline' }}>{tr('nav.reload')}</Text>
      </Pressable>
    </View>
  );
}

function OfflineBanner() {
  const t = useTheme();
  const { t: tr } = useI18n();
  // Kurze Abbrüche und der erste Verbindungsaufbau zählen nicht (useConnected), sonst blinkt der Hinweis
  const connected = useConnected();
  // Während der Wartung sagt das Wartungs-Banner, warum keine Verbindung besteht
  const maintenance = useMaintenance().kind;
  if (connected || maintenance === 'active' || maintenance === 'overdue') return null;
  return (
    <View testID="offline-banner" accessibilityRole="alert" style={[styles.offline, { backgroundColor: t.surface2 }]}>
      <WifiOff size={16} color={t.muted} strokeWidth={1.8} />
      <Text style={{ color: t.text, fontSize: FS.sm, flex: 1 }}>{tr('nav.offlineBanner')}</Text>
    </View>
  );
}

/** Bekannter Code aus dem Katalog, sonst null. Die Nomen sind schon großgeschrieben, der Katalog hat keine Fälle. */
function rejectionText(tr: ReturnType<typeof useI18n>['t'], code: string | null, g: GroupTerms, event: GroupTerms, topic: GroupTerms): string | null {
  if (!code) return null;
  const got = tr(
    `errors.${code}`,
    {
      eventNom: cap(event.the.nom),
      eventAcc: event.this.acc,
      inGroup: g.in,
      thisGroup: g.this.dat,
      groupNom: cap(g.the.nom),
      topicNom: cap(topic.the.nom),
    },
    '\u0000',
  );
  return got === '\u0000' ? null : got;
}

interface ResultRow {
  id: string;
  name: string;
  ok: number;
  code: string | null;
  detail: string | null;
  result: string | null;
}

const inForeground = (s: string | null | undefined): boolean => s !== 'background' && s !== 'inactive';

/** Ergebnisse von Commands, die die Person wissen muss: Ablehnung oder Warteliste statt Platz. */
function ResultToasts() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const db = usePowerSync();
  const { data: all } = useQuery<ResultRow>(Q_UNSEEN_RESULTS);
  const space = useToastSpace();
  // Was ein offener Melde-Dialog selbst zeigt, erst nach dem Schließen
  const claimed = useClaimedResults();
  const data = useMemo(() => all.filter((r) => !claimed.has(r.id)), [all, claimed]);
  const messages = useMemo(
    () =>
      data
        .map((r) => {
          if (r.name === 'report.create') {
            const res = reportResult(r, locale);
            if (res.kind === 'noReviewer') return { id: r.id, text: tr('moderation.noReviewer.toast'), error: false, own: false };
            return res.kind === 'rejected' ? { id: r.id, text: tr('errors.reportPrefix', { text: res.text }), error: true, own: false } : null;
          }
          // Zusagen: der Server meldet das Ergebnis auch per Push, wenn das Gerät es nicht als gesehen meldet
          const own = r.name === 'commitment.set';
          if (!r.ok) return { id: r.id, text: rejectionText(tr, r.code, g, terms.event, terms.topic) ?? r.detail ?? tr('errors.failedShort'), error: true, own };
          const res = r.result ? JSON.parse(r.result) : null;
          if (own && res?.status === 'waitlist')
            return { id: r.id, text: tr('errors.waitlist', { eventNom: cap(terms.event.the.nom), pos: res.waitlist_pos }), error: false, own };
          return null;
        })
        .filter((m): m is { id: string; text: string; error: boolean; own: boolean } => m !== null),
    [data, g, terms, tr, locale],
  );

  // Erfolgreiche Ergebnisse ohne Hinweis sofort als gesehen markieren
  useEffect(() => {
    const silent = data.filter((r) => !messages.some((m) => m.id === r.id)).map((r) => r.id);
    if (silent.length) void db.execute(`UPDATE command_result SET seen = 1 WHERE id IN (${silent.map(() => '?').join(',')})`, silent);
  }, [data, db, messages]);

  // Hinweis zu einer Zusage bei geöffneter App angezeigt: dem Server melden, damit Push und Mail dazu entfallen
  // (Issue #7). Im Hintergrund (Tab verdeckt, Gerät gesperrt) zählt der Toast nicht, erst wenn die App wieder vorn ist.
  // iOS meldet beim Start kurz „unknown“: zählt wie vorn
  const [active, setActive] = useState(() => inForeground(AppState.currentState));
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(inForeground(s)));
    return () => sub.remove();
  }, []);
  const reported = useRef(new Set<string>());
  useEffect(() => {
    if (!active) return;
    const ids = messages.filter((m) => m.own && !reported.current.has(m.id)).map((m) => m.id);
    if (!ids.length) return;
    for (const id of ids) reported.current.add(id);
    void reportResultsSeen(db, ids);
  }, [active, db, messages]);

  if (!messages.length) return null;
  return (
    <View style={[styles.toasts, { bottom: 16 + space }]} pointerEvents="box-none">
      {messages.map((m) => (
        <Pressable
          key={m.id}
          testID="toast"
          accessibilityRole="alert"
          accessibilityHint={tr('nav.dismissHint')}
          onPress={() => void db.execute('UPDATE command_result SET seen = 1 WHERE id = ?', [m.id])}
          style={({ pressed, ...s }) => [
            styles.toast,
            { backgroundColor: m.error ? t.danger : t.waitlist },
            (s as { focused?: boolean }).focused && focusRing(t, true),
            pressed && { opacity: 0.85 },
          ]}
        >
          <Text style={{ color: t.dark ? t.onStatus : '#fff', fontWeight: '700', fontSize: FS.md }}>{m.text}</Text>
          <Text style={{ color: t.dark ? t.onStatus : '#fff', fontSize: FS.xs }}>{tr('nav.closeHint')}</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sidebar: { width: 276, paddingBottom: 16, gap: 8 },
  sideBrand: { padding: 20, paddingBottom: 12 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 },
  sideItem: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, minHeight: 44, borderRadius: INPUT_RADIUS },
  mark: { borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
  activeBar: { position: 'absolute', left: -12, top: 8, bottom: 8, width: 4, borderTopRightRadius: 2, borderBottomRightRadius: 2 },
  tabbar: { flexDirection: 'row', borderTopWidth: 1, paddingTop: 8 },
  tabItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3, minHeight: 52 },
  tabMark: { position: 'absolute', top: -8, alignSelf: 'center', width: 28, height: 3, borderBottomLeftRadius: 2, borderBottomRightRadius: 2 },
  sync: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  syncDot: { width: 8, height: 8, borderRadius: 4 },
  srOnly: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 },
  offline: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 16 },
  toasts: { position: 'absolute', left: 16, right: 16, bottom: 16, gap: 8, alignItems: 'center' },
  toast: { padding: 12, borderRadius: CARD_RADIUS, maxWidth: 520, width: '100%', gap: 2 },
});
