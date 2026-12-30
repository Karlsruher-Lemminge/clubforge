/**
 * Verwaltung › Änderungsverlauf (Server `config_history.py`): was sich an den Einstellungen geändert hat, je Stand mit
 * vorher und nachher. Zurücknehmen fragt immer nach und zeigt vorher, was jetzt gilt und was danach gelten würde. Dazu die
 * verschlüsselte Kopie außerhalb des Servers. Texte: `admin.history.*`; Feldnamen, die es schon im Protokoll gibt, von dort.
 */
import { dateLocale, fmtDayLong, fmtTerms, fmtTime, fmtWhen, type Locale } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { ApiError } from '../../src/auth/types';
import { useTerms } from '../../src/clubs/branding';
import { saveText } from '../../src/csv';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { DiscardDialog } from '../../src/ui/confirm';
import { type Access, FolderSheet, useAccessText } from '../../src/ui/drive-folder';
import { FS } from '../../src/ui/fonts';
import { ChevronDown } from '../../src/ui/icons';
import { Button, Card, EmptyState, Section, Skeleton, Tag, Text, TextField } from '../../src/ui/kit';
import { SelectLine } from '../../src/ui/select-line';
import { Sheet } from '../../src/ui/sheet';
import { useTheme } from '../../src/ui/theme';

const BASE = '/api/v1/admin/config-history';

type Target = 'none' | 'drive' | 's3';
interface Snapshot {
  id: string;
  at: string;
  changes: number;
  /** Änderungen ohne Eintrag im Protokoll, obwohl dort einer stehen müsste */
  unlogged: number;
  stored_at: string | null;
  first: boolean;
}
interface Backup {
  target: Target;
  recipients: string[];
  folder_id: string | null;
  folder_name: string | null;
  access: Access | null;
  can_delete: boolean | null;
  error: string | null;
  failing_since: string | null;
  checked_at: string | null;
  /** Ein Stand ist bestellt, der Worker hat ihn noch nicht festgehalten */
  pending: boolean;
  stored_at: string | null;
  stored_name: string | null;
  s3: boolean;
  drive: boolean;
}
interface Overview {
  snapshots: Snapshot[];
  latest: string | null;
  backup: Backup;
}
type Revert = 'yes' | 'sign_in' | 'secret' | 'manual';
interface Change {
  section: string;
  key: string;
  kind: 'added' | 'removed' | 'changed';
  name: unknown[];
  revert: Revert | null;
  unlogged: boolean;
  at: string | null;
  actor: string | null;
  fields: { field: string; before: unknown; after: unknown; revert: Revert | null }[];
}
interface Preview {
  now: unknown;
  target: unknown;
  done: boolean;
  changed_since: boolean;
  confirm: string;
}
interface Undo {
  snapshot: string;
  change: Change;
  field: string | null;
}

type Tr = ReturnType<typeof useI18n>['t'];

/** Ein Wert für Menschen; Verweise nennt der Server schon mit Namen, Geheimnisse nur als gesetzt oder nicht */
function show(v: unknown, field: string, tr: Tr, locale: Locale): string {
  if (v === null || v === undefined || v === '') return '–';
  if (typeof v === 'boolean') return v ? tr('admin.yes') : tr('admin.no');
  if (typeof v === 'string') return tr(`admin.history.value.${field}.${v}`, undefined, v);
  if (Array.isArray(v)) return v.length ? v.map((x) => show(x, field, tr, locale)).join(', ') : '–';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('secret' in o) return tr(o.secret ? 'admin.history.secretSet' : 'admin.history.secretNone');
    if ('ref' in o) return typeof o.name === 'string' ? o.name : tr('admin.history.unnamed');
    const own = o[locale] ?? o.de;
    return typeof own === 'string' ? own : JSON.stringify(v);
  }
  return String(v);
}

function useLabels() {
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const label = (key: string, fallback: string) => fmtTerms(tr(key, { groups: g.other }, fallback), g);
  return {
    field: (f: string) => label(`admin.history.field.${f}`, label(`admin.audit.field.${f}`, f)),
    section: (c: Change) => (c.section === 'settings' ? label(`admin.history.setting.${c.key}`, c.key) : label(`admin.history.section.${c.section}`, c.section)),
    name: (c: Change) => c.name.map((x) => show(x, '', tr, locale)).join(' · '),
    value: (v: unknown, f: string) => show(v, f, tr, locale),
  };
}

export default function ConfigHistory() {
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const { auth } = useSession();
  const a = useAdminAction();
  const { wrap } = a;
  const [s, setS] = useState<Overview | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    const next = await wrap(() => auth.apiGet<Overview>(BASE));
    if (next) setS(next);
  }, [auth, wrap]);
  useEffect(() => {
    void load();
  }, [load]);
  // Der Worker hält den bestellten Stand in wenigen Sekunden fest
  const pending = !!s?.backup.pending;
  useEffect(() => {
    if (!pending) return;
    const id = setInterval(() => void auth.apiGet<Overview>(BASE).then(setS).catch(() => undefined), 3000);
    return () => clearInterval(id);
  }, [auth, pending]);

  const now = async () => {
    if (await wrap(async () => (await auth.apiSend('POST', `${BASE}/now`), true))) await load();
  };
  const save = (id: string) => void wrap(() => saveText(auth, `${BASE}/${id}/file`, 'clubforge-einstellungen.json'));

  return (
    <AdminPage testID="admin-config-history-page" title={tr('admin.home.history')} subtitle={tr('admin.home.historySub')} action={a}>
      <View style={{ gap: 22, maxWidth: 860 }}>
        <Hint>{tr('admin.history.intro')}</Hint>
        {!s ? (
          a.error ? <Button kind="secondary" label={tr('plugins.page.reload')} onPress={() => void load()} /> : <Skeleton />
        ) : (
          <>
            <BackupCard backup={s.backup} onEdit={() => setEditing(true)} />
            <Section title={tr('admin.history.changes')} testID="history-list">
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <Button testID="history-now" kind="secondary" label={tr('admin.history.now')} disabled={a.busy || pending} onPress={() => void now()} />
                {s.latest ? <Button testID="history-download" kind="ghost" label={tr('admin.history.download')} disabled={a.busy} onPress={() => save(s.latest!)} /> : null}
              </View>
              <Hint testID="history-checked">
                {pending ? tr('admin.history.pending') : s.backup.checked_at ? tr('admin.history.checked', { when: fmtWhen(s.backup.checked_at, dl) }) : tr('admin.history.never')}
              </Hint>
              {s.snapshots.every((x) => x.first) ? <EmptyState testID="history-empty" title={tr('admin.history.empty')}>{tr('admin.history.emptyHelp')}</EmptyState> : null}
              {s.snapshots.map((x) => (
                <SnapshotRow key={x.id} snapshot={x} open={open === x.id} onToggle={() => setOpen(open === x.id ? null : x.id)} onUndo={(change, field) => setUndo({ snapshot: x.id, change, field })} onDownload={() => save(x.id)} />
              ))}
              <Hint>{tr('admin.history.keep')}</Hint>
            </Section>
          </>
        )}
      </View>
      {undo ? (
        <UndoDialog
          undo={undo}
          onClose={() => setUndo(null)}
          onDone={() => {
            setUndo(null);
            // erst laden: Jeder Aufruf löscht die Rückmeldung des vorigen
            void load().then(() => wrap(async () => true, tr('admin.history.undone')));
          }}
        />
      ) : null}
      {editing && s ? (
        <BackupSheet
          backup={s.backup}
          onClose={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            void load();
          }}
        />
      ) : null}
    </AdminPage>
  );
}

function SnapshotRow({ snapshot: s, open, onToggle, onUndo, onDownload }: { snapshot: Snapshot; open: boolean; onToggle: () => void; onUndo: (c: Change, field: string | null) => void; onDownload: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const { auth } = useSession();
  const { error, wrap } = useAdminAction();
  const [list, setList] = useState<Change[] | null>(null);
  useEffect(() => {
    if (open && !list) void wrap(() => auth.apiGet<{ changes: Change[] }>(`${BASE}/${s.id}`)).then((r) => r && setList(r.changes));
  }, [open, list, auth, wrap, s.id]);
  const sub = s.first ? tr('admin.history.first') : [tr('admin.history.count', { count: s.changes }), ...(s.unlogged ? [tr('admin.history.unloggedCount', { count: s.unlogged })] : [])].join(' · ');
  return (
    <View testID={`history-${s.id}`} style={{ borderBottomWidth: 1, borderColor: t.divider }}>
      <Pressable testID={`history-${s.id}-open`} onPress={onToggle} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} style={({ pressed }) => [styles.head, pressed && { backgroundColor: t.surface2 }]}>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text style={{ fontSize: FS.md, lineHeight: 22, fontWeight: '700', color: t.text }}>{fmtDayLong(s.at, dl)}, {fmtTime(s.at, dl)}</Text>
          <Text style={{ fontSize: FS.sm + 1, color: s.unlogged ? t.text : t.muted }}>{sub}</Text>
        </View>
        <View style={open ? { transform: [{ rotate: '180deg' }] } : undefined}>
          <ChevronDown size={18} color={t.muted} strokeWidth={2.2} />
        </View>
      </Pressable>
      {open ? (
        <View style={{ gap: 14, paddingBottom: 16 }}>
          {error ? <Text accessibilityRole="alert" style={{ fontSize: FS.md, color: t.danger }}>{error}</Text> : null}
          {!list && !error ? <Skeleton rows={2} /> : null}
          {list?.map((c) => <ChangeCard key={`${c.section}/${c.key}`} change={c} onUndo={(field) => onUndo(c, field)} />)}
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID={`history-${s.id}-download`} kind="ghost" label={tr('admin.history.downloadThis')} onPress={onDownload} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

function ChangeCard({ change: c, onUndo }: { change: Change; onUndo: (field: string | null) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const L = useLabels();
  const name = L.name(c);
  const id = `change-${c.section}-${c.key}`;
  const button = (revert: Revert | null, field: string | null) =>
    revert === 'yes' ? <Button testID={`${id}${field ? `-${field}` : ''}-undo`} kind="ghost" label={tr('admin.history.undo')} a11yLabel={`${tr('admin.history.undo')}: ${[L.section(c), name, field && L.field(field)].filter(Boolean).join(', ')}`} onPress={() => onUndo(field)} /> : null;
  // Warum es keinen Knopf gibt, steht einmal je Änderung und nicht an jedem Feld
  const why = [...new Set([c.revert, ...c.fields.map((f) => f.revert)])].filter((r): r is Revert => !!r && r !== 'yes');
  return (
    <Card testID={id}>
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
          <Text style={{ flexShrink: 1, fontSize: FS.md, lineHeight: 22, fontWeight: '700', color: t.text }}>{[L.section(c), name].filter(Boolean).join(': ')}</Text>
          {c.kind === 'changed' ? null : <Tag label={tr(`admin.history.kind.${c.kind}`)} tone={c.kind === 'removed' ? 'signal' : 'chip'} />}
          {c.unlogged ? <Tag testID={`${id}-unlogged`} label={tr('admin.history.unlogged')} tone="outline" /> : null}
        </View>
        {c.at ? <Hint>{tr('admin.history.by', { name: c.actor ?? tr('admin.system'), when: fmtWhen(c.at, dl) })}</Hint> : null}
        {c.fields.map((f) => (
          <View key={f.field} testID={`${id}-${f.field}`} style={{ gap: 2, paddingTop: 8, borderTopWidth: 1, borderTopColor: t.divider }}>
            <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{L.field(f.field)}</Text>
            {c.kind === 'changed' ? <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.muted }}>{tr('admin.history.before', { value: L.value(f.before, f.field) })}</Text> : null}
            <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>{c.kind === 'changed' ? tr('admin.history.after', { value: L.value(f.after, f.field) }) : L.value(c.kind === 'added' ? f.after : f.before, f.field)}</Text>
            {f.revert === 'yes' ? <View style={{ alignSelf: 'flex-start' }}>{button(f.revert, f.field)}</View> : null}
          </View>
        ))}
        {c.revert === 'yes' ? <View style={{ alignSelf: 'flex-start' }}>{button(c.revert, null)}</View> : null}
        {why.map((r) => <Hint key={r} testID={`${id}-why-${r}`}>{tr(`admin.history.why.${r}`)}</Hint>)}
      </View>
    </Card>
  );
}

/** Zweiter Schritt vor dem Zurücknehmen. Der Server verlangt den Wert aus dieser Vorschau (`confirm`). */
function UndoDialog({ undo: u, onClose, onDone }: { undo: Undo; onClose: () => void; onDone: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const { busy, error, wrap } = useAdminAction();
  const L = useLabels();
  const [p, setP] = useState<Preview | null>(null);
  const [stale, setStale] = useState(false);
  const { change: c, field, snapshot } = u;
  const what = { section: c.section, key: c.key, field };

  const look = useCallback(async () => {
    setP(null);
    const r = await wrap(() => auth.apiSend<Preview>('POST', `${BASE}/${snapshot}/preview`, { section: c.section, key: c.key, field }));
    if (r) setP(r);
  }, [auth, wrap, snapshot, c.section, c.key, field]);
  useEffect(() => {
    void look();
  }, [look]);

  const go = async () => {
    if (!p || busy) return;
    const r = await wrap(async () => {
      try {
        await auth.apiSend('POST', `${BASE}/${snapshot}/undo`, { ...what, confirm: p.confirm });
        return 'done';
      } catch (e) {
        if (e instanceof ApiError && e.code === 'stale') return 'stale';
        throw e;
      }
    });
    if (r === 'done') onDone();
    if (r === 'stale') {
      setStale(true);
      await look();
    }
  };
  // Beim Anlegen und Löschen gibt es kein Feld, nur da oder nicht da
  const value = (v: unknown) => (field ? L.value(v, field) : tr(v ? 'admin.history.there' : 'admin.history.gone'));
  const consequence = tr(`admin.history.consequence.${c.section}_${c.kind}`, undefined, '');
  const line = { fontSize: FS.md, lineHeight: 22, color: t.text } as const;
  return (
    <DiscardDialog
      testID="undo-dialog"
      title={tr('admin.history.undoTitle')}
      body={[L.section(c), L.name(c), field && L.field(field)].filter(Boolean).join(' · ')}
      stay={{ testID: 'undo-stay', label: tr('admin.history.undoStay'), onPress: onClose }}
      discard={p && !p.done ? { testID: 'undo-go', label: tr('admin.history.undoGo'), onPress: () => void go() } : undefined}
    >
      {error ? <Text testID="undo-error" accessibilityRole="alert" style={[line, { color: t.danger }]}>{error}</Text> : null}
      {!p ? (
        error ? null : <Skeleton rows={2} />
      ) : p.done ? (
        <Text testID="undo-nothing" style={line}>{tr('admin.history.undoNothing')}</Text>
      ) : (
        <View style={{ gap: 6 }}>
          <Text testID="undo-now" style={line}>{tr('admin.history.undoNow', { value: value(p.now) })}</Text>
          <Text testID="undo-then" style={[line, { fontWeight: '700' }]}>{tr('admin.history.undoThen', { value: value(p.target) })}</Text>
          {p.changed_since || stale ? <Text testID="undo-since" accessibilityRole="alert" style={[line, { color: t.danger }]}>{tr(stale ? 'admin.history.undoStale' : 'admin.history.undoSince')}</Text> : null}
          {consequence ? <Hint testID="undo-consequence">{consequence}</Hint> : null}
        </View>
      )}
    </DiscardDialog>
  );
}

function BackupCard({ backup: b, onEdit }: { backup: Backup; onEdit: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const accessText = useAccessText();
  const line = { fontSize: FS.md, lineHeight: 22, color: t.text } as const;
  const warn = { ...line, color: t.danger };
  return (
    <Section title={tr('admin.history.copy')} testID="history-copy">
      <Card>
        <View style={{ gap: 8 }}>
          {b.target === 'none' ? (
            <Text testID="copy-off" style={line}>{tr('admin.history.copyOff')}</Text>
          ) : (
            <>
              <Text testID="copy-where" style={[line, { fontWeight: '700' }]}>{b.target === 'drive' ? tr('admin.history.copyDrive', { name: b.folder_name ?? '' }) : tr('admin.history.copyS3')}</Text>
              <Hint testID="copy-last">{b.stored_at ? tr('admin.history.copyLast', { when: fmtWhen(b.stored_at, dl) }) : tr('admin.history.copyWaiting')}</Hint>
              {b.error ? <Text testID="copy-error" accessibilityRole="alert" style={warn}>{tr('admin.history.copyError', { error: b.error })}</Text> : null}
              {b.target === 'drive' ? <Hint testID="copy-access">{accessText(b.access)}</Hint> : null}
              {b.target === 'drive' && b.access?.anyone ? <Text testID="copy-anyone" accessibilityRole="alert" style={warn}>{tr('admin.history.copyAnyone')}</Text> : null}
              {b.target === 'drive' && b.can_delete ? <Hint testID="copy-can-delete">{tr('admin.history.copyCanDelete')}</Hint> : null}
            </>
          )}
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="copy-edit" kind="secondary" label={tr(b.target === 'none' ? 'admin.history.copySetup' : 'admin.history.copyEdit')} onPress={onEdit} />
          </View>
        </View>
      </Card>
    </Section>
  );
}

function BackupSheet({ backup: b, onClose, onSaved }: { backup: Backup; onClose: () => void; onSaved: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const accessText = useAccessText();
  const a = useAdminAction();
  const [target, setTarget] = useState<Target>(b.target);
  const [keys, setKeys] = useState(b.recipients.join('\n'));
  const [folder, setFolder] = useState(b.folder_id ? { id: b.folder_id, name: b.folder_name ?? '', access: b.access } : null);
  const [picking, setPicking] = useState(false);
  const recipients = keys.split(/[\s,]+/).filter(Boolean);
  const ready = target === 'none' || (recipients.length > 0 && (target !== 'drive' || !!folder));
  const dirty = target !== b.target || recipients.join() !== b.recipients.join() || (folder?.id ?? null) !== b.folder_id;
  // Was es auf diesem Server nicht gibt, steht nicht zur Wahl, außer es ist schon gewählt
  const options = (['none', 'drive', 's3'] as const).filter((k) => k === 'none' || b[k] || b.target === k);

  const save = async () => {
    const body = { target, recipients, folder_id: target === 'drive' ? folder?.id : null };
    if (await a.wrap(async () => (await auth.apiSend('PUT', `${BASE}/backup`, body), true))) onSaved();
  };
  if (picking) {
    return (
      <FolderSheet
        target={{ title: tr('admin.history.copyFolder'), writes: true, hint: tr('admin.history.copyFolderHelp') }}
        onClose={() => setPicking(false)}
        onTake={(f) => {
          setFolder(f);
          setPicking(false);
        }}
      />
    );
  }
  return (
    <Sheet testID="copy-sheet" title={tr('admin.history.copy')} onClose={onClose} dirty={dirty} footer={<Button testID="copy-save" label={tr('common.save')} disabled={a.busy || !ready || !dirty} onPress={() => void save()} />}>
      <View style={{ gap: 16 }}>
        <Hint>{tr('admin.history.copyHelp')}</Hint>
        {a.error ? <Text testID="copy-sheet-error" accessibilityRole="alert" style={{ fontSize: FS.md, color: t.danger }}>{a.error}</Text> : null}
        <SelectLine testID="copy-target" label={tr('admin.history.copyTarget')} value={target} onChange={setTarget} options={options.map((k) => ({ key: k, label: tr(`admin.history.target.${k}`), testID: `copy-target-${k}` }))} />
        {options.length === 1 ? <Hint testID="copy-no-target">{tr('admin.history.copyNoTarget')}</Hint> : null}
        {target === 'drive' ? (
          <View style={{ gap: 6 }}>
            {folder ? <Text testID="copy-folder" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{folder.name}</Text> : null}
            {folder ? <Hint>{accessText(folder.access)}</Hint> : null}
            {folder?.access?.anyone ? <Text accessibilityRole="alert" style={{ fontSize: FS.md, color: t.danger }}>{tr('admin.history.copyAnyone')}</Text> : null}
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="copy-pick" kind="secondary" label={tr(folder ? 'admin.drive.changeFolder' : 'admin.drive.pickFolder')} disabled={!b.drive} onPress={() => setPicking(true)} />
            </View>
          </View>
        ) : null}
        {target === 'none' ? null : <TextField testID="copy-keys" label={tr('admin.history.copyKeys')} help={tr('admin.history.copyKeysHelp')} value={keys} onChangeText={setKeys} multiline autoCapitalize="none" autoCorrect={false} spellCheck={false} placeholder="age1…" />}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 10, minHeight: 48 },
});
