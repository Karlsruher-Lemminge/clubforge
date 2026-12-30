/**
 * Jeder Text, den App und core über einen Schlüssel holen, steht in beiden Sprachen. Feste Schlüssel liest der Test aus
 * den Quellen, zusammengesetzte (`notify.${key}`) prüft er für jede Ausprägung der Listen in core. Das ersetzt die
 * deutschen Ersatztexte, die früher im Code neben dem Katalog standen.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { PERSONAL_RIGHTS } from '../access';
import { APP_CLAIMS, APP_ICONS } from '../apps';
import { BELL_BUNDLES, BELL_DECISIONS } from '../bell';
import { AUTH_EMAIL_SOURCES, AUTH_PROVIDER_REASONS, AUTH_TEMPLATES } from '../auth-flow';
import { MODULE_TOPICS, MODULES, TERM_KEYS } from '../club-config';
import { ADDRESS_STATES, CHANGE_FIELDS, CHANGE_OPS, CONFLICT_KINDS, CONTACT_FIELDS, CSV_ADDRESS_FIELDS, CSV_FIELDS, RUN_STATUSES } from '../member-source';
import { GROUP_ICONS } from '../group-icons';
import { GOOGLE_GROUP_ERRORS, GOOGLE_GROUP_STATUSES } from '../google-groups';
import { HOLIDAY_REGIONS, HOLIDAYS, LOCAL_HOLIDAYS } from '../holidays';
import { GROUP_SORTS } from '../group-sort';
import { REPORT_REASONS } from '../moderation';
import { SERVICE_LINK_KINDS } from '../service-link';
import { RANGE_PRESETS } from '../search-filters';
import { NOTIFICATION_LEVELS } from '../notification-levels';
import { NOTIFICATION_MATRIX, REMINDER_OPTIONS } from '../notification-matrix';
import { PLUGIN_AUDIT_ACTIONS } from '../plugins-admin';
import { DELETION_STATUSES, EXPORT_STATUSES } from '../privacy';
import { PROFILE_FIELDS, PROFILE_VISIBILITIES } from '../profile';
import { QUICK_KINDS, QUICK_PAGES } from '../quick-search';
import { type CatalogNode, catalogs, type Locale } from './index';

const LOCALES: Locale[] = ['de', 'en'];
const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const SOURCES = ['packages/core/src', 'apps/mobile/app', 'apps/mobile/src'];

function node(locale: Locale, key: string): CatalogNode | undefined {
  let cur: CatalogNode | undefined = catalogs[locale] as unknown as CatalogNode;
  for (const part of key.split('.')) {
    if (cur == null || typeof cur === 'string') return undefined;
    cur = (cur as Record<string, CatalogNode>)[part];
  }
  return cur;
}

const isText = (n: CatalogNode | undefined) => typeof n === 'string' || (!!n && typeof n === 'object' && 'one' in n && 'other' in n);

function missing(keys: Iterable<string>, test: (n: CatalogNode | undefined) => boolean = isText): string[] {
  const out: string[] = [];
  for (const key of keys) for (const loc of LOCALES) if (!test(node(loc, key))) out.push(`${loc}: ${key}`);
  return out;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const NAMESPACES = new Set(Object.keys(catalogs.de));
const FIXED = /\b(?:tr|t|msg)\(\s*'([a-z]\w*(?:\.\w+)+)'|\btranslate\(\s*[\w.'"]+,\s*'([a-z]\w*(?:\.\w+)+)'/g;
const PREFIX = /\b(?:tr|t|msg)\(\s*`([a-z]\w*(?:\.\w+)*)\.\$\{|\btranslate\(\s*[\w.'"]+,\s*`([a-z]\w*(?:\.\w+)*)\.\$\{/g;

function keysInSources(re: RegExp): Set<string> {
  const keys = new Set<string>();
  for (const dir of SOURCES)
    for (const file of sourceFiles(join(ROOT, dir)))
      for (const m of readFileSync(file, 'utf8').matchAll(re)) {
        const key = m[1] ?? m[2];
        if (NAMESPACES.has(key.split('.')[0])) keys.add(key);
      }
  return keys;
}

describe('Katalog deckt den Code ab', () => {
  it('feste Schlüssel in App und core', () => {
    const keys = keysInSources(FIXED);
    expect(keys.size).toBeGreaterThan(1000);
    expect(missing(keys)).toEqual([]);
  });

  it('Präfixe zusammengesetzter Schlüssel', () => {
    const isGroup = (n: CatalogNode | undefined) => !!n && typeof n === 'object' && !isText(n);
    expect(missing(keysInSources(PREFIX), isGroup)).toEqual([]);
  });

  it('jede Ausprägung der Listen in core', () => {
    const keys = [
      ...NOTIFICATION_MATRIX.flatMap((r) => [`notify.${r.key}`, `notify.group.${r.group}`, ...(r.hint ? [`notify.hint.${r.key}`] : [])]),
      ...NOTIFICATION_LEVELS.flatMap((l) => [`notify.level.${l}.title`, `notify.level.${l}.body`]),
      ...Object.keys(BELL_BUNDLES).map((k) => `notify.bundle.${k}`),
      // wartend zählt „noch offen“ zu „neu“
      ...Object.keys(BELL_DECISIONS).filter((k) => k in BELL_BUNDLES && k !== 'report_escalated').map((k) => `notify.task.${k}`),
      ...REMINDER_OPTIONS.flatMap((r) => [`notify.reminders.${r.min}`, `calendar.reminder.${r.min}`]),
      ...GROUP_SORTS.map((k) => `rudel.sort.${k}`),
      ...GROUP_ICONS.flatMap((k) => [`rudel.icons.${k}`, `rudel.iconWords.${k}`]),
      ...['time', 'location', 'title', 'capacity'].flatMap((f) => [`calendar.history.field.${f}`, `calendar.history.none.${f}`]),
      ...HOLIDAYS.map((k) => `calendar.holidays.${k}`),
      ...HOLIDAY_REGIONS.map((k) => `admin.holidays.region.${k}`),
      ...Object.values(LOCAL_HOLIDAYS).flat().map((k) => `admin.holidays.localHelp.${k}`),
      ...SERVICE_LINK_KINDS.map((k) => `common.link.${k}`),
      ...REPORT_REASONS.map((r) => `moderation.reason.${r}`),
      ...['message', 'member_profile', 'news_post', 'attachment'].map((k) => `moderation.reportTitle.${k}`),
      ...PROFILE_FIELDS.flatMap((f) => [`profile.field.${f}`, `admin.profileField.${f}`, `directory.field.${f}`]),
      ...PROFILE_VISIBILITIES.map((v) => `profile.visibility.${v}`),
      ...MODULE_TOPICS.map((x) => `admin.modules.topic.${x.key}`),
      ...MODULES.flatMap((m) => [`admin.modules.item.${m.key}.label`, `admin.modules.item.${m.key}.help`]),
      ...TERM_KEYS.map((k) => `admin.term.${k}`),
      ...DELETION_STATUSES.flatMap((s) => [`profile.deletionStatus.${s}`, `admin.deletion.status.${s}`]),
      ...EXPORT_STATUSES.map((s) => `profile.exportStatus.${s}`),
      ...RUN_STATUSES.map((s) => `admin.ms.runStatus.${s}`),
      ...GOOGLE_GROUP_ERRORS.map((k) => `admin.ggroups.error.${k}`),
      ...GOOGLE_GROUP_STATUSES.map((k) => `admin.ggroups.status.${k}`),
      ...['api', 'account', 'role', 'key', 'map'].map((k) => `admin.ggroups.step.${k}`),
      ...['config', 'map', 'unmap', 'confirm', 'sync', 'applied'].map((k) => `admin.audit.action.google_groups_${k}`),
      ...['connect', 'disconnect', 'target_set', 'target_delete'].map((k) => `admin.audit.action.drive_${k}`),
      'admin.audit.area.drive',
      ...['invalid_state', 'drive_denied', 'drive_scope_missing', 'drive_refused', 'forbidden', 'drive_unreachable'].map((k) => `admin.drive.error.${k}`),
      ...CHANGE_OPS.map((s) => `admin.ms.op.${s}`),
      ...CONFLICT_KINDS.flatMap((s) => [`admin.ms.todoKind.${s}.title`, `admin.ms.todoKind.${s}.why`]),
      ...CHANGE_FIELDS.map((s) => `admin.ms.field.${s}`),
      ...[...CSV_FIELDS, ...CSV_ADDRESS_FIELDS].map((s) => `admin.ms.column.${s}`),
      ...['primary', ...CONTACT_FIELDS].map((s) => `admin.ms.fieldName.${s}`),
      ...ADDRESS_STATES.map((s) => `admin.ms.probeState.${s}`),
      ...['source', 'fields', 'columns', 'groups', 'preview'].map((s) => `admin.ms.step.${s}`),
      ...['going', 'maybe', 'declined', 'waitlist'].map((s) => `calendar.status.${s}`),
      ...RANGE_PRESETS.map((p) => `search.preset.${p}`),
      ...QUICK_PAGES.flatMap((p) => [p.label, p.hint]).filter((k) => k !== undefined),
      // Personen, Gruppen und Termine heißen wie im Verein
      ...[...QUICK_KINDS.filter((k) => !['person', 'group', 'event'].includes(k)), 'server'].map((k) => `quick.kind.${k}`),
      ...AUTH_TEMPLATES.map((k) => `admin.auth.template.${k}`),
      'admin.auth.template.email',
      ...AUTH_EMAIL_SOURCES.map((k) => `admin.auth.source.${k}`),
      ...AUTH_PROVIDER_REASONS.map((k) => `admin.auth.reason.${k}`),
      ...PLUGIN_AUDIT_ACTIONS.map((k) => `admin.audit.action.plugin_${k}`),
      ...PERSONAL_RIGHTS.map((k) => `admin.access.target.${k}`),
      ...PERSONAL_RIGHTS.flatMap((r) => [`personal.right.${r}`, `personal.rightHelp.${r}`]),
      ...['action.member_identity_link', 'action.personal_change', 'action.personal_key_create', 'action.personal_key_revoke', 'area.personal', 'area.personal_key', 'action.assistant_connect', 'action.assistant_disconnect', 'action.assistant_end_unlisted', 'action.assistant_reuse', 'area.assistant'].map((k) => `admin.audit.${k}`),
      ...APP_CLAIMS.flatMap((c) => [`apps.claim.${c}`, `apps.claimHelp.${c}`]),
      ...APP_ICONS.map((i) => `apps.icon.${i}`),
      ...['area.app', ...['create', 'update', 'secret', 'delete', 'role_create', 'role_update', 'role_delete', 'code_reuse'].map((k) => `action.app_${k}`)].map((k) => `admin.audit.${k}`),
      ...['action.access_set', 'area.access', ...['everyone', 'club_admins', 'club_roles', 'rudel_ids', 'member_ids'].map((k) => `field.${k}`)].map((k) => `admin.audit.${k}`),
    ];
    expect(missing(keys)).toEqual([]);
  });
});

describe('Begriffe des Vereins am Anfang', () => {
  /** Platzhalter, in denen Begriffe des Vereins stehen (im Englischen klein: „group“, „the event“) */
  const TERM =
    /^(one|other|new|none|compound|in|(the|this|a|none)(Nom|Gen|Dat|Acc)|(the|this|a|none)\.\w+|(event|group|topic|member|channel|department)(s|Nom|Gen|Dat|Acc|\.\w+(\.\w+)?)?)$/;

  it('jeder Satz, der mit einem Begriff beginnt, nutzt {^…}', () => {
    const wrong: string[] = [];
    const walk = (n: CatalogNode, path: string) => {
      if (typeof n !== 'string') return Object.entries(n).forEach(([k, v]) => walk(v, path ? `${path}.${k}` : k));
      for (const m of n.matchAll(/(?:^|[.!?]["“”»)]?\s+|\n)[„“"]?\{([\w.]+)\}/g)) if (TERM.test(m[1])) wrong.push(`${path}: ${n}`);
    };
    for (const loc of LOCALES) walk(catalogs[loc] as unknown as CatalogNode, loc);
    expect(wrong).toEqual([]);
  });

  it('allein stehende Begriffe (Titel, Beschriftung) laufen durch cap()', () => {
    const term = String.raw`(?:g|[A-Z]|terms\.[a-z]+)\.(?:one|other)`;
    const raw = new RegExp(String.raw`(?:\b(?:title|label|a11yLabel|placeholder)(?:=\{|: )|<[A-Z]\w*>\{)${term}\b(?!\.)`, 'g');
    const wrong: string[] = [];
    for (const dir of ['apps/mobile/app', 'apps/mobile/src'])
      for (const file of sourceFiles(join(ROOT, dir))) for (const m of readFileSync(file, 'utf8').matchAll(raw)) wrong.push(`${file.slice(ROOT.length)}: ${m[0]}`);
    expect(wrong).toEqual([]);
  });
});
