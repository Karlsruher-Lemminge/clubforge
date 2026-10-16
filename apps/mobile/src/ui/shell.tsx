/**
 * App-Rahmen: fünf Tabs unten am Handy, Navy-Seitenleiste ab 900 px (Mockup Desktop-Ansicht). Suche und Glocke sind
 * Knöpfe in der Kopfleiste (Handy) bzw. Einträge in der Seitenleiste. Dazu der Verbindungsstatus und Hinweise zu
 * abgelehnten Commands (SPEC-v2 § 2.5: optimistisch, Server entscheidet).
 */
import { cap, type GroupTerms, Q_UNSEEN_RESULTS, reportResult } from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { router, usePathname } from 'expo-router';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useBranding, useTerms } from '../clubs/branding';
import { useClubs } from '../clubs/context';
import { useAllTerms, useModules } from '../club-config';
import { useIsClubAdmin, useUnreadNotifications, useUnreadTotal } from '../data';
import { useSession } from '../session';
import { Logo } from './brand';
import { ClubLinks } from './club-links';
import { ClubSwitcher } from './club-switcher';
import { NoticeBanners, useMaintenance } from './banners';
import { Bell, CalendarDays, ChevronDown, Contact, type IconType, Info, LogOut, MessageCircle, Search, Settings, User, Users, WifiOff } from './icons';
import { FAMILY, FS } from './fonts';
import { Badge, HeaderExtras, IconButton, Text } from './kit';
import { useClaimedResults } from './report';
import { focusRing, type Theme, useTheme } from './theme';

interface NavItem {
  href: '/' | '/chats' | '/rudel' | '/verzeichnis' | '/profil' | '/admin';
  label: string;
  icon: IconType;
  /** Fest, nicht aus dem Label abgeleitet: E2E-Tests und Lesezeichen hängen daran. */
  testID: string;
  match: (p: string) => boolean;
}

const NAV: NavItem[] = [
  { href: '/', label: 'Kalender', icon: CalendarDays, testID: 'nav-kalender', match: (p) => p === '/' || p.startsWith('/termin') },
  { href: '/chats', label: 'Chats', icon: MessageCircle, testID: 'nav-chats', match: (p) => p.startsWith('/chats') },
  { href: '/rudel', label: 'Gruppen', icon: Users, testID: 'nav-rudel', match: (p) => p.startsWith('/rudel') },
  { href: '/verzeichnis', label: 'Mitglieder', icon: Contact, testID: 'nav-verzeichnis', match: (p) => p.startsWith('/verzeichnis') },
  { href: '/profil', label: 'Profil', icon: User, testID: 'nav-profil', match: (p) => p.startsWith('/profil') },
];

const SEARCH = { href: '/suche' as const, label: 'Suche', icon: Search, testID: 'nav-suche', match: (p: string) => p.startsWith('/suche') };
const BELL = { href: '/glocke' as const, label: 'Benachrichtigungen', icon: Bell, testID: 'nav-glocke', match: (p: string) => p.startsWith('/glocke') };
/** Verwaltung (F-ADM): nur Vereins-Admins, in der Seitenleiste; am Handy über das Profil */
const ADMIN: NavItem = { href: '/admin', label: 'Verwaltung', icon: Settings, testID: 'nav-admin', match: (p) => p.startsWith('/admin') };

/** Alles außer den Tab-Wurzeln ist eine Detailseite mit eigener Navy-Kopfzeile (NavyHeader): dort entfällt die Kopfleiste des Rahmens. */
const ROOTS = ['/', '/chats', '/rudel', '/verzeichnis', '/profil', '/suche', '/glocke'];

export function Shell({ children }: { children: ReactNode }) {
  const t = useTheme();
  const wide = useWindowDimensions().width >= 900;
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const { logout } = useSession();
  const unread = useUnreadTotal();
  const bell = useUnreadNotifications();
  const ownHeader = !ROOTS.includes(path);
  const { multi, setUnread } = useClubs();
  const { club } = useSession();
  const g = useTerms();
  // Der Verein merkt sich den Zähler, damit ihn die Vereinsliste auch zeigt, wenn seine Datenbank geschlossen ist
  useEffect(() => {
    if (multi) setUnread(club.host, unread);
  }, [multi, setUnread, club.host, unread]);
  const terms = useAllTerms();
  const modules = useModules();
  const admin = useIsClubAdmin();
  // Begriffe des Vereins für Gruppen und Mitglieder; ohne Verzeichnis (Modul aus) kein Tab dafür
  const nav = useMemo(
    () =>
      NAV.filter((n) => n.testID !== 'nav-verzeichnis' || modules.directory).map((n) =>
        n.testID === 'nav-rudel' ? { ...n, label: g.other } : n.testID === 'nav-verzeichnis' ? { ...n, label: terms.member.other } : n,
      ),
    [g.other, terms.member.other, modules.directory],
  );

  if (wide) {
    const profile = nav[nav.length - 1];
    const entries: (NavItem | typeof SEARCH | typeof BELL)[] = [...nav.slice(0, -1), SEARCH, BELL, ...(admin ? [ADMIN] : []), profile];
    return (
      <View style={[styles.fill, { flexDirection: 'row', backgroundColor: t.bg }]}>
        <View style={[styles.sidebar, { backgroundColor: t.navy }]}>
          <View style={styles.sideBrand}>
            <Brand t={t} size={44} />
          </View>
          <View accessibilityRole="menu" style={{ gap: 2, paddingHorizontal: 12 }}>
            {entries.map((n) => (
              <SideItem key={n.testID} item={n} active={n.match(path)} t={t} count={n.testID === 'nav-chats' ? unread : n.testID === 'nav-glocke' ? bell : 0} />
            ))}
          </View>
          <ClubLinks variant="sidebar" />
          <View style={{ flex: 1 }} />
          <SyncStatus t={t} />
          <View style={{ paddingHorizontal: 12 }}>
            <Pressable
              testID="logout"
              onPress={() => void logout()}
              accessibilityRole="button"
              style={({ pressed, ...s }) => [styles.sideItem, (s as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}
            >
              <LogOut size={20} color={t.mutedOnNavy} strokeWidth={1.8} />
              <Text style={{ color: t.mutedOnNavy, fontSize: FS.md, fontWeight: '700' }}>Abmelden</Text>
            </Pressable>
          </View>
        </View>
        <View style={styles.fill}>
          <UpdateBanner />
          <OfflineBanner />
          <NoticeBanners />
          {children}
          <ResultToasts />
        </View>
      </View>
    );
  }
  return (
    // Der Streifen über der Kopfleiste (Statusleiste) ist Navy, auch wenn die Seite eine eigene Navy-Kopfzeile trägt
    <HeaderExtras.Provider value={<MobileHeaderActions t={t} path={path} bell={bell} />}>
    <View style={[styles.fill, { backgroundColor: t.navy, paddingTop: insets.top }]}>
      {ownHeader ? null : (
        <View style={[styles.topbar, { backgroundColor: t.navy }]}>
          <Brand t={t} size={36} />
          <View style={{ flex: 1 }} />
          <MobileHeaderActions t={t} path={path} bell={bell} />
        </View>
      )}
      <View style={[styles.fill, { backgroundColor: t.bg }]}>
        <UpdateBanner />
        <OfflineBanner />
        <NoticeBanners />
        <View style={styles.fill}>{children}</View>
        <ResultToasts />
      </View>
      <View style={[styles.tabbar, { backgroundColor: t.surface, borderTopColor: t.border, paddingBottom: Math.max(insets.bottom, 6) }]} accessibilityRole="tablist">
        {nav.map((n) => (
          <TabItem key={n.testID} item={n} active={n.match(path)} t={t} count={n.testID === 'nav-chats' ? unread : 0} />
        ))}
      </View>
    </View>
    </HeaderExtras.Provider>
  );
}

/** Sync-Status, Suche und Glocke: in der Kopfleiste der Tab-Seiten und rechts in jeder Navy-Kopfzeile (Handy). */
function MobileHeaderActions({ t, path, bell }: { t: Theme; path: string; bell: number }) {
  return (
    <>
      <SyncStatus t={t} compact />
      <IconButton testID={SEARCH.testID} icon={Search} label="Suche" onNavy onPress={() => router.push(SEARCH.href)} active={SEARCH.match(path)} />
      <IconButton testID={BELL.testID} icon={Bell} label="Benachrichtigungen" onNavy count={bell} onPress={() => router.push(BELL.href)} active={BELL.match(path)} />
    </>
  );
}

/** Logo und Name des aktiven Vereins; mit mehreren Vereinen öffnet ein Tipp den Vereinswechsel. */
function Brand({ t, size }: { t: Theme; size: number }) {
  const { multi } = useClubs();
  const brand = useBranding();
  const [open, setOpen] = useState(false);
  // Lange Namen: kleiner und zweizeilig statt mit „…“ gekürzt (auch bei 390 px bis etwa 22 Zeichen ganz sichtbar)
  const long = brand.name.length > 14;
  const content = (
    <View style={styles.brand}>
      <Logo size={size} />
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
        accessibilityLabel={`${brand.name}, Verein wechseln`}
        onPress={() => setOpen(true)}
        style={({ pressed, ...s }) => [{ minHeight: 44, justifyContent: 'center', borderRadius: 10, flexShrink: 1 }, (s as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}
      >
        {content}
      </Pressable>
      <ClubSwitcher visible={open} onClose={() => setOpen(false)} />
    </>
  );
}

function SideItem({ item, active, t, count }: { item: NavItem | typeof SEARCH | typeof BELL; active: boolean; t: Theme; count: number }) {
  const Icon = item.icon;
  return (
    <Pressable
      testID={item.testID}
      accessibilityRole="link"
      accessibilityState={{ selected: active }}
      onPress={() => router.navigate(item.href)}
      style={({ pressed, ...s }) => [
        styles.sideItem,
        active && { backgroundColor: 'rgba(255,255,255,0.08)' },
        (s as { focused?: boolean }).focused && focusRing(t, true),
        pressed && { opacity: 0.7 },
      ]}
    >
      {active ? <View style={[styles.activeBar, { backgroundColor: t.accent }]} /> : null}
      <Icon size={20} color={active ? t.onNavy : t.mutedOnNavy} strokeWidth={active ? 2 : 1.8} />
      <Text numberOfLines={1} style={{ flex: 1, color: active ? t.onNavy : t.mutedOnNavy, fontSize: FS.md, fontWeight: active ? '900' : '700' }}>
        {item.label}
      </Text>
      {count > 0 ? <Badge testID={item.testID === 'nav-chats' ? 'chats-badge' : undefined} count={count} /> : null}
    </Pressable>
  );
}

function TabItem({ item, active, t, count }: { item: NavItem; active: boolean; t: Theme; count: number }) {
  const Icon = item.icon;
  const color = active ? t.primary : t.muted;
  return (
    <Pressable
      testID={item.testID}
      accessibilityRole="tab"
      accessibilityLabel={count ? `${item.label}, ${count} ungelesen` : item.label}
      accessibilityState={{ selected: active }}
      onPress={() => router.navigate(item.href)}
      style={({ pressed, ...s }) => [styles.tabItem, (s as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}
    >
      <View>
        <Icon size={22} color={color} strokeWidth={active ? 2 : 1.8} />
        {count > 0 ? <Badge testID="chats-badge" count={count} style={{ position: 'absolute', top: -6, left: 12 }} /> : null}
      </View>
      <Text numberOfLines={1} style={{ color, fontSize: 11, fontWeight: active ? '900' : '700' }}>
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
  const { data } = useQuery<{ n: number }>('SELECT count(*) AS n FROM pending_command');
  const pending = data[0]?.n ?? 0;
  const current = status.connected && status.hasSynced && pending === 0;
  const label = !status.connected ? 'offline' : !status.hasSynced ? 'synchronisiert …' : pending > 0 ? `sendet ${pending}` : 'aktuell';
  if (current)
    return (
      <Text testID="sync-status" accessibilityLiveRegion="polite" style={styles.srOnly}>
        {label}
      </Text>
    );
  const dot = <View style={[styles.syncDot, { backgroundColor: !status.connected ? t.signal : t.accent }]} />;
  // Auf dem Handy nur der Punkt: der Vereinsname braucht den Platz. Der Text bleibt für Screenreader und Tests im Baum.
  if (compact)
    return (
      <View testID="sync-dot" style={styles.sync} accessibilityLiveRegion="polite" accessibilityLabel={`Synchronisation: ${label}`}>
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
  const { active, requiredApp } = useClubs();
  const min = active ? requiredApp(active.host) : null;
  if (!min) return null;
  return (
    <View testID="update-banner" accessibilityRole="alert" style={[styles.offline, { backgroundColor: t.surface2 }]}>
      <Info size={16} color={t.danger} strokeWidth={1.8} />
      <Text style={{ color: t.text, fontSize: FS.sm, flex: 1 }}>
        Bitte App aktualisieren: Dieser Verein verlangt mindestens Version {min}. Bis dahin funktioniert nicht alles.
      </Text>
    </View>
  );
}

function OfflineBanner() {
  const t = useTheme();
  const status = useStatus();
  // Während der Wartung sagt das Wartungs-Banner, warum keine Verbindung besteht
  const maintenance = useMaintenance().kind;
  // Erst nach dem ersten Verbindungsversuch anzeigen, sonst blinkt der Hinweis beim Start
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setArmed(true), 3000);
    return () => clearTimeout(id);
  }, []);
  if (status.connected || !armed || maintenance === 'active' || maintenance === 'overdue') return null;
  return (
    <View testID="offline-banner" accessibilityRole="alert" style={[styles.offline, { backgroundColor: t.surface2 }]}>
      <WifiOff size={16} color={t.muted} strokeWidth={1.8} />
      <Text style={{ color: t.text, fontSize: FS.sm, flex: 1 }}>
        Offline – du siehst den letzten Stand. Zusagen und Nachrichten werden gesendet, sobald du wieder online bist.
      </Text>
    </View>
  );
}

const rejection = (g: GroupTerms, E: GroupTerms, T: GroupTerms): Record<string, string> => ({
  capacity_full: `${cap(E.the.nom)} ist leider voll.`,
  rsvp_closed: 'Die Anmeldefrist ist abgelaufen.',
  occurrence_cancelled: `${cap(E.the.nom)} wurde abgesagt.`,
  ride_full: 'Die Fahrt ist inzwischen voll.',
  guests_full: 'Für weitere Gäste ist kein Platz mehr frei.',
  maybe_not_allowed: `„Vielleicht“ ist für ${E.this.acc} nicht möglich.`,
  forbidden: 'Dafür fehlt dir die Berechtigung.',
  not_found: 'Das gibt es nicht mehr.',
  last_admin: `Es muss mindestens eine Admin ${g.in} bleiben.`,
  cannot_leave: `Aus ${g.this.dat} kann man nicht austreten.`,
  rudel_archived: `${cap(g.the.nom)} ist archiviert.`,
  already_decided: 'Die Anfrage ist schon entschieden.',
  blocked: 'Diese Person kannst du nicht anschreiben.',
  locked: `${cap(T.the.nom)} ist gesperrt.`,
  invalid_mention: 'Erwähnt werden können nur Personen, die die Unterhaltung lesen.',
  too_many_participants: 'Eine Unterhaltung hat höchstens 10 Personen.',
  message_deleted: 'Die Nachricht wurde gelöscht.',
  not_a_group: 'Das geht nur in Unterhaltungen mit mehreren Personen.',
});

interface ResultRow {
  id: string;
  name: string;
  ok: number;
  code: string | null;
  detail: string | null;
  result: string | null;
}

/** Ergebnisse von Commands, die die Person wissen muss: Ablehnung oder Warteliste statt Platz. */
function ResultToasts() {
  const t = useTheme();
  const g = useTerms();
  const terms = useAllTerms();
  const db = usePowerSync();
  const { data: all } = useQuery<ResultRow>(Q_UNSEEN_RESULTS);
  // Was ein offener Melde-Dialog selbst zeigt, erst nach dem Schließen
  const claimed = useClaimedResults();
  const data = useMemo(() => all.filter((r) => !claimed.has(r.id)), [all, claimed]);
  const messages = useMemo(
    () =>
      data
        .map((r) => {
          if (r.name === 'report.create') {
            const res = reportResult(r);
            return res.kind === 'rejected' ? { id: r.id, text: `Deine Meldung wurde nicht angenommen: ${res.text}`, error: true } : null;
          }
          if (!r.ok) return { id: r.id, text: rejection(g, terms.event, terms.topic)[r.code ?? ''] ?? r.detail ?? 'Das hat nicht geklappt.', error: true };
          const res = r.result ? JSON.parse(r.result) : null;
          if (r.name === 'commitment.set' && res?.status === 'waitlist')
            return { id: r.id, text: `${cap(terms.event.the.nom)} ist voll – du stehst auf der Warteliste (Platz ${res.waitlist_pos}).`, error: false };
          return null;
        })
        .filter((m): m is { id: string; text: string; error: boolean } => m !== null),
    [data, g, terms],
  );

  // Erfolgreiche Ergebnisse ohne Hinweis sofort als gesehen markieren
  useEffect(() => {
    const silent = data.filter((r) => !messages.some((m) => m.id === r.id)).map((r) => r.id);
    if (silent.length) void db.execute(`UPDATE command_result SET seen = 1 WHERE id IN (${silent.map(() => '?').join(',')})`, silent);
  }, [data, db, messages]);

  if (!messages.length) return null;
  return (
    <View style={styles.toasts} pointerEvents="box-none">
      {messages.map((m) => (
        <Pressable
          key={m.id}
          testID="toast"
          accessibilityRole="alert"
          accessibilityHint="Schließt den Hinweis"
          onPress={() => void db.execute('UPDATE command_result SET seen = 1 WHERE id = ?', [m.id])}
          style={({ pressed, ...s }) => [
            styles.toast,
            { backgroundColor: m.error ? t.danger : t.waitlist },
            (s as { focused?: boolean }).focused && focusRing(t, true),
            pressed && { opacity: 0.85 },
          ]}
        >
          <Text style={{ color: t.dark ? t.onStatus : '#fff', fontWeight: '700', fontSize: FS.md }}>{m.text}</Text>
          <Text style={{ color: t.dark ? t.onStatus : '#fff', fontSize: FS.xs }}>Tippen zum Schließen</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sidebar: { width: 248, paddingBottom: 16, gap: 8 },
  sideBrand: { padding: 20, paddingBottom: 12 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 0 },
  sideItem: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, minHeight: 44, borderRadius: 10 },
  activeBar: { position: 'absolute', left: -12, top: 8, bottom: 8, width: 4, borderTopRightRadius: 2, borderBottomRightRadius: 2 },
  topbar: { flexDirection: 'row', alignItems: 'center', gap: 2, paddingLeft: 16, paddingRight: 6, minHeight: 56 },
  tabbar: { flexDirection: 'row', borderTopWidth: 1, paddingTop: 6 },
  tabItem: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 3, minHeight: 48 },
  sync: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8 },
  syncDot: { width: 8, height: 8, borderRadius: 4 },
  srOnly: { position: 'absolute', width: 1, height: 1, overflow: 'hidden', opacity: 0 },
  offline: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 16 },
  toasts: { position: 'absolute', left: 16, right: 16, bottom: 16, gap: 8, alignItems: 'center' },
  toast: { padding: 12, borderRadius: 12, maxWidth: 520, width: '100%', gap: 2 },
});
