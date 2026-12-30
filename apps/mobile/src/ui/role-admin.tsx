/**
 * Bausteine für „Rollen und Admins“ (F-ADM-02, F-ADM-11): Personensuche über alle Mitglieder (online, auch noch nie
 * angemeldete), Rechte einer Rolle als Zeilen und Werte, die bis zum Abgleich stehen bleiben.
 */
import { cap, type Locale, manifestText, type ManifestText, type MemberName } from '@clubforge/core';
import { router } from 'expo-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { Hint } from './admin';
import { Topic } from './admin-forms';
import { AppWindow, AtSign, CalendarDays, CodeXml, type IconType, ListChecks, Mail, MessageCircle, Newspaper, Plug } from './icons';
import { Avatar, Group, ListRow, TextField } from './kit';
import { useTheme } from './theme';

/** Antworten von `/api/v1/admin/club-roles…` (club_roles.py) */
export interface RoleRight {
  kind: 'important' | 'group' | 'app' | 'plugin' | 'plugin_manage' | 'personal';
  /** Bei `plugin_manage` der Kurzname oder „*“ für alle */
  key: string;
  name: ManifestText | null;
  groups: { id: string | null; name: string | null; mine: boolean }[];
  use: boolean;
  roles: ManifestText[];
}
export interface RoleOverview {
  roles: { id: string; people: number; rights: RoleRight[] }[];
  admins: number;
}
export interface RolePerson extends MemberName {
  avatar_color: string | null;
  listed: boolean;
  /** über eine Google-Gruppe vergeben, hier nicht wegzunehmen */
  google?: boolean;
}
export interface ClubAdminPerson extends RolePerson {
  app_help: boolean;
  roles: string[];
}
/** Zeile von `club_role` auf dem Gerät */
export interface ClubRole {
  id: string;
  name: string;
  description: string | null;
  show_in_profile: number;
  show_as_contact: number | null;
  may_send_important: number;
}
export const Q_ADMIN_ROLES = 'SELECT id, name, description, show_in_profile, show_as_contact, may_send_important FROM club_role ORDER BY sort, name';

/** Die eigene Wahl gilt sofort und bleibt stehen, bis der Abgleich sie bringt; scheitert sie, gilt wieder der alte Stand. */
export function useUntilSynced<T>(saved: T, send: (v: T) => Promise<unknown>): [T, (v: T) => void] {
  const [sent, setSent] = useState<{ v: T } | null>(null);
  const arrived = sent !== null && JSON.stringify(sent.v) === JSON.stringify(saved);
  useEffect(() => {
    if (!sent) return;
    // Ändert jemand anderes dasselbe, kommt genau diese Wahl nie an
    const timer = setTimeout(() => setSent(null), arrived ? 0 : 15_000);
    return () => clearTimeout(timer);
  }, [sent, arrived]);
  const change = (v: T) => {
    const next = { v };
    setSent(next);
    void send(v).then((ok) => ok || setSent((s) => (s === next ? null : s)));
  };
  return [sent ? sent.v : saved, change];
}

interface Hit {
  id: string;
  display_name: string;
  email: string | null;
  status: string;
  app_deletion_at: string | null;
}

/** Suche nach einer Person; ein Tipp wählt sie. `skip`: wer schon dabei ist. */
export function PersonSearch({ skip, onPick, disabled, testID }: { skip: string[]; onPick: (p: Hit) => void; disabled?: boolean; testID: string }) {
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState<string>();
  const asked = useRef(0);
  const query = q.trim();
  useEffect(() => {
    const n = ++asked.current;
    setError(undefined);
    if (!query) return setHits(null);
    const timer = setTimeout(
      () =>
        void auth.apiGet<{ members: Hit[] }>(`/api/v1/admin/members?q=${encodeURIComponent(query)}&limit=20`).then(
          (r) => n === asked.current && setHits(r.members),
          (e) => n === asked.current && setError(errorText(e)),
        ),
      250,
    );
    return () => clearTimeout(timer);
  }, [auth, errorText, query]);
  const shown = (hits ?? []).filter((m) => m.status === 'active' && !m.app_deletion_at && !skip.includes(m.id)).slice(0, 8);
  return (
    <View style={{ gap: 8 }}>
      <TextField testID={testID} label={tr('admin.members.search')} value={q} onChangeText={setQ} placeholder={tr('admin.members.searchPlaceholder')} autoCapitalize="none" autoCorrect={false} error={error} />
      {shown.length ? (
        <Group>
          {shown.map((m) => (
            <ListRow key={m.id} testID={`${testID}-${m.id}`} leading={<Avatar id={m.id} name={m.display_name} size={36} />} title={m.display_name} subtitle={m.email ?? undefined} chevron={false} onPress={() => (disabled ? undefined : onPick(m))} />
          ))}
        </Group>
      ) : hits && query ? (
        <Hint>{tr('admin.roles.noHits')}</Hint>
      ) : null}
    </View>
  );
}

const CAP_ICON: Record<string, IconType> = { EVENT_CREATE: CalendarDays, NEWS_POST: Newspaper, POLL_CREATE: ListChecks, MENTION_ALL: AtSign };
const PLACE = { app: '/admin/apps', plugin: '/admin/plugins', plugin_manage: '/admin/plugins', personal: '/admin/programs' } as const;

type Tr = ReturnType<typeof useI18n>['t'];

/** Kurzer Name eines Rechts, auch für den Hinweis vor dem Löschen. */
export function rightTitle(r: RoleRight, tr: Tr, locale: Locale): string {
  const name = r.name ? manifestText(r.name, locale) : r.key;
  if (r.kind === 'important') return tr('admin.roles.important');
  if (r.kind === 'group') return cap(tr(`rudel.cap.${r.key}`));
  if (r.kind === 'personal') return tr(`admin.access.target.${r.key.replace('personal:', '')}`);
  if (r.kind === 'plugin_manage') return r.key === '*' ? tr('admin.roles.pluginsManage') : tr('admin.roles.pluginManage', { name });
  return tr(r.kind === 'app' ? 'admin.roles.app' : 'admin.roles.plugin', { name });
}

export function groupNames(r: RoleRight, tr: Tr): string {
  const hidden = r.groups.filter((g) => !g.name).length;
  return [...r.groups.flatMap((g) => (g.name ? [g.name] : [])), ...(hidden ? [tr('admin.roles.privateGroups', { count: hidden })] : [])].join(', ');
}

/** Ein Recht der Rolle; der Tipp führt dorthin, wo man es ändert. Gilt es in mehreren Gruppen, klappt die Zeile auf. */
export function RightRow({ right: r }: { right: RoleRight }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [open, setOpen] = useState(false);
  const Icon = r.kind === 'group' ? (CAP_ICON[r.key] ?? MessageCircle) : r.kind === 'important' ? Mail : r.kind === 'app' ? AppWindow : r.kind === 'plugin' || r.kind === 'plugin_manage' ? Plug : CodeXml;
  const row = {
    testID: r.kind === 'plugin_manage' ? `right-manage-${r.key}` : `right-${r.key}`,
    title: rightTitle(r, tr, locale),
    leading: <Icon size={20} color={t.text} strokeWidth={1.8} />,
  };
  const go = (href: string) => () => router.push(href as never);
  if (r.kind === 'important') return <Topic {...row} sub={tr('admin.roles.importantWhere')} open={false} onToggle={() => undefined} />;
  if (r.kind !== 'group') {
    const roles = r.roles.map((x) => manifestText(x, locale)).join(', ');
    return <Topic {...row} sub={roles ? tr('admin.roles.within', { roles }) : undefined} leads open={false} onToggle={go(PLACE[r.kind])} />;
  }
  const names = groupNames(r, tr);
  const only = r.groups.length === 1 ? r.groups[0] : null;
  if (only?.mine) return <Topic {...row} sub={names} leads open={false} onToggle={go(`/groups/${only.id}`)} />;
  const lines: ReactNode[] = r.groups.flatMap((g) => (g.mine ? [<ListRow key={g.id} testID={`right-group-${g.id}`} title={g.name} onPress={go(`/groups/${g.id}`)} />] : []));
  const foreign = groupNames({ ...r, groups: r.groups.filter((g) => !g.mine) }, tr);
  return (
    <Topic {...row} sub={names} open={open} onToggle={() => setOpen(!open)}>
      {lines.length ? <Group>{lines}</Group> : null}
      {foreign ? <Hint>{tr('admin.roles.foreignGroups', { names: foreign })}</Hint> : null}
    </Topic>
  );
}
