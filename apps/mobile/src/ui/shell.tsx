/**
 * App-Rahmen: Navigation unten am Handy, Seitenleiste ab 900 px (Mockup Desktop-Ansicht). Dazu der
 * Verbindungsstatus und Hinweise zu abgelehnten Commands (SPEC-v2 § 2.5: optimistisch, Server entscheidet).
 */
import { Q_UNSEEN_RESULTS } from '@clubforge/core';
import { usePowerSync, useQuery, useStatus } from '@powersync/react';
import { Link, usePathname } from 'expo-router';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CLUB } from '../config';
import { useUnreadTotal } from '../data';
import { useSession } from '../session';
import { FONT, useTheme } from './theme';

const NAV = [
  { href: '/', label: 'Kalender', icon: '📅', match: (p: string) => p === '/' || p.startsWith('/termin') },
  { href: '/rudel', label: 'Rudel', icon: '💬', match: (p: string) => p.startsWith('/rudel') },
  { href: '/chats', label: 'Chats', icon: '✉️', match: (p: string) => p.startsWith('/chats') },
  { href: '/verzeichnis', label: 'Verzeichnis', icon: '👥', match: (p: string) => p.startsWith('/verzeichnis') },
  { href: '/suche', label: 'Suche', icon: '🔎', match: (p: string) => p.startsWith('/suche') },
  { href: '/glocke', label: 'Glocke', icon: '🔔', match: (p: string) => p.startsWith('/glocke') },
  { href: '/profil', label: 'Profil', icon: '👤', match: (p: string) => p.startsWith('/profil') },
] as const;

export function Shell({ children }: { children: ReactNode }) {
  const t = useTheme();
  const wide = useWindowDimensions().width >= 900;
  const insets = useSafeAreaInsets();
  const path = usePathname();
  const { logout } = useSession();

  const unread = useUnreadTotal();
  const items = NAV.map((n) => {
    const active = n.match(path);
    return (
      <Link key={n.href} href={n.href} asChild>
        <Pressable testID={`nav-${n.label.toLowerCase()}`} accessibilityRole="link" style={wide ? styles.sideItem : styles.tabItem}>
          <Text style={{ fontSize: wide ? 18 : 20 }}>{n.icon}</Text>
          {n.label === 'Chats' && unread > 0 ? (
            <Text testID="chats-badge" style={styles.badge}>
              {unread > 99 ? '99+' : unread}
            </Text>
          ) : null}
          <Text style={{ color: active ? (wide ? '#fff' : t.primary) : wide ? '#c9dcee' : t.muted, fontWeight: active ? '700' : '500', fontSize: wide ? 16 : 10 }} numberOfLines={1}>
            {n.label}
          </Text>
        </Pressable>
      </Link>
    );
  });

  if (wide) {
    return (
      <View style={[styles.fill, { flexDirection: 'row', backgroundColor: t.bg }]}>
        <View style={[styles.sidebar, { backgroundColor: t.dark ? '#01101f' : CLUB.dark }]}>
          <Text style={[styles.brand, FONT.heading]}>{CLUB.name}</Text>
          {items}
          <View style={{ flex: 1 }} />
          <SyncBadge light />
          <Pressable testID="logout" onPress={() => void logout()} style={styles.sideItem}>
            <Text style={{ color: '#c9dcee' }}>Abmelden</Text>
          </Pressable>
        </View>
        <View style={styles.fill}>
          <OfflineBanner />
          {children}
          <ResultToasts />
        </View>
      </View>
    );
  }
  return (
    <View style={[styles.fill, { backgroundColor: t.bg, paddingTop: insets.top }]}>
      <View style={[styles.topbar, { backgroundColor: t.dark ? '#01101f' : CLUB.dark }]}>
        <Text style={[styles.brandSmall, FONT.heading]}>{CLUB.name}</Text>
        <SyncBadge light />
      </View>
      <OfflineBanner />
      <View style={styles.fill}>{children}</View>
      <ResultToasts />
      <View style={[styles.tabbar, { backgroundColor: t.surface, borderTopColor: t.border, paddingBottom: Math.max(insets.bottom, 6) }]}>{items}</View>
    </View>
  );
}

function SyncBadge({ light }: { light?: boolean }) {
  const status = useStatus();
  const { data } = useQuery<{ n: number }>('SELECT count(*) AS n FROM pending_command');
  const pending = data[0]?.n ?? 0;
  const label = !status.connected ? 'offline' : !status.hasSynced ? 'synchronisiert …' : pending > 0 ? `sendet ${pending}` : 'aktuell';
  return (
    <Text testID="sync-status" style={{ color: light ? '#c9dcee' : undefined, fontSize: 12, paddingHorizontal: 12, paddingVertical: 6 }}>
      ● {label}
    </Text>
  );
}

function OfflineBanner() {
  const t = useTheme();
  const status = useStatus();
  // Erst nach dem ersten Verbindungsversuch anzeigen, sonst blinkt der Hinweis beim Start
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setArmed(true), 3000);
    return () => clearTimeout(id);
  }, []);
  if (status.connected || !armed) return null;
  return (
    <View testID="offline-banner" style={{ backgroundColor: t.surface2, padding: 8 }}>
      <Text style={{ color: t.text, textAlign: 'center', fontSize: 13 }}>
        Offline – du siehst den letzten Stand. Zusagen und Nachrichten werden gesendet, sobald du wieder online bist.
      </Text>
    </View>
  );
}

const REJECTION: Record<string, string> = {
  capacity_full: 'Der Termin ist leider voll.',
  rsvp_closed: 'Die Anmeldefrist ist abgelaufen.',
  occurrence_cancelled: 'Der Termin wurde abgesagt.',
  maybe_not_allowed: '„Vielleicht“ ist für diesen Termin nicht möglich.',
  forbidden: 'Dafür fehlt dir die Berechtigung.',
  not_found: 'Das gibt es nicht mehr.',
  last_admin: 'Es muss mindestens eine Admin im Rudel bleiben.',
  cannot_leave: 'Aus diesem Rudel kann man nicht austreten.',
  rudel_archived: 'Das Rudel ist archiviert.',
  already_decided: 'Die Anfrage ist schon entschieden.',
  blocked: 'Diese Person kannst du nicht anschreiben.',
  locked: 'Das Thema ist gesperrt.',
  invalid_mention: 'Erwähnt werden können nur Personen, die die Unterhaltung lesen.',
  too_many_participants: 'Eine Gruppe hat höchstens 10 Personen.',
  message_deleted: 'Die Nachricht wurde gelöscht.',
  not_a_group: 'Das geht nur in Gruppen.',
};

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
  const db = usePowerSync();
  const { data } = useQuery<ResultRow>(Q_UNSEEN_RESULTS);
  const messages = useMemo(
    () =>
      data
        .map((r) => {
          if (!r.ok) return { id: r.id, text: REJECTION[r.code ?? ''] ?? r.detail ?? 'Das hat nicht geklappt.', error: true };
          const res = r.result ? JSON.parse(r.result) : null;
          if (r.name === 'commitment.set' && res?.status === 'waitlist')
            return { id: r.id, text: `Der Termin ist voll – du stehst auf der Warteliste (Platz ${res.waitlist_pos}).`, error: false };
          return null;
        })
        .filter((m): m is { id: string; text: string; error: boolean } => m !== null),
    [data],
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
          onPress={() => void db.execute('UPDATE command_result SET seen = 1 WHERE id = ?', [m.id])}
          style={[styles.toast, { backgroundColor: m.error ? t.danger : t.waitlist }]}
        >
          <Text style={{ color: '#fff', fontWeight: '600' }}>{m.text}</Text>
          <Text style={{ color: '#fff', opacity: 0.8, fontSize: 12 }}>Tippen zum Schließen</Text>
        </Pressable>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  sidebar: { width: 230, paddingVertical: 20, gap: 4 },
  brand: { color: '#fff', fontSize: 24, paddingHorizontal: 20, paddingBottom: 20 },
  brandSmall: { color: '#fff', fontSize: 20 },
  sideItem: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 10 },
  topbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 10 },
  tabbar: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
  tabItem: { flex: 1, alignItems: 'center', gap: 2, minHeight: 44 },
  badge: { backgroundColor: '#c53030', color: '#fff', fontSize: 10, fontWeight: '700', borderRadius: 8, paddingHorizontal: 5, overflow: 'hidden', position: 'absolute', top: 2, right: '22%' },
  toasts: { position: 'absolute', left: 16, right: 16, bottom: 90, gap: 8, alignItems: 'center' },
  toast: { padding: 12, borderRadius: 10, maxWidth: 520, width: '100%' },
});
