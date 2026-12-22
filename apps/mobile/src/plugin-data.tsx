/**
 * Anbindung der Plugin-Bausteine an Datenbank und Server (Schnittstellen § 4 und § 6).
 *
 * `sync: true`: `extension_record` aus dem Sync, Absenden als Command `ext.submit`, auch offline; der Entwurf liegt in der
 * lokalen Tabelle `draft` und verschwindet mit ihr beim Abmelden. `sync: false` ist vertraulich: Lesen und Absenden nur
 * online über REST, nie als Command (sonst stünde es in `command_queue` und `command_log`), der Entwurf nur im
 * Arbeitsspeicher.
 */
import {
  extDelete,
  extSubmit,
  type FormValues,
  loadPluginDraft,
  type PluginBlock,
  type PluginCollection,
  pluginColumns,
  type PluginDraft,
  type PluginFormBlock,
  type PluginOwner,
  pluginRecordsUrl,
  pluginRecordUrl,
  pluginRows,
  pluginText,
  type PluginTableBlock,
  type PluginText,
  Q_MEMBER_NAMES,
  Q_PLUGIN_MEMBERS,
  Q_PLUGIN_OWNER,
  Q_PLUGIN_RECORDS,
  savePluginDraft,
  stableId,
  uuid7,
} from '@clubforge/core';
import type { AbstractPowerSyncDatabase } from '@powersync/common';
import { usePowerSync, useQuery } from '@powersync/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { ApiError, type AuthClient } from './auth/types';
import { useConnected } from './connection';
import { useErrorText, useI18n } from './i18n';
import { useMe, useSession } from './session';
import { FS } from './ui/fonts';
import { Button, Text } from './ui/kit';
import { type MemberLookup, PluginFrame } from './ui/plugin-fields';
import { PluginFormView } from './ui/plugin-form';
import { PluginTableView } from './ui/plugin-table';
import { useTheme } from './ui/theme';

function useMemberLookup(): MemberLookup {
  const db = usePowerSync();
  return useMemo(
    () => ({
      search: async (q) =>
        (await db.getAll<{ id: string; display_name: string }>(Q_PLUGIN_MEMBERS, [q.replace(/[\\%_]/g, '\\$&')])).map((m) => ({ id: m.id, name: m.display_name })),
      names: async (ids) => new Map((await db.getAll<{ id: string; display_name: string }>(Q_MEMBER_NAMES, [JSON.stringify(ids)])).map((m) => [m.id, m.display_name])),
    }),
    [db],
  );
}

// ---------------------------------------------------------------- Formular

/**
 * Vertrauliche Entwürfe, nur im Speicher und an die geöffnete Datenbank gebunden: Nach Abmelden oder Vereinswechsel sind
 * sie nicht mehr erreichbar. `attempt` ist ein Versuch mit unklarem Ausgang; dieselben Angaben gehen mit derselben ID
 * erneut hinaus, damit eine verlorene Antwort keinen zweiten Datensatz ergibt.
 */
interface MemoryDraft {
  values: FormValues;
  attempt?: { id: string; body: string };
}
const memory = new WeakMap<object, Map<string, MemoryDraft>>();
function memoryDrafts(db: object): Map<string, MemoryDraft> {
  let m = memory.get(db);
  if (!m) memory.set(db, (m = new Map()));
  return m;
}

/** Tabellen derselben Sammlung laden nach einer Einsendung neu; synchronisierte tun das von selbst. */
const watchers = new Set<(path: string) => void>();

async function sendOnline(auth: AuthClient, path: string, owner: PluginOwner, data: Record<string, unknown>, draft: MemoryDraft): Promise<void> {
  // Bei `member` ohne ID: Der Server setzt die Person ein, die App kennt ihre Kennung für das Plugin nicht
  const target = owner.type === 'club' || owner.type === 'member' ? { type: owner.type } : { type: owner.type, id: owner.id };
  const body = JSON.stringify({ target, data });
  if (draft.attempt?.body !== body) draft.attempt = { id: uuid7(), body };
  try {
    await auth.apiSend('POST', path, { id: draft.attempt.id, owner: target, data });
  } catch (e) {
    if (e instanceof ApiError && e.status > 0 && e.status < 500) draft.attempt = undefined;
    throw e;
  }
}

export interface PluginBlockProps {
  /** Slug, zugleich Namespace */
  plugin: string;
  collection: PluginCollection;
  /** Woran die Stelle hängt; passt es nicht zur Sammlung, erscheint nichts */
  owner: PluginOwner;
  /** `group_ids` aus `GET /plugins`: freigegebene Gruppen, `null` = alle, leer = keine */
  groupIds: string[] | null;
}

/** Was darf ich an diesem Besitzer? `null`, bis die lokale Abfrage antwortet, bei Privatem und bei falscher Art. */
function useOwnerRights(collection: PluginCollection, owner: PluginOwner, groupIds: string[] | null) {
  const me = useMe();
  const { data } = useQuery<{ approved: number; can_create: number }>(Q_PLUGIN_OWNER, [
    owner.type,
    owner.type === 'member' ? (owner.id ?? me) : owner.id,
    groupIds && JSON.stringify(groupIds),
    me,
    collection.write_by_role ? 1 : 0,
    collection.write_needs_edit ? 1 : 0,
  ]);
  return owner.type === collection.owner && data[0] ? { approved: !!data[0].approved, create: !!data[0].can_create } : null;
}

/** Erscheint nur, wo die Person etwas anlegen darf. */
export function PluginForm(props: PluginBlockProps & { block: PluginFormBlock; name: PluginText }) {
  const me = useMe();
  const { plugin, block, owner } = props;
  const rights = useOwnerRights(props.collection, owner, props.groupIds);
  if (!rights?.create || !props.collection.write) return null;
  const id = stableId('plugin-draft', me, plugin, block.id, owner.type, owner.id ?? '');
  return <ConnectedForm key={id} {...props} draftId={id} />;
}

const SAVE_AFTER_MS = 400;

function ConnectedForm({ plugin, name, block, collection, owner, draftId }: PluginBlockProps & { block: PluginFormBlock; name: PluginText; draftId: string }) {
  const db = usePowerSync() as AbstractPowerSyncDatabase;
  const { auth } = useSession();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const online = useConnected();
  const members = useMemberLookup();
  const sync = !!collection.sync;
  const [loaded, setLoaded] = useState<{ draft: PluginDraft | null; round: number } | null>(null);
  const { data: results } = useQuery<{ ids: string | null }>("SELECT group_concat(id) AS ids FROM command_result WHERE name = 'ext.submit'");
  const answers = results[0]?.ids ?? '';
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; values: FormValues } | null>(null);
  /** Im Formular steht etwas: Dann lädt nichts nach, sonst ginge es beim Tippen verloren. */
  const filled = useRef(false);

  const flush = useCallback(async () => {
    const p = pending.current;
    if (!p) return;
    clearTimeout(p.timer);
    pending.current = null;
    await savePluginDraft(db, draftId, p.values).catch(() => {});
  }, [db, draftId]);
  useEffect(() => () => void flush(), [flush]);

  // Beim Öffnen und nach jeder Antwort des Servers: Abgelehntes kommt ins leere Formular zurück, Angenommenes fällt weg
  const load = useCallback(async () => {
    await flush();
    const values = memoryDrafts(db).get(draftId)?.values;
    const draft = sync ? await loadPluginDraft(db, draftId, block).catch(() => null) : values && Object.keys(values).length ? { values, rejected: null } : null;
    if (filled.current) return;
    filled.current = !!draft;
    setLoaded((l) => (l && !draft ? l : { draft, round: (l?.round ?? 0) + 1 }));
    // Der Block kommt bei jeder Abfrage neu aus dem Manifest; geladen wird nur je Formular
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, draftId, sync, flush]);
  useEffect(() => void load(), [load, answers]);

  const onChange = (values: FormValues) => {
    filled.current = Object.values(values).some((v) => v.trim());
    if (!sync) {
      const drafts = memoryDrafts(db);
      drafts.set(draftId, { ...drafts.get(draftId), values });
      return;
    }
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = { values, timer: setTimeout(() => void flush(), SAVE_AFTER_MS) };
  };

  if (!loaded) return null;
  const { draft, round } = loaded;
  return (
    <PluginFormView
      key={round}
      pluginName={name}
      block={block}
      collection={collection}
      initial={draft?.values}
      notice={
        !draft ? null : draft.rejected ? { error: true, text: tr('pluginBlocks.rejected', { reason: errorText(new ApiError(422, draft.rejected.code ?? undefined, draft.rejected.detail ?? undefined)) }) } : { text: tr('pluginBlocks.draft') }
      }
      online={online}
      members={members}
      onChange={onChange}
      onEmpty={() => void load()}
      errorText={errorText}
      onSubmit={async (data, values) => {
        if (sync) {
          if (pending.current) clearTimeout(pending.current.timer);
          pending.current = null;
          await extSubmit(db, { plugin, collection: block.collection, id: uuid7(), owner_type: owner.type, owner_id: owner.id, data }, { id: draftId, values });
          filled.current = false;
          return online ? 'saved' : 'queued';
        }
        const drafts = memoryDrafts(db);
        const mine = drafts.get(draftId) ?? { values };
        drafts.set(draftId, mine);
        const path = pluginRecordsUrl(plugin, block.collection);
        await sendOnline(auth, path, owner, data, mine);
        drafts.delete(draftId);
        filled.current = false;
        for (const w of watchers) w(path);
        return 'sent';
      }}
    />
  );
}

// ---------------------------------------------------------------- Tabelle

/**
 * Ohne `owner` alle Einträge, die die Person sehen darf (Seite des Plugins, Verwaltung). Wo die Freigabe keine neuen
 * Einträge zulässt, bleiben vorhandene lesbar; gibt es keine, verschwindet der Baustein statt leer dazustehen.
 */
export function PluginTable({ plugin, block, collection, blocks, owner, groupIds }: Omit<PluginBlockProps, 'owner'> & { block: PluginTableBlock; blocks: PluginBlock[]; owner?: PluginOwner }) {
  const rights = useOwnerRights(collection, owner ?? { type: 'club', id: null }, groupIds);
  if (owner && !rights) return null;
  const hideEmpty = !!rights && !rights.approved;
  const Table = collection.sync ? SyncedTable : OnlineTable;
  return <Table plugin={plugin} block={block} collection={collection} blocks={blocks} owner={owner} hideEmpty={hideEmpty} />;
}
type TableProps = Omit<Parameters<typeof PluginTable>[0], 'groupIds'> & { hideEmpty: boolean };

function SyncedTable(p: TableProps) {
  const db = usePowerSync() as AbstractPowerSyncDatabase;
  const { data } = useQuery<{ id: string; data: string; mine: number }>(Q_PLUGIN_RECORDS, [p.plugin, p.block.collection, p.owner?.type ?? null, p.owner?.id ?? null]);
  return <Rows {...p} raw={data} onDelete={async (id) => void (await extDelete(db, { plugin: p.plugin, collection: p.block.collection, id }))} />;
}

interface RawRecord {
  id: string;
  data: unknown;
  mine?: unknown;
}

const PAGE_SIZE = 200;
/** Mehr lädt die App nicht am Stück; darüber steht, dass etwas fehlt. */
const MAX_PAGES = 5;

function OnlineTable(p: TableProps) {
  const { auth } = useSession();
  const { t: tr, locale } = useI18n();
  const t = useTheme();
  const errorText = useErrorText();
  const online = useConnected();
  const [state, setState] = useState<{ raw: RawRecord[]; partial: boolean } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const path = pluginRecordsUrl(p.plugin, p.block.collection);
  const ownerType = p.owner?.type;
  const ownerId = p.owner?.id ?? null;

  useEffect(() => {
    const w = (changed: string) => void (changed === path && setRound((r) => r + 1));
    watchers.add(w);
    return () => void watchers.delete(w);
  }, [path]);
  useEffect(() => {
    let stale = false;
    const run = async () => {
      const raw: RawRecord[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < MAX_PAGES && !stale && (i === 0 || cursor); i++) {
        const page: { records: RawRecord[]; next_cursor: string | null } = await auth.apiGet(
          pluginRecordsUrl(p.plugin, p.block.collection, { limit: PAGE_SIZE, owner: ownerType && { type: ownerType, id: ownerId }, cursor }),
        );
        raw.push(...page.records);
        cursor = page.next_cursor;
      }
      if (!stale) (setState({ raw, partial: !!cursor }), setFailed(null));
    };
    if (online) run().catch((e: unknown) => !stale && setFailed(errorText(e)));
    return () => {
      stale = true;
    };
  }, [auth, p.plugin, p.block.collection, ownerType, ownerId, online, round, errorText]);

  const remove = async (id: string) => {
    try {
      await auth.apiSend('DELETE', pluginRecordUrl(p.plugin, p.block.collection, id));
    } catch (e) {
      // Schon weg, etwa nach einer verlorenen Antwort oder von einem anderen Gerät
      if (!(e instanceof ApiError && e.status === 404 && e.code === 'not_found')) throw e;
    }
    setState((s) => s && { ...s, raw: s.raw.filter((r) => r.id !== id) });
    for (const w of watchers) w(path);
  };

  if (state) return <Rows {...p} raw={state.raw} partial={state.partial} onDelete={online ? remove : null} />;
  if (p.hideEmpty) return null;
  const message = !online ? tr('pluginBlocks.table.offline') : failed ? tr('pluginBlocks.loadFailed', { reason: failed }) : tr('common.loading');
  return (
    <PluginFrame testID={`plugin-table-${p.block.id}`} title={pluginText(p.block.title, locale)}>
      <Text accessibilityLiveRegion="polite" style={{ fontSize: FS.md, color: t.muted }}>{message}</Text>
      {online && failed ? <Button kind="secondary" label={tr('pluginBlocks.table.retry')} onPress={() => (setFailed(null), setRound((r) => r + 1))} style={{ alignSelf: 'flex-start' }} /> : null}
    </PluginFrame>
  );
}

function Rows({ block, collection, blocks, raw, partial, hideEmpty, onDelete }: TableProps & { raw: RawRecord[]; partial?: boolean; onDelete: ((id: string) => Promise<void>) | null }) {
  const lookup = useMemberLookup();
  const errorText = useErrorText();
  const rows = useMemo(() => pluginRows(raw), [raw]);
  const columns = useMemo(() => pluginColumns(block, collection, blocks), [block, collection, blocks]);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    const ids = columns.filter((c) => c.member).flatMap((c) => rows.map((r) => r.data[c.field]).filter((v): v is string => typeof v === 'string'));
    if (!ids.length) return;
    let stale = false;
    void lookup.names([...new Set(ids)]).then((m) => !stale && setNames(m));
    return () => {
      stale = true;
    };
  }, [columns, rows, lookup]);
  if (hideEmpty && !rows.length) return null;
  return <PluginTableView block={block} columns={columns} rows={rows} names={names} partial={partial} onDelete={onDelete} errorText={errorText} />;
}
