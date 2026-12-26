/**
 * Bausteine des Admin-Bereichs (SPEC.md § 3.14): Seitenrahmen nur für Vereins-Admins, Aktionen online mit Rückmeldung,
 * Speichern eines Konfigurationsschlüssels und Hochladen von Logos. Der Server prüft das Recht selbst.
 */
import { type ConfigKey, hasSingleAdmin } from '@clubforge/core';
import { router, usePathname } from 'expo-router';
import { type ReactNode, useCallback, useState } from 'react';
import { Pressable, useWindowDimensions, View } from 'react-native';

import { fetchJson } from '../auth/types';
import { useAllTerms, useMarkConfigSent, useModule } from '../club-config';
import { useIsClubAdmin } from '../data';
import { useCalm } from '../display';
import { useErrorText, useI18n } from '../i18n';
import { runOnline } from '../online';
import { useSession } from '../session';
import { FAMILY, FS } from './fonts';
import { AppWindow, CalendarDays, Contact, FileText, Flag, History, type IconType, KeyRound, MapPin, Monitor, Plug, Search, Settings, Shield, Trash2, TriangleAlert, Users, VideoIcon, Wrench } from './icons';
import { DetailScreen, EmptyState, Text } from './kit';
import { accentText, CARD_RADIUS, focusRing, INPUT_RADIUS, useTheme } from './theme';

export interface AdminAction {
  busy: boolean;
  error: string | null;
  done: string | null;
  /** Command ausführen; `ok` erscheint als Rückmeldung. Liefert das Ergebnis oder null bei Fehler. */
  run: <T = Record<string, unknown>>(name: string, payload: unknown, ok?: string) => Promise<T | null>;
  /** Beliebiger Aufruf mit derselben Rückmeldung (REST, Upload). */
  wrap: <T>(p: () => Promise<T>, ok?: string) => Promise<T | null>;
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
  return { busy, error, done, run, wrap, save };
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
}

/**
 * Alle Bereiche der Verwaltung in drei Gruppen (Entwurf „Startblock“: „Verein einstellen“, „Mitglieder und Moderation“,
 * „Betrieb“). Eine Liste für die Übersicht und die Seitenleiste am Desktop, damit beide nie auseinanderlaufen.
 * Module, die aus sind (Integrationen, Google-Kalender), fehlen.
 */
export function useAdminAreas(openDeletions?: number | null): { title: string; items: AdminArea[] }[] {
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const integrations = useModule('integrations');
  const gcal = useModule('gcal');
  const programs = useModule('personal_api');
  const apps = useModule('apps');
  const events = terms.event.other;
  return [
    {
      title: tr('admin.home.setup'),
      items: [
        { href: '/admin/verein', testID: 'admin-verein', icon: Settings, label: tr('admin.home.brandTitle'), help: tr('admin.home.brand') },
        { href: '/admin/module', testID: 'admin-module', icon: Settings, label: tr('admin.home.modules'), help: tr('admin.home.modulesSub') },
        {
          href: '/admin/struktur',
          testID: 'admin-struktur',
          icon: Users,
          label: tr('admin.home.structure'),
          help: tr('admin.home.structureHelp', { departments: terms.department.other, groups: terms.group.other }),
        },
        { href: '/admin/profil', testID: 'admin-profil', icon: Contact, label: tr('admin.home.profile'), help: tr('admin.home.profileSub') },
        { href: '/admin/standards', testID: 'admin-standards', icon: CalendarDays, label: tr('admin.home.defaults'), help: tr('admin.home.defaultsSub', { events }) },
        { href: '/admin/orte', testID: 'admin-orte', icon: MapPin, label: tr('admin.home.places'), help: tr('admin.home.placesSub', { events }) },
        { href: '/admin/bildschirme', testID: 'admin-bildschirme', icon: Monitor, label: tr('admin.home.screens'), help: tr('admin.home.screensSub', { events }) },
        { href: '/admin/videotreffen', testID: 'admin-videotreffen', icon: VideoIcon, label: tr('admin.home.meet'), help: tr('admin.home.meetSub', { event: terms.event.one }) },
        { href: '/admin/inhalte', testID: 'admin-inhalte', icon: FileText, label: tr('admin.home.content'), help: tr('admin.home.contentSub') },
        { href: '/admin/datenschutz', testID: 'admin-datenschutz', icon: Shield, label: tr('admin.home.legal'), help: tr('admin.home.legalSub') },
      ],
    },
    {
      title: tr('admin.home.people'),
      items: [
        { href: '/admin/mitglieder', testID: 'admin-mitglieder', icon: Users, label: terms.member.other, help: tr('admin.home.membersSub') },
        { href: '/admin/mitgliederquelle', testID: 'admin-quelle', icon: Users, label: tr('admin.home.source'), help: tr('admin.home.sourceSub') },
        { href: '/admin/anmeldung', testID: 'admin-anmeldung', icon: KeyRound, label: tr('admin.home.auth'), help: tr('admin.home.authSub') },
        {
          href: '/admin/loeschanfragen',
          testID: 'admin-deletions',
          icon: Trash2,
          label: tr('admin.home.deletions'),
          help: openDeletions ? tr('admin.home.deletionsOpen', { count: openDeletions }) : tr('admin.home.deletionsSub'),
        },
        { href: '/admin/meldungen', testID: 'admin-meldungen', icon: Flag, label: tr('admin.home.reports'), help: tr('admin.home.reportsSub') },
      ],
    },
    {
      title: tr('admin.home.operations'),
      items: [
        { href: '/admin/wartung', testID: 'admin-wartung', icon: Wrench, label: tr('admin.home.maintenance'), help: tr('admin.home.maintenanceSub') },
        { href: '/admin/suche', testID: 'admin-suche', icon: Search, label: tr('nav.search'), help: tr('admin.home.searchSub') },
        ...(integrations
          ? [
              { href: '/admin/plugins', testID: 'admin-plugins', icon: Plug, label: tr('admin.plugins.title'), help: tr('admin.plugins.sub') },
              { href: '/admin/integrationen', testID: 'admin-integrations', icon: Plug, label: tr('admin.home.integrations'), help: tr('admin.home.integrationsSub') },
            ]
          : []),
        ...(programs ? [{ href: '/admin/programme', testID: 'admin-programs', icon: KeyRound, label: tr('personal.title'), help: tr('personal.admin.sub') }] : []),
        ...(apps ? [{ href: '/admin/apps', testID: 'admin-apps', icon: AppWindow, label: tr('apps.title'), help: tr('apps.admin.sub') }] : []),
        ...(gcal ? [{ href: '/admin/google-kalender', testID: 'admin-gcal', icon: CalendarDays, label: tr('admin.home.gcal'), help: tr('admin.home.gcalSub', { events }) }] : []),
        { href: '/admin/fehlerberichte', testID: 'admin-problem-reports', icon: TriangleAlert, label: tr('diag.admin.title'), help: tr('diag.admin.help') },
        { href: '/admin/system', testID: 'admin-system', icon: Settings, label: tr('diag.system.title'), help: tr('diag.system.help') },
        { href: '/admin/protokoll', testID: 'admin-audit', icon: History, label: tr('admin.home.audit'), help: tr('admin.home.auditSub') },
      ],
    },
  ];
}

/** Ab dieser Breite steht neben dem Inhalt die Seitenleiste der Verwaltung (neben der Seitenleiste der App). */
export const NAV_MIN_WIDTH = 1180;

/** Seitenleiste der Verwaltung am Desktop (Entwurf: Bereiche in Gruppen, der aktuelle hervorgehoben). */
function AdminNav() {
  const t = useTheme();
  // „Minimalistisch“: der aktuelle Bereich dunkel und kräftig statt in der Vereinsfarbe
  const calm = useCalm();
  const { t: tr } = useI18n();
  const path = usePathname();
  const groups = useAdminAreas();
  const item = (href: string, label: string, testID: string) => {
    const cur = href === '/admin' ? path === '/admin' : path === href || path.startsWith(`${href}/`);
    return (
      <Pressable
        key={href}
        testID={testID}
        onPress={() => router.navigate(href as never)}
        accessibilityRole="link"
        accessibilityState={{ selected: cur }}
        style={(s) => [
          { minHeight: 44, paddingHorizontal: 12, borderRadius: INPUT_RADIUS, justifyContent: 'center', backgroundColor: cur ? t.surface2 : 'transparent', opacity: s.pressed ? 0.8 : 1 },
          (s as { focused?: boolean }).focused ? focusRing(t) : null,
        ]}
      >
        <Text numberOfLines={2} style={{ fontSize: FS.md, fontWeight: cur ? (calm ? '900' : '700') : '400', color: cur && !calm ? accentText(t) : t.text }}>
          {label}
        </Text>
      </Pressable>
    );
  };
  return (
    <View role="navigation" accessibilityLabel={tr('admin.nav.label')} style={{ width: 210, gap: 14 }}>
      {item('/admin', tr('admin.nav.overview'), 'admin-nav-home')}
      {groups.map((g) => (
        <View key={g.title} style={{ gap: 2 }}>
          <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.muted, marginLeft: 12, marginBottom: 4 }}>{g.title}</Text>
          {g.items.map((i) => item(i.href, i.label, `admin-nav-${i.href.slice('/admin/'.length)}`))}
        </View>
      ))}
    </View>
  );
}

/** Seite im Admin-Bereich: Kopf, Rückmeldung der letzten Aktion und der Inhalt nur für Vereins-Admins. */
export function AdminPage({
  testID,
  title,
  subtitle,
  action,
  actions,
  children,
}: {
  testID: string;
  title: string;
  subtitle?: string;
  action?: Pick<AdminAction, 'error' | 'done'>;
  /** Hauptaktion oben rechts (z. B. „Ort anlegen“). */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const admin = useIsClubAdmin();
  const wide = useWindowDimensions().width >= NAV_MIN_WIDTH;
  // „Minimalistisch“ mit Seitenleiste: kein Untertitel, die Leiste nennt den Bereich schon
  const calm = useCalm();
  const body = (
    <View style={{ flex: 1, minWidth: 0, gap: 24 }}>
      {action?.error || action?.done ? (
        <View accessibilityRole="alert" style={{ gap: 4 }}>
          {action.error ? <Text testID="admin-error" style={{ fontSize: FS.sm, color: t.danger }}>{action.error}</Text> : null}
          {action.done ? <Text testID="admin-done" style={{ fontSize: FS.sm, color: t.text }}>{action.done}</Text> : null}
        </View>
      ) : null}
      {children}
    </View>
  );
  return (
    <DetailScreen testID={testID} title={title} subtitle={calm && wide ? undefined : subtitle} back="/admin" actions={admin ? actions : undefined}>
      {!admin ? (
        <EmptyState>{tr('admin.adminsOnly')}</EmptyState>
      ) : wide ? (
        <View style={{ flexDirection: 'row', gap: 28, alignItems: 'flex-start' }}>
          <AdminNav />
          {body}
        </View>
      ) : (
        body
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

/** Leiste am Ende eines Formulars: Speichern, Zurücksetzen und ein Satz dazu, über einer Trennlinie. */
export function SaveBar({ children, note }: { children: ReactNode; note?: string }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, paddingTop: 12, borderTopWidth: 1, borderTopColor: t.divider }}>
      {children}
      {note ? <Text style={{ fontSize: FS.sm, color: t.muted, flexShrink: 1 }}>{note}</Text> : null}
    </View>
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
