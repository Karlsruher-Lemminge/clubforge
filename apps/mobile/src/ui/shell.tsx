/**
 * App-Rahmen: fünf Reiter unten am Handy und Tablet, Seitenleiste in der Kopffarbe ab Desktop-Breite (900 px,
 * Breitenstufen in core `layout.ts`). Am Handy bringt der Seitenkopf
 * (`ScreenHeader`, `NavyHeader`) Logo, Sync-Status, Suche und Glocke selbst mit (Entwurf „Startblock“: eine Zeile mit
 * Logo, Titel und Knöpfen); der Rahmen liefert sie über `HeaderBrand`/`HeaderExtras`. Dazu der Verbindungsstatus und Hinweise zu
 * abgelehnten Commands (SPEC-v2 § 2.5: optimistisch, Server entscheidet).
 */
import { answerNotice, answerSummary, cap, DESKTOP_MIN, failedAnswers, type GroupTerms, parseAbout, Q_UNSEEN_RESULTS, Q_UNSENT, reportResult, reportResultsSeen } from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router, usePathname } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Pressable, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from './insets';

import { AnswerKeeper } from '../answers';
import { useBranding, useTerms } from '../clubs/branding';
import { useClubs } from '../clubs/context';
import { useConnected } from '../connection';
import { useAllTerms, useModules } from '../club-config';
import { useI18n } from '../i18n';
import { useIsClubAdmin, useUnreadNotifications, useUnreadTotal } from '../data';
import { setAppBadge, useShellUpdate } from '../pwa';
import { useSession } from '../session';
import { leave } from './back';
import { Logo, LogoTile } from './brand';
import { ClubLinks } from './club-links';
import { ClubSwitcher } from './club-switcher';
import { NoticeBanners, useMaintenance } from './banners';
import { Bell, Building, CalendarDays, ChevronDown, Contact, House, type IconType, Info, LogOut, MessageCircle, Search, Settings, User, Users, WifiOff, X } from './icons';
import { SidebarApps } from './extensions';
import { FAMILY, FS } from './fonts';
import { Badge, CHROME_TEXT_MAX, HeaderBrand, HeaderExtras, HeaderSearch, HeaderSync, IconButton, KeyboardRoom, Text } from './kit';
import { LeaveGuard } from './leave-guard';
import { LogoutGuard } from './logout-guard';
import { useClaimedResults } from './report';
import { RowAnswersHost } from './row-answers';
import { QuickSearchButton } from './quick-search';
import { pressTab } from './tab-again';
import { CARD_RADIUS, focusRing, INPUT_RADIUS, navBg, RADIUS, type Theme, useTheme } from './theme';
import { useToastSpace } from './toast-space';

interface NavItem {
  href: '/' | '/calendar' | '/chats' | '/club' | '/groups' | '/members' | '/profile' | '/admin';
  label: string;
  icon: IconType;
  /** Fest, nicht aus dem Label abgeleitet: E2E-Tests und Lesezeichen hängen daran. */
  testID: string;
  match: (p: string) => boolean;
}

const HOME: NavItem = { href: '/', label: 'Heute', icon: House, testID: 'nav-heute', match: (p) => p === '/' };
const CALENDAR: NavItem = { href: '/calendar', label: 'Kalender', icon: CalendarDays, testID: 'nav-kalender', match: (p) => /^\/(calendar|events|preview)(\/|$)/.test(p) };
const CHATS: NavItem = { href: '/chats', label: 'Chats', icon: MessageCircle, testID: 'nav-chats', match: (p) => p.startsWith('/chats') };
/** Handy und Tablet: ein Reiter für alles, was am Desktop einzeln in der Seitenleiste steht */
const CLUB: NavItem = { href: '/club', label: 'Verein', icon: Building, testID: 'nav-verein', match: (p) => /^\/(club|contacts|groups|members|news|info|admin)(\/|$)/.test(p) };
const GROUPS: NavItem = { href: '/groups', label: 'Gruppen', icon: Users, testID: 'nav-rudel', match: (p) => p.startsWith('/groups') };
const MEMBERS: NavItem = { href: '/members', label: 'Mitglieder', icon: Contact, testID: 'nav-verzeichnis', match: (p) => p.startsWith('/members') };
const PROFILE: NavItem = { href: '/profile', label: 'Profil', icon: User, testID: 'nav-profil', match: (p) => p.startsWith('/profile') };

const SEARCH = { href: '/search' as const, label: 'Suche', icon: Search, testID: 'nav-suche', match: (p: string) => p.startsWith('/search') };
const BELL = { href: '/notifications' as const, label: 'Benachrichtigungen', icon: Bell, testID: 'nav-glocke', match: (p: string) => p.startsWith('/notifications') };
/** Verwaltung (F-ADM): nur Vereins-Admins, in der Seitenleiste; am Handy über „Verein“ */
const ADMIN: NavItem = { href: '/admin', label: 'Verwaltung', icon: Settings, testID: 'nav-admin', match: (p) => p.startsWith('/admin') };

export function Shell({ children }: { children: ReactNode }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const path = usePathname();
  // Die Einführung steht für sich, ohne Seitenleiste und untere Leiste
  const bare = path === '/welcome';
  const wide = width >= DESKTOP_MIN && !bare;
  const { logout } = useSession();
  const unread = useUnreadTotal();
  const bell = useUnreadNotifications();
  const { multi, setCounts } = useClubs();
  const { data: queue, isLoading: queueLoading } = useQuery<{ n: number }>(Q_UNSENT);
  const unsent = queue[0]?.n ?? 0;
  const { club } = useSession();
  const g = useTerms();
  // Der Verein merkt sich die Zähler, damit sie die Vereinsliste auch zeigt, wenn seine Datenbank geschlossen ist
  useEffect(() => {
    if (multi && !queueLoading) setCounts(club.host, { unread, unsent });
  }, [multi, setCounts, club.host, unread, unsent, queueLoading]);
  // Installierte Web-App: ungelesene Glocken-Einträge am App-Symbol; beim Abmelden weg
  useEffect(() => setAppBadge(bell), [bell]);
  useEffect(() => () => setAppBadge(0), []);
  const terms = useAllTerms();
  const modules = useModules();
  const admin = useIsClubAdmin();

  // Begriffe des Vereins für Gruppen und Mitglieder; ohne Verzeichnis (Modul aus) kein Eintrag dafür
  const main: (NavItem | typeof SEARCH | typeof BELL)[] = [
    { ...HOME, label: tr('nav.today') },
    { ...CALENDAR, label: tr('nav.calendar') },
    { ...CHATS, label: tr('nav.chats') },
    { ...GROUPS, label: cap(g.other) },
    ...(modules.directory ? [{ ...MEMBERS, label: cap(terms.member.other) }] : []),
    { ...SEARCH, label: tr('nav.search') },
    { ...BELL, label: tr('nav.notifications') },
  ];
  const own: NavItem[] = [...(admin ? [{ ...ADMIN, label: tr('nav.admin') }] : []), { ...PROFILE, label: tr('nav.me') }];
  const side = (e: (typeof main)[number]) => (
    <SideItem key={e.testID} item={e} active={e.match(path)} t={t} count={e.testID === 'nav-chats' ? unread : e.testID === 'nav-glocke' ? bell : 0} />
  );
  const nav: NavItem[] = [
    { ...HOME, label: tr('nav.today') },
    { ...CALENDAR, label: tr('nav.calendar') },
    { ...CHATS, label: tr('nav.chats') },
    { ...CLUB, label: tr('nav.club') },
    { ...PROFILE, label: tr('nav.me') },
  ];
  // Ein Baum für schmal und breit: Dreht jemand das iPad oder zieht das Fenster breiter, bleibt die Seite mit allen Eingaben
  // stehen. Mit zwei getrennten Bäumen baute React sie neu auf, und ein halb ausgefülltes Formular war leer.
  return (
    <HeaderBrand.Provider value={wide ? null : <Brand t={t} size={40} compact />}>
    <HeaderExtras.Provider value={wide ? null : <MobileHeaderActions t={t} path={path} bell={bell} />}>
    <HeaderSync.Provider value={wide ? null : <SyncStatus t={t} compact />}>
    {/* Breit: Statusleiste auf einem Streifen in der Farbe der Seitenleiste, seitlich Platz für die Aussparung */}
    <View style={[styles.fill, { paddingTop: insets.top }, wide ? { flexDirection: 'row', backgroundColor: navBg(t), paddingLeft: insets.left } : { backgroundColor: t.bg }]}>
      {wide ? (
        <View style={[styles.sidebar, { paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View style={styles.sideBrand}>
            <Brand t={t} size={44} />
          </View>
          {/* In niedrigen Fenstern (auch Handy quer) scrollt nur die Mitte; Verein, Abgleich und „Abmelden“ bleiben erreichbar */}
          <SideScroll t={t}>
            <View accessibilityRole="menu" style={{ gap: 2, paddingHorizontal: 12 }}>
              {main.map(side)}
              {modules.integrations ? <SidebarApps /> : null}
              <View style={{ height: 10 }} />
              {own.map(side)}
            </View>
            <ClubLinks variant="sidebar" />
          </SideScroll>
          <SyncStatus t={t} />
          <View style={{ paddingHorizontal: 12 }}>
            <Pressable
              testID="logout"
              onPress={() => void logout()}
              accessibilityRole="button"
              style={({ pressed, ...s }) => [styles.sideItem, (s as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}
            >
              <LogOut size={20} color={t.mutedOnNavy} strokeWidth={1.8} />
              <Text style={{ color: t.mutedOnNavy, fontSize: FS.md, fontWeight: '700' }}>{tr('nav.logout')}</Text>
            </Pressable>
          </View>
        </View>
      ) : (
        <StatusBar style={t.dark ? 'light' : 'dark'} />
      )}
      <KeyboardRoom style={{ backgroundColor: t.bg, paddingLeft: wide ? 0 : insets.left, paddingRight: insets.right, paddingBottom: wide || bare ? insets.bottom : 0 }}>
        <UpdateBanner />
        <ReloadBanner />
        <OfflineBanner />
        <NoticeBanners />
        {/* Auf der Seite „Suche“ steht das Feld schon da */}
        <HeaderSearch.Provider value={wide && !SEARCH.match(path) ? <QuickSearchButton /> : null}>
          <RowAnswersHost>
            <View style={styles.fill}>{children}</View>
          </RowAnswersHost>
        </HeaderSearch.Provider>
        <ResultToasts />
        <AnswerKeeper />
        <LogoutGuard />
        <LeaveGuard />
      </KeyboardRoom>
      {wide || bare ? null : (
        <View
          style={[styles.tabbar, { backgroundColor: navBg(t), borderTopColor: t.dark ? t.divider : navBg(t), paddingLeft: insets.left, paddingRight: insets.right, paddingBottom: Math.max(insets.bottom, 6) }]}
          accessibilityRole="tablist"
        >
          {nav.map((e) => (
            <TabItem key={e.testID} item={e} active={e.match(path)} t={t} count={e.testID === 'nav-chats' ? unread : 0} />
          ))}
        </View>
      )}
    </View>
    </HeaderSync.Provider>
    </HeaderExtras.Provider>
    </HeaderBrand.Provider>
  );
}

/** Sync-Status, Suche und Glocke: rechts im Kopf jeder Seite (Handy). Auf Detailseiten liegt der Kopf auf der Kopffarbe. */
function MobileHeaderActions({ t, path, bell }: { t: Theme; path: string; bell: number }) {
  const { t: tr } = useI18n();
  return (
    <>
      <SyncStatus t={t} compact />
      <IconButton testID={SEARCH.testID} icon={Search} label={tr('nav.search')} onPress={() => leave(() => router.push(SEARCH.href))} active={SEARCH.match(path)} />
      <IconButton testID={BELL.testID} icon={Bell} label={tr('nav.notifications')} count={bell} onPress={() => leave(() => router.push(BELL.href))} active={BELL.match(path)} />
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
    <View style={[styles.brand, { gap: 4 }]}>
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

/** Mitte der Seitenleiste; liegt darunter noch etwas, sagt es ein Pfeil am unteren Rand, der auch dorthin scrollt. */
function SideScroll({ t, children }: { t: Theme; children: ReactNode }) {
  const { t: tr } = useI18n();
  const ref = useRef<ScrollView>(null);
  const at = useRef({ y: 0, view: 0, content: 0 });
  const [more, setMore] = useState(false);
  const measure = (part: Partial<typeof at.current>) => {
    Object.assign(at.current, part);
    const { y, view, content } = at.current;
    setMore(view > 0 && content - view - y > 8);
  };
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <ScrollView
        ref={ref}
        testID="nav-scroll"
        style={{ flex: 1 }}
        contentContainerStyle={{ gap: 8 }}
        alwaysBounceVertical={false}
        scrollEventThrottle={50}
        onScroll={(e) => measure({ y: e.nativeEvent.contentOffset.y })}
        onLayout={(e) => measure({ view: e.nativeEvent.layout.height })}
        onContentSizeChange={(_w, h) => measure({ content: h })}
      >
        {children}
      </ScrollView>
      {more ? (
        <Pressable
          testID="nav-more"
          accessibilityRole="button"
          accessibilityLabel={tr('nav.more')}
          onPress={() => ref.current?.scrollTo({ y: at.current.y + at.current.view * 0.8, animated: true })}
          style={({ pressed, ...s }) => [styles.sideMore, { backgroundColor: navBg(t) }, (s as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}
        >
          <ChevronDown size={18} color={t.onNavy} strokeWidth={2.2} />
        </Pressable>
      ) : null}
    </View>
  );
}

function SideItem({ item, active, t, count }: { item: NavItem | typeof SEARCH | typeof BELL; active: boolean; t: Theme; count: number }) {
  const Icon = item.icon;
  const path = usePathname();
  return (
    <Pressable
      testID={item.testID}
      accessibilityRole="link"
      accessibilityState={{ selected: active }}
      {...{ 'aria-current': active ? 'page' : undefined }}
      onPress={() => pressTab(path, item.href)}
      style={({ pressed, ...s }) => [
        styles.sideItem,
        active && { backgroundColor: 'rgba(255,255,255,0.08)' },
        (s as { focused?: boolean }).focused && focusRing(t, true),
        pressed && { opacity: 0.7 },
      ]}
    >
      {active ? <View style={[styles.activeBar, { backgroundColor: t.accent }]} /> : null}
      <Icon size={20} color={active ? t.onNavy : t.mutedOnNavy} strokeWidth={active ? 2 : 1.8} />
      {/* Zwei Zeilen: „Benachrichtigungen“ mit Zähler passt bei „Gut lesbar“ nicht in eine */}
      <Text numberOfLines={2} style={{ flex: 1, color: active ? t.onNavy : t.mutedOnNavy, fontSize: FS.md, fontWeight: '700' }}>
        {item.label}
      </Text>
      {count > 0 ? <Badge testID={item.testID === 'nav-chats' ? 'chats-badge' : undefined} count={count} /> : null}
    </Pressable>
  );
}

function TabItem({ item, active, t, count }: { item: NavItem; active: boolean; t: Theme; count: number }) {
  const Icon = item.icon;
  const path = usePathname();
  const { t: tr } = useI18n();
  // Wie die Seitenleiste auf der Kopffarbe: aktiv im Akzent, sonst gedämpft.
  const color = active ? t.accent : t.dark ? t.muted : t.mutedOnNavy;
  return (
    <Pressable
      testID={item.testID}
      accessibilityRole="tab"
      accessibilityLabel={count ? tr('nav.unread', { label: item.label, count }) : item.label}
      // react-native-web gibt accessibilityState nicht als aria-selected aus
      aria-selected={active}
      onPress={() => pressTab(path, item.href)}
      style={({ pressed, ...s }) => [styles.tabItem, (s as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
    >
      <View>
        <Icon size={22} color={color} strokeWidth={active ? 2 : 1.8} />
        {count > 0 ? <Badge testID="chats-badge" count={count} style={{ position: 'absolute', top: -6, left: 12 }} /> : null}
      </View>
      {/* Fünf Reiter teilen sich die Breite: große Schrift nur begrenzt, der Name steht auch im Screenreader-Text */}
      <Text numberOfLines={1} maxFontSizeMultiplier={CHROME_TEXT_MAX} style={{ color, fontSize: FS.xs, fontWeight: '500' }}>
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
  about: string | null;
}

/** Höchstens so viele Hinweise zugleich; geschlossene machen den nächsten Platz. */
const MAX_NOTICES = 2;

interface Notice {
  /** Ergebnisse, die der Hinweis zusammenfasst; Schließen und Antippen erledigen alle */
  ids: string[];
  text: string;
  error: boolean;
  own: boolean;
  /** Ziel beim Antippen; ohne Ziel schließt es nur */
  open?: 'bell' | { occurrence: string };
}

const inForeground = (s: string | null | undefined): boolean => s !== 'background' && s !== 'inactive';

/** Ergebnisse von Commands, die die Person wissen muss: Ablehnung oder Warteliste statt Platz. */
/** So lange am Termin sichtbar, gilt ein Hinweis zur Warteliste als gesehen */
const SEEN_HERE_MS = 3000;

function ResultToasts() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const db = usePowerSync();
  const { data: unseen } = useQuery<ResultRow>(Q_UNSEEN_RESULTS);
  // Am Termin gesehen und schon so gespeichert: steht noch, bis jemand den Hinweis schließt oder die Seite verlässt
  const [kept, setKept] = useState<ResultRow[]>([]);
  const all = useMemo(() => (kept.length ? [...kept.filter((k) => !unseen.some((r) => r.id === k.id)), ...unseen] : unseen), [kept, unseen]);
  const space = useToastSpace();
  const path = usePathname();
  // Was ein offener Melde-Dialog selbst zeigt, erst nach dem Schließen
  const claimed = useClaimedResults();
  const data = useMemo(() => all.filter((r) => !claimed.has(r.id)), [all, claimed]);
  const messages = useMemo<Notice[]>(() => {
    const eventNom = cap(terms.event.the.nom);
    const rejected = (r: ResultRow) => rejectionText(tr, r.code, g, terms.event, terms.topic) ?? r.detail ?? tr('errors.failedShort');
    const { answers, rest } = failedAnswers(data);
    const out: Notice[] = [];
    // Eigene Antworten, die nicht ankamen: ab zweien ein Hinweis, die Einzelheiten stehen in der Glocke
    if (answers.length > 1) out.push({ ids: answers.flatMap((a) => a.ids), own: true, open: 'bell', ...answerSummary(answers.map((a) => a.last), locale) });
    else
      for (const { last, ids } of answers) {
        const n = answerNotice(last, locale, eventNom, last.ok ? '' : rejected(last));
        const about = parseAbout(last.about);
        if (n) out.push({ ids, own: true, open: about?.title && last.code !== 'not_found' ? { occurrence: about.id } : 'bell', ...n });
      }
    for (const r of rest) {
      const ids = [r.id];
      if (r.name === 'report.create') {
        const res = reportResult(r, locale);
        if (res.kind === 'noReviewer') out.push({ ids, text: tr('moderation.noReviewer.toast'), error: false, own: false });
        else if (res.kind === 'rejected') out.push({ ids, text: tr('errors.reportPrefix', { text: res.text }), error: true, own: false });
      } else if (r.name === 'commitment.set') {
        // Zusagen: der Server meldet das Ergebnis auch per Push, wenn das Gerät es nicht als gesehen meldet
        const n = answerNotice(r, locale, eventNom, r.ok ? '' : rejected(r));
        if (n) out.push({ ids, own: true, ...n });
      } else if (!r.ok) out.push({ ids, text: rejected(r), error: true, own: false });
    }
    return out;
  }, [data, g, terms, tr, locale]);

  const store = useCallback((ids: string[]) => db.execute(`UPDATE command_result SET seen = 1 WHERE id IN (${ids.map(() => '?').join(',')})`, ids), [db]);
  const markSeen = useCallback(
    async (ids: string[]) => {
      await store(ids);
      setKept((cur) => (cur.some((r) => ids.includes(r.id)) ? cur.filter((r) => !ids.includes(r.id)) : cur));
    },
    [store],
  );
  // Erfolgreiche Ergebnisse ohne Hinweis sofort als gesehen markieren
  useEffect(() => {
    const shown = new Set(messages.flatMap((m) => m.ids));
    const silent = data.filter((r) => !shown.has(r.id)).map((r) => r.id);
    if (silent.length) void markSeen(silent);
  }, [data, markSeen, messages]);

  const press = async (m: Notice) => {
    await markSeen(m.ids);
    if (!m.open) return;
    // Der Termin kann seit dem Hinweis vom Gerät verschwunden sein: Dann weiß nur noch die Glocke davon
    const there = m.open !== 'bell' && (await db.getOptional('SELECT id FROM occurrence WHERE id = ?', [m.open.occurrence]));
    const href = m.open !== 'bell' && there ? `/events/${m.open.occurrence}` : BELL.href;
    if (path !== href) leave(() => router.push(href as never));
  };

  // Hinweis zu einer Zusage bei geöffneter App angezeigt: dem Server melden, damit Push und Mail dazu entfallen
  // (Issue #7). Im Hintergrund (Tab verdeckt, Gerät gesperrt) zählt der Toast nicht, erst wenn die App wieder vorn ist.
  // iOS meldet beim Start kurz „unknown“: zählt wie vorn
  const [active, setActive] = useState(() => inForeground(AppState.currentState));
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(inForeground(s)));
    return () => sub.remove();
  }, []);
  // Die Warteliste steht auch am Termin selbst: Wer ihn offen hat, weiß Bescheid, nach einem Neustart käme der Hinweis sonst wieder
  const here = messages.filter((m) => !m.error && !!m.open && m.open !== 'bell' && path === `/events/${m.open.occurrence}`).flatMap((m) => m.ids).join();
  useEffect(() => {
    if (!active || !here) return;
    const timer = setTimeout(() => {
      const ids = here.split(',');
      setKept(data.filter((r) => ids.includes(r.id)));
      void store(ids);
    }, SEEN_HERE_MS);
    return () => clearTimeout(timer);
  }, [active, here]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setKept((cur) => (cur.length ? [] : cur)), [path]);
  // Eine abgelehnte Aktion ergibt nur dort Sinn, wo sie passiert ist: Wer sie lesen konnte und weitergeht, nimmt sie nicht mit
  const stale = messages.filter((m) => m.error && !m.own).flatMap((m) => m.ids).join();
  const read = useRef(new Set<string>());
  useEffect(() => {
    if (!active || !stale) return;
    const timer = setTimeout(() => {
      for (const id of stale.split(',')) read.current.add(id);
    }, SEEN_HERE_MS);
    return () => clearTimeout(timer);
  }, [active, stale]);
  useEffect(() => {
    const ids = [...read.current];
    read.current.clear();
    if (ids.length) void store(ids);
  }, [path, store]);
  const reported = useRef(new Set<string>());
  useEffect(() => {
    if (!active) return;
    const ids = messages.filter((m) => m.own).flatMap((m) => m.ids).filter((id) => !reported.current.has(id));
    if (!ids.length) return;
    for (const id of ids) reported.current.add(id);
    void reportResultsSeen(db, ids);
  }, [active, db, messages]);

  if (!messages.length) return null;
  const more = messages.length - MAX_NOTICES;
  const ink = t.dark ? t.onStatus : '#fff';
  return (
    <View style={[styles.toasts, { bottom: 16 + space }]} pointerEvents="box-none">
      <ScrollView style={styles.toastScroll} contentContainerStyle={{ gap: 8 }} keyboardShouldPersistTaps="handled">
        {messages.slice(0, MAX_NOTICES).map((m, i) => {
          const hint = !m.open ? tr('nav.closeHint') : m.open === 'bell' ? tr('nav.openBell') : tr('nav.openEvent', { eventAcc: terms.event.the.acc });
          return (
            <View key={m.ids[0]} testID="toast" accessibilityRole="alert" style={[styles.toast, { backgroundColor: m.error ? t.danger : t.waitlist }]}>
              <Pressable
                testID="toast-open"
                accessibilityRole="button"
                onPress={() => void press(m)}
                style={({ pressed, ...s }) => [styles.toastBody, (s as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.85 }]}
              >
                <Text style={{ color: ink, fontWeight: '700', fontSize: FS.md }}>{m.text}</Text>
                <Text style={{ color: ink, fontSize: FS.xs }}>{hint}</Text>
                {more > 0 && i === MAX_NOTICES - 1 ? (
                  <Text testID="toast-more" style={{ color: ink, fontSize: FS.xs }}>
                    {tr('nav.moreNotices', { count: more })}
                  </Text>
                ) : null}
              </Pressable>
              <Pressable
                testID="toast-close"
                accessibilityRole="button"
                accessibilityLabel={tr('common.close')}
                accessibilityHint={tr('nav.dismissHint')}
                onPress={() => void markSeen(m.ids)}
                style={({ pressed, ...s }) => [styles.toastClose, (s as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}
              >
                <X size={20} color={ink} strokeWidth={2} />
              </Pressable>
            </View>
          );
        })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sidebar: { flexShrink: 0, width: 276, gap: 8 },
  sideBrand: { padding: 20, paddingBottom: 12 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 },
  sideMore: { position: 'absolute', left: 0, right: 0, bottom: 0, height: 44, alignItems: 'center', justifyContent: 'center', borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.2)' },
  sideItem: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, minHeight: 44, borderRadius: INPUT_RADIUS },
  mark: { borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
  activeBar: { position: 'absolute', left: -12, top: 8, bottom: 8, width: 4, borderTopRightRadius: 2, borderBottomRightRadius: 2 },
  tabbar: { flexDirection: 'row', borderTopWidth: 1, paddingTop: 8 },
  tabItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3, minHeight: 52 },
  sync: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  syncDot: { width: 8, height: 8, borderRadius: 4 },
  srOnly: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 },
  offline: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 16 },
  // Höchstens die untere Hälfte: Kopf und Navigation bleiben auch mit großer Schrift frei
  toasts: { position: 'absolute', left: 16, right: 16, bottom: 16, maxHeight: '50%', alignItems: 'center' },
  toastScroll: { flexGrow: 0, flexShrink: 1, maxWidth: 520, width: '100%' },
  toast: { flexDirection: 'row', alignItems: 'flex-start', borderRadius: CARD_RADIUS },
  toastBody: { flex: 1, minWidth: 0, minHeight: 44, justifyContent: 'center', gap: 2, paddingVertical: 12, paddingLeft: 12, borderRadius: CARD_RADIUS },
  toastClose: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: CARD_RADIUS },
});
