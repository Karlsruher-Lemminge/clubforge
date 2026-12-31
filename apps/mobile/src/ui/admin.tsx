/**
 * Bausteine des Admin-Bereichs (SPEC.md § 3.14): Seitenrahmen nur für Vereins-Admins, Aktionen online mit Rückmeldung,
 * Speichern eines Konfigurationsschlüssels und Hochladen von Logos. Der Server prüft das Recht selbst.
 */
import { cap, type ConfigKey, hasSingleAdmin } from '@clubforge/core';
import { router, useFocusEffect, usePathname } from 'expo-router';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { Platform, Pressable, useWindowDimensions, View } from 'react-native';

import { fetchJson } from '../auth/types';
import { useAllTerms, useConfigLoaded, useMarkConfigSent, useModule } from '../club-config';
import { useClubAdminState } from '../data';
import { useErrorText, useI18n } from '../i18n';
import { runOnline } from '../online';
import { fetchReviews } from '../reviews';
import { useSession } from '../session';
import { leave } from './back';
import { FAMILY, FS } from './fonts';
import { AppWindow, Blocks, CalendarDays, CalendarSync, ChevronDown, ChevronUp, CodeXml, Contact, FileText, Flag, Folder, Globe, History, type IconType, KeyRound, LayoutDashboard, Lock, MapPin, Monitor, NetworkIcon, Palette, Plug, RefreshCw, ScrollText, Search, ServerIcon, Shield, ShieldCheck, SlidersHorizontal, ToggleRight, TriangleAlert, Users, UsersRound, UserX, VideoIcon, WebhookIcon, Wrench } from './icons';
import { DetailScreen, EmptyState, Skeleton, Text, TextInput } from './kit';
import { accentText, CARD_RADIUS, focusRing, INPUT_RADIUS, useTheme } from './theme';

export interface AdminAction {
  busy: boolean;
  error: string | null;
  done: string | null;
  /** Command ausführen; `ok` erscheint als Rückmeldung. Liefert das Ergebnis oder null bei Fehler. */
  run: <T = Record<string, unknown>>(name: string, payload: unknown, ok?: string) => Promise<T | null>;
  /** Beliebiger Aufruf mit derselben Rückmeldung (REST, Upload). */
  wrap: <T>(p: () => Promise<T>, ok?: string) => Promise<T | null>;
  /** Rückmeldung, die sich erst aus dem Ergebnis ergibt */
  say: (done: string) => void;
  /** Einen Schlüssel der Vereinskonfiguration ersetzen (`config.set`). */
  save: (key: ConfigKey, value: object, ok?: string) => Promise<boolean>;
}

export function useAdminAction(): AdminAction {
  const { auth } = useSession();
  const markSent = useMarkConfigSent();
  const errorText = useErrorText();
  const { t: tr } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const wrap = useCallback(async <T,>(p: () => Promise<T>, ok?: string): Promise<T | null> => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await p();
      if (ok) setDone(ok);
      return r;
    } catch (e) {
      setError(errorText(e));
      return null;
    } finally {
      setBusy(false);
    }
  }, [errorText]);
  const run = useCallback(
    async <T,>(name: string, payload: unknown, ok?: string) => {
      const r = await wrap(() => runOnline<T>(auth, name, payload), ok);
      // Vereinskonfiguration wirkt sofort, nicht erst mit dem Sync: sonst sendet ein zweites schnelles Tippen den alten Stand
      if (r !== null && (name === 'config.set' || name === 'config.unset')) {
        const p = payload as { key: ConfigKey; value?: object };
        // gespeichert wird der vom Server geprüfte Wert; `updated_at` sagt, wann der Sync ihn erreicht hat
        const res = r as { value?: object; updated_at?: string };
        if (name === 'config.set') markSent(p.key, res.value ?? p.value, res.updated_at);
        else markSent(p.key, undefined);
      }
      return r;
    },
    [auth, wrap, markSent],
  );
  const save = useCallback(
    async (key: ConfigKey, value: object, ok?: string) => (await run('config.set', { key, value }, ok ?? tr('admin.saved'))) !== null,
    [run, tr],
  );
  return { busy, error, done, run, wrap, say: setDone, save };
}

/** Rohdaten hochladen (Logo, Favicon); Antwort wie die REST-API. */
export function useUpload() {
  const { auth } = useSession();
  return useCallback(
    async (path: string, body: Blob, type: string) =>
      fetchJson<{ sha256: string; url: string; content_type: string }>(`${auth.apiBase}${path}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { ...(await auth.headers()), 'Content-Type': type || 'application/octet-stream' },
        body,
      }),
    [auth],
  );
}

// ------------------------------------------------------------------------------------------------- Bereiche

export interface AdminArea {
  href: string;
  label: string;
  help: string;
  testID: string;
  icon: IconType;
  /** Was hier gerade wartet; 0 oder fehlend zeigt nichts. */
  open?: number;
  /** Weitere Suchwörter */
  words: string;
}

export interface AdminGroup {
  key: string;
  title: string;
  icon: IconType;
  items: AdminArea[];
}

export interface AdminCounts {
  /** Gemeldete Inhalte */
  reports?: number;
  /** Bilder und Videos vor der Freigabe; sie stehen mit den Meldungen unter „Zu prüfen“ */
  images?: number;
  deletions?: number;
  conflicts?: number;
}

// Die Leiste steht auf jeder Seite der Verwaltung: Zahlen höchstens einmal je Minute holen, dazwischen die letzten zeigen
let counts: { at: number; of: unknown; value: AdminCounts } | null = null;
const countListeners = new Set<() => void>();
const keepCounts = (of: unknown, value: AdminCounts, at = Date.now()) => {
  counts = { at, of, value };
  countListeners.forEach((l) => l());
};

/** Alles unter „Zu prüfen“: dieselbe Zahl an der Leiste, in der Übersicht und am Reiter der Seite Meldungen */
export const toReview = (c: AdminCounts): number | undefined => (c.reports === undefined ? undefined : c.reports + (c.images ?? 0));

/** Die Seite Meldungen lädt selbst: Ihre Zahlen gelten gleich auch in der Leiste. Die übrigen altern weiter. */
export function useShareCounts(): (part: AdminCounts) => void {
  const { auth } = useSession();
  return useCallback((part) => {
    const cur = counts?.of === auth ? counts : null;
    keepCounts(auth, { ...cur?.value, ...part }, cur?.at ?? 0);
  }, [auth]);
}

/** Was in der Verwaltung wartet, nur online; was nicht lädt, fehlt still. `fresh`: ohne Zwischenstand (Übersicht). */
export function useAdminCounts(on: boolean, fresh = false): AdminCounts {
  const { auth } = useSession();
  const [value, setValue] = useState<AdminCounts>(counts?.of === auth ? counts.value : {});
  useEffect(() => {
    const read = () => counts?.of === auth && setValue(counts.value);
    countListeners.add(read);
    return () => void countListeners.delete(read);
  }, [auth]);
  useFocusEffect(
    useCallback(() => {
      if (!on || (!fresh && counts?.of === auth && Date.now() - counts.at < 60_000)) return;
      const get = <T,>(path: string, n: (r: T) => number) => auth.apiGet<T>(path).then(n, () => undefined);
      void Promise.all([
        fetchReviews(auth),
        get<{ requests: unknown[] }>('/api/v1/admin/deletion-requests?status=open', (r) => r.requests.length),
        get<{ kind: string; open_conflicts: number }>('/api/v1/admin/member-source', (r) => (r.kind === 'none' ? 0 : r.open_conflicts)),
      ]).then(([reviews, deletions, conflicts]) => keepCounts(auth, { reports: reviews.reports?.length, images: reviews.images?.length, deletions, conflicts }));
    }, [auth, on, fresh]),
  );
  return value;
}

/**
 * Alle Bereiche der Verwaltung, geordnet nach dem, was man vorhat. Eine Liste für die Übersicht und die Seitenleiste am
 * Desktop, damit beide nie auseinanderlaufen. Module, die aus sind (Integrationen, Google-Kalender), fehlen.
 */
export function useAdminAreas(open: AdminCounts = {}): AdminGroup[] {
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const integrations = useModule('integrations');
  const gcal = useModule('gcal');
  const programs = useModule('personal_api');
  const apps = useModule('apps');
  const drive = useModule('drive');
  const events = terms.event.other;
  const area = (path: string, testID: string, icon: IconType, label: string, help: string, count?: number): AdminArea => ({
    href: `/admin/${path}`, testID, icon, label, help, open: count, words: tr(`admin.nav.words.${path}`, undefined, ''),
  });
  return [
    {
      key: 'people',
      title: cap(terms.member.other),
      icon: Users,
      items: [
        area('members', 'admin-mitglieder', Users, tr('admin.nav.allMembers', { members: terms.member.other }), tr('admin.home.membersSub')),
        area('roles', 'admin-roles-open', ShieldCheck, tr('admin.home.roles'), tr('admin.home.rolesSub')),
        area('member-source', 'admin-quelle', RefreshCw, tr('admin.home.source'), tr('admin.home.sourceSub'), open.conflicts),
        area('google-groups', 'admin-google-groups-open', UsersRound, tr('admin.home.ggroups'), tr('admin.home.ggroupsSub', { groups: terms.group.other })),
        area('sign-in', 'admin-anmeldung', KeyRound, tr('admin.home.auth'), tr('admin.home.authSub')),
        area('reports', 'admin-meldungen', Flag, tr('admin.home.reports'), tr('admin.home.reportsSub'), toReview(open)),
        area('deletion-requests', 'admin-deletions', UserX, tr('admin.home.deletions'), open.deletions ? tr('admin.home.deletionsOpen', { count: open.deletions }) : tr('admin.home.deletionsSub'), open.deletions),
      ],
    },
    {
      key: 'look',
      title: tr('admin.nav.look'),
      icon: Palette,
      items: [
        area('club', 'admin-verein', Palette, tr('admin.home.brandTitle'), tr('admin.home.brand')),
        area('content', 'admin-inhalte', FileText, tr('admin.home.content'), tr('admin.home.contentSub')),
        area('screens', 'admin-bildschirme', Monitor, tr('admin.home.screens'), tr('admin.home.screensSub', { events })),
        area('web-calendar', 'admin-web-calendar', Globe, tr('admin.home.webcal'), tr('admin.home.webcalSub', { events })),
        area('privacy', 'admin-datenschutz', Shield, tr('admin.home.legal'), tr('admin.home.legalSub')),
      ],
    },
    {
      key: 'work',
      title: tr('admin.nav.work', { groups: terms.group.other, events }),
      icon: CalendarDays,
      items: [
        area('structure', 'admin-struktur', NetworkIcon, tr('admin.home.structure'), tr('admin.home.structureHelp', { departments: terms.department.other, groups: terms.group.other })),
        area('profile', 'admin-profil', Contact, tr('admin.home.profile'), tr('admin.home.profileSub')),
        area('defaults', 'admin-standards', SlidersHorizontal, tr('admin.home.defaults'), tr('admin.home.defaultsSub', { events })),
        area('places', 'admin-orte', MapPin, tr('admin.home.places'), tr('admin.home.placesSub', { events })),
        area('video-meetings', 'admin-videotreffen', VideoIcon, tr('admin.home.meet'), tr('admin.home.meetSub', { event: terms.event.one })),
        ...(gcal ? [area('google-calendar', 'admin-gcal', CalendarSync, tr('admin.home.gcal'), tr('admin.home.gcalSub', { events }))] : []),
      ],
    },
    {
      key: 'extend',
      title: tr('admin.nav.extend'),
      icon: Blocks,
      items: [
        area('modules', 'admin-module', ToggleRight, tr('admin.home.modules'), tr('admin.home.modulesSub')),
        ...(integrations ? [area('plugins', 'admin-plugins', Plug, tr('admin.plugins.title'), tr('admin.plugins.sub'))] : []),
        ...(apps ? [area('apps', 'admin-apps', AppWindow, tr('apps.title'), tr('apps.admin.sub'))] : []),
        ...(integrations ? [area('integrations', 'admin-integrations', WebhookIcon, tr('admin.home.integrations'), tr('admin.home.integrationsSub'))] : []),
        ...(drive ? [area('drive', 'admin-area-drive', Folder, tr('admin.home.drive'), tr('admin.home.driveSub'))] : []),
        ...(programs ? [area('programs', 'admin-programs', CodeXml, tr('personal.title'), tr('personal.admin.sub'))] : []),
      ],
    },
    {
      key: 'tech',
      title: tr('admin.nav.tech'),
      icon: Wrench,
      items: [
        area('maintenance', 'admin-wartung', Wrench, tr('admin.home.maintenance'), tr('admin.home.maintenanceSub')),
        area('system', 'admin-system', ServerIcon, tr('diag.system.title'), tr('diag.system.help')),
        area('problem-reports', 'admin-problem-reports', TriangleAlert, tr('diag.admin.title'), tr('diag.admin.help')),
        area('search', 'admin-suche', Search, tr('nav.search'), tr('admin.home.searchSub')),
        area('audit-log', 'admin-audit', ScrollText, tr('admin.home.audit'), tr('admin.home.auditSub')),
        area('config-history', 'admin-config-history', History, tr('admin.home.history'), tr('admin.home.historySub')),
      ],
    },
  ];
}

/** Bereiche zu einer Eingabe: jedes Wort muss in Name, Erklärung oder Suchwörtern vorkommen, Treffer im Namen zuerst. */
export function findAreas(groups: AdminGroup[], query: string): AdminArea[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const all = groups.flatMap((g) => g.items);
  const named = (a: AdminArea) => words.every((w) => a.label.toLowerCase().includes(w));
  const hits = all.filter((a) => words.every((w) => `${a.label} ${a.help} ${a.words}`.toLowerCase().includes(w)));
  return [...hits.filter(named), ...hits.filter((a) => !named(a))];
}

/** Zahl an einem Bereich, in dem etwas wartet. */
export function OpenBadge({ count }: { count: number }) {
  const t = useTheme();
  return (
    <View style={{ minWidth: 20, height: 20, paddingHorizontal: 6, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: t.signal }}>
      <Text maxFontSizeMultiplier={1.3} style={{ fontSize: FS.sm - 1, fontWeight: '700', color: t.surface }}>{count > 99 ? '99+' : count}</Text>
    </View>
  );
}

/** Ab dieser Breite steht neben dem Inhalt die Seitenleiste der Verwaltung (neben der Seitenleiste der App). */
export const NAV_MIN_WIDTH = 1180;

// Auf- und zugeklappte Gruppen überstehen den Seitenwechsel; ohne eigene Wahl ist nur die Gruppe der Seite offen
const toggled = new Map<string, boolean>();

/** Seitenleiste der Verwaltung am Desktop: Suche, Gruppen zum Aufklappen, der aktuelle Bereich hervorgehoben. */
function AdminNav() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const path = usePathname();
  const { height } = useWindowDimensions();
  const groups = useAdminAreas(useAdminCounts(true));
  const [query, setQuery] = useState('');
  const [, redraw] = useState(0);
  const current = (href: string) => (href === '/admin' ? path === '/admin' : path === href || path.startsWith(`${href}/`));
  const row = (p: { id: string; label: string; icon: IconType; onPress: () => void; cur?: boolean; head?: boolean; open?: number; expanded?: boolean }) => {
    const color = p.cur ? accentText(t) : t.text;
    const Chevron = p.expanded ? ChevronUp : ChevronDown;
    return (
      <Pressable
        key={p.id}
        testID={p.id}
        onPress={p.onPress}
        accessibilityRole={p.expanded === undefined ? 'link' : 'button'}
        accessibilityLabel={p.open ? tr('admin.nav.withOpen', { label: p.label, count: p.open }) : p.label}
        accessibilityState={p.expanded === undefined ? { selected: !!p.cur } : { expanded: p.expanded }}
        aria-expanded={p.expanded}
        style={(s) => [
          { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 11, paddingVertical: 6, paddingRight: 10, paddingLeft: p.head ? 10 : 20, borderRadius: INPUT_RADIUS, backgroundColor: p.cur ? t.surface2 : 'transparent', opacity: s.pressed ? 0.8 : 1 },
          (s as { focused?: boolean }).focused ? focusRing(t) : null,
        ]}
      >
        <p.icon size={p.head ? 20 : 18} color={p.cur ? color : p.head ? t.text : t.muted} strokeWidth={2} />
        <Text numberOfLines={2} style={{ flex: 1, fontSize: FS.md, fontWeight: p.cur || p.head ? '700' : '400', color }}>{p.label}</Text>
        {p.open ? <OpenBadge count={p.open} /> : null}
        {p.expanded === undefined ? null : <Chevron size={16} color={t.muted} strokeWidth={2.2} />}
      </Pressable>
    );
  };
  const link = (a: AdminArea) =>
    row({ id: `admin-nav-${a.href.slice('/admin/'.length)}`, label: a.label, icon: a.icon, cur: current(a.href), open: a.open, onPress: () => leave(() => (setQuery(''), router.navigate(a.href as never))) });
  const found = findAreas(groups, query);
  return (
    // Am Rechner bleibt sie beim Scrollen stehen; höher als das Fenster scrollt sie für sich. Der Rand hält den Fokusring frei
    <View
      role="navigation"
      accessibilityLabel={tr('admin.nav.label')}
      style={[{ width: 252, gap: 8 }, Platform.OS === 'web' ? ({ position: 'sticky', top: 16, maxHeight: Math.max(240, height - 130), overflowY: 'auto', padding: 3, margin: -3, width: 258 } as object) : null]}
    >
      <AreaSearch testID="admin-nav-search" value={query} onChange={setQuery} onSubmit={() => found[0] && leave(() => (setQuery(''), router.navigate(found[0].href as never)))} />
      {query.trim() ? (
        <View style={{ gap: 2 }}>{found.length ? found.map(link) : <Hint>{tr('admin.nav.none')}</Hint>}</View>
      ) : (
        <View style={{ gap: 4 }}>
          {row({ id: 'admin-nav-home', label: tr('admin.nav.overview'), icon: LayoutDashboard, head: true, cur: current('/admin'), onPress: () => leave(() => router.navigate('/admin' as never)) })}
          {groups.map((g) => {
            const expanded = toggled.get(g.key) ?? g.items.some((a) => current(a.href));
            const waiting = g.items.reduce((n, a) => n + (a.open ?? 0), 0);
            return (
              <View key={g.key} style={{ gap: 2 }}>
                {row({
                  id: `admin-nav-group-${g.key}`, label: g.title, icon: g.icon, head: true, expanded, open: expanded ? 0 : waiting,
                  onPress: () => { toggled.set(g.key, !expanded); redraw((n) => n + 1); },
                })}
                {expanded ? g.items.map(link) : null}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

/** Suchfeld über die Bereiche der Verwaltung (Seitenleiste und Übersicht). */
export function AreaSearch({ value, onChange, onSubmit, testID, onFocus, onBlur }: { value: string; onChange: (v: string) => void; onSubmit?: () => void; testID: string; onFocus?: () => void; onBlur?: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <TextInput
      testID={testID}
      accessibilityLabel={tr('admin.nav.search')}
      placeholder={tr('admin.nav.search')}
      placeholderTextColor={t.muted}
      value={value}
      onChangeText={onChange}
      onSubmitEditing={onSubmit}
      onFocus={onFocus}
      onBlur={onBlur}
      autoCorrect={false}
      autoCapitalize="none"
      style={{ minHeight: 44, paddingHorizontal: 13, borderRadius: INPUT_RADIUS, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface, color: t.text, fontSize: Math.max(16, FS.md), fontFamily: FAMILY.regular }}
    />
  );
}

/** Seite im Admin-Bereich: Kopf, Rückmeldung der letzten Aktion und der Inhalt nur für Vereins-Admins. */
export function AdminPage({
  testID,
  title,
  subtitle,
  action,
  actions,
  back = '/admin',
  also = false,
  children,
}: {
  testID: string;
  title: string;
  subtitle?: string;
  action?: Pick<AdminAction, 'error' | 'done'>;
  /** Hauptaktion oben rechts (z. B. „Ort anlegen“). */
  actions?: ReactNode;
  /** Seite darüber, wenn es kein Zurück gibt */
  back?: string;
  /** Darf die Seite auch ohne Vereins-Admin-Recht öffnen; die übrige Verwaltung bleibt verborgen */
  also?: boolean;
  children: ReactNode;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const admin = useClubAdminState();
  const loaded = useConfigLoaded();
  const wide = useWindowDimensions().width >= NAV_MIN_WIDTH;
  const body = (
    <View style={{ flex: 1, minWidth: 0, gap: 24 }}>
      {action?.error || action?.done ? (
        <View accessibilityRole="alert" style={{ gap: 4 }}>
          {action.error ? <Text testID="admin-error" style={{ fontSize: FS.sm, color: t.danger }}>{action.error}</Text> : null}
          {action.done ? <Text testID="admin-done" style={{ fontSize: FS.sm, color: t.text }}>{action.done}</Text> : null}
        </View>
      ) : null}
      {/* Erst mit dem gespeicherten Stand: Wer vorher tippt, verlöre die Eingabe, sobald er da ist */}
      {loaded ? children : <Skeleton />}
    </View>
  );
  return (
    <DetailScreen testID={testID} title={title} subtitle={subtitle} back={admin || !also ? back : '/club'} actions={admin ? actions : undefined}>
      {admin === null ? (
        <Skeleton />
      ) : !admin && !also ? (
        <EmptyState icon={Lock}>{tr('admin.adminsOnly')}</EmptyState>
      ) : (
        // Schmal und breit derselbe Baum, sonst verlöre das Drehen des iPads die Eingaben
        <View style={{ flexDirection: 'row', gap: 28, alignItems: 'flex-start' }}>
          {wide && admin ? <AdminNav /> : null}
          {body}
        </View>
      )}
    </DetailScreen>
  );
}

/** Breite für zweispaltige Abschnitte und Tabellen-Spalten (am Handy untereinander). */
export function useAdminWide(min = 760): boolean {
  return useWindowDimensions().width >= min;
}

/** Kleiner Hinweistext unter einem Abschnitt. */
export function Hint({ children, testID }: { children: ReactNode; testID?: string }) {
  const t = useTheme();
  return (
    <Text testID={testID} style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>
      {children}
    </Text>
  );
}

/** Kopfzeile einer Tabelle (nur am Desktop): Spaltennamen gedämpft, Breiten wie die Zeilen darunter. */
export function TableHead({ cols }: { cols: { label: string; flex?: number; width?: number }[] }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 12, paddingHorizontal: 14, paddingVertical: 10 }}>
      {cols.map((c, i) => (
        <Text key={i} style={{ flex: c.width ? undefined : (c.flex ?? 1), width: c.width, fontSize: FS.sm, fontWeight: '700', color: t.muted }}>
          {c.label}
        </Text>
      ))}
    </View>
  );
}

/** Große Zahl in der Titel-Schrift (Entwurf: Kacheln „Wartet auf dich“, Bericht der Mitgliederquelle). */
export function BigNumber({ value, color, size = 44, testID }: { value: number | string; color?: string; size?: number; testID?: string }) {
  const t = useTheme();
  return (
    <Text testID={testID} style={{ fontFamily: FAMILY.display, fontSize: size, lineHeight: size * 1.05, color: color ?? t.text, fontVariant: ['tabular-nums'] }}>
      {value}
    </Text>
  );
}

/** Warnung, wenn nur eine aktive, nicht gesperrte Person den Verein verwaltet (`active_admins` vom Server). */
export function SingleAdminWarning({ activeAdmins }: { activeAdmins: number | null | undefined }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  if (!hasSingleAdmin(activeAdmins)) return null;
  return (
    <View
      testID="single-admin-warning"
      accessibilityRole="alert"
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.signal, backgroundColor: t.surface }}
    >
      <TriangleAlert size={18} color={t.signal} strokeWidth={1.8} />
      <Text style={{ flex: 1, fontSize: FS.sm, color: t.text, lineHeight: 20 }}>{tr('admin.singleAdmin')}</Text>
    </View>
  );
}

/** Umrandete Warnung mit Zeichen: etwas ist eingerichtet, funktioniert aber nicht für alle. */
export function Warning({ children, testID }: { children: ReactNode; testID?: string }) {
  const t = useTheme();
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.signal, backgroundColor: t.surface }}
    >
      <TriangleAlert size={18} color={t.signal} strokeWidth={1.8} />
      <Text style={{ flex: 1, fontSize: FS.sm, color: t.text, lineHeight: 20 }}>{children}</Text>
    </View>
  );
}
