/**
 * Verwaltung › Google Drive (Server `drive.py`): Konto verbinden und je Art von Dokument den Ordner wählen. Wer eine Datei
 * öffnen kann, bestimmt allein der Ordner; die Seite zeigt es deshalb vor dem Wählen.
 */
import { fmtTerms, type ManifestText, manifestText } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { GoogleAccountResult, GoogleAccountSection, type GoogleAccountStatus } from '../../src/ui/google-account';
import { ExternalLink, Folder } from '../../src/ui/icons';
import { Button, Card, ConfirmButton, Group, ListRow, Section, Skeleton, Text, TextField } from '../../src/ui/kit';
import { linkProps } from '../../src/ui/link-card';
import { Sheet } from '../../src/ui/sheet';
import { focusRing, useTheme } from '../../src/ui/theme';

interface Access {
  anyone: boolean;
  domains: string[];
  groups: string[];
  people: number;
}
interface Kind {
  plugin: string;
  plugin_name: ManifestText;
  kind: string;
  title: ManifestText;
  /** Private Gruppe des Plugins */
  group: string | null;
  folder_id: string | null;
  folder_name: string | null;
  subfolder: string;
  access: Access | null;
  documents: Document[];
}
interface Document {
  title: string;
  changed_at: string;
  stored_at: string | null;
  url: string | null;
  error: string | null;
  waiting: boolean;
}
interface FolderGroup {
  id: string;
  name: string;
  folder_id: string | null;
  folder_name: string | null;
  access: Access | null;
}
/** Wofür ein Ordner gewählt wird */
interface Target {
  title: string;
  path: string;
  /** Unterordner, wenn hier abgelegt wird; ohne ihn liest clubforge nur */
  subfolder?: string;
  hint?: string;
}
interface DriveStatus extends GoogleAccountStatus {
  kinds: Kind[];
}
interface Level {
  id?: string;
  name?: string;
  access?: Access | null;
  writable?: boolean;
  folders: { id: string; name: string | null; drive: boolean }[];
}

const BASE = '/api/v1/admin/drive';
const ERRORS = ['invalid_state', 'drive_denied', 'drive_scope_missing', 'drive_refused', 'forbidden', 'drive_unreachable'];

function useAccessText() {
  const { t: tr } = useI18n();
  return (a: Access | null | undefined) => {
    if (!a) return tr('admin.drive.accessUnknown');
    const who = [
      ...(a.anyone ? [tr('admin.drive.accessAnyone')] : []),
      ...a.domains.map((name) => tr('admin.drive.accessDomain', { name })),
      ...a.groups,
      ...(a.people ? [tr('admin.drive.accessPeople', { count: a.people })] : []),
    ];
    return tr('admin.drive.access', { who: who.join(', ') || tr('admin.drive.accessNobody') });
  };
}

export default function DriveAdmin() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const accessText = useAccessText();
  const a = useAdminAction();
  const { wrap } = a;
  const [s, setS] = useState<DriveStatus | null>(null);
  const g = useTerms();
  const [groups, setGroups] = useState<FolderGroup[]>([]);
  const [adding, setAdding] = useState(false);
  const [picking, setPicking] = useState<Target | null>(null);

  const load = useCallback(async () => {
    const next = await wrap(() => auth.apiGet<DriveStatus>(BASE));
    if (next) setS(next);
    const all = await wrap(() => auth.apiGet<{ groups: FolderGroup[] }>(`${BASE}/groups`));
    if (all) setGroups(all.groups);
  }, [auth, wrap]);
  useEffect(() => {
    void load();
  }, [load]);

  const clear = async (k: Kind) => {
    if (await wrap(async () => (await auth.apiSend('DELETE', `${BASE}/targets/${k.plugin}/${k.kind}`), true), tr('admin.drive.cleared'))) await load();
  };
  const clearGroup = async (x: FolderGroup) => {
    if (await wrap(async () => (await auth.apiSend('DELETE', `${BASE}/groups/${x.id}`), true))) await load();
  };
  const pickGroup = (x: FolderGroup) => {
    setAdding(false);
    setPicking({ title: x.name, path: `groups/${x.id}`, hint: fmtTerms(tr('admin.drive.groupsHelp'), g) });
  };
  const text = { fontSize: FS.md, color: t.text, lineHeight: 22 };

  return (
    <AdminPage testID="admin-drive" title={tr('admin.home.drive')} subtitle={tr('admin.home.driveSub')} action={a}>
      <View style={{ gap: 22, maxWidth: 760 }}>
        <Hint>{tr('admin.drive.intro')}</Hint>
        <GoogleAccountResult name="drive" connected={!!s?.connected} done={tr('admin.drive.done')} errors={Object.fromEntries(ERRORS.map((k) => [k, tr(`admin.drive.error.${k}`)]))} />
        {!s ? (
          a.error ? <Button kind="secondary" label={tr('plugins.page.reload')} onPress={() => void load()} /> : <Skeleton />
        ) : (
          <>
            <GoogleAccountSection name="drive" status={s} action={a} reload={load} disconnectConfirm={tr('admin.drive.disconnectConfirm')} webOnly={tr('admin.drive.webOnly')}>
              <Hint>{tr('admin.drive.scope')}</Hint>
            </GoogleAccountSection>
            <Section title={tr('admin.drive.documents')} testID="drive-kinds">
              {s.kinds.length === 0 ? <Hint testID="drive-none">{tr('admin.drive.none')}</Hint> : null}
              <View style={{ gap: 12 }}>
                {s.kinds.map((k) => {
                  const id = `drive-kind-${k.plugin}-${k.kind}`;
                  return (
                    <Card key={id} testID={id}>
                      <View style={{ gap: 12 }}>
                        <View style={{ gap: 2 }}>
                          <Text style={[text, { fontWeight: '700' }]}>{manifestText(k.title, locale)}</Text>
                          <Hint>{tr('admin.drive.from', { name: manifestText(k.plugin_name, locale) })}</Hint>
                        </View>
                        {k.folder_id ? (
                          <View style={{ gap: 2 }}>
                            <Text testID={`${id}-folder`} style={text}>{[k.folder_name, k.subfolder].filter(Boolean).join(' / ')}</Text>
                            <Hint testID={`${id}-access`}>{accessText(k.access)}</Hint>
                          </View>
                        ) : (
                          <Hint testID={`${id}-off`}>{tr('admin.drive.noFolder')}</Hint>
                        )}
                        {k.documents.length ? (
                          <View>
                            {k.documents.map((d, i) => <DocumentRow key={`${d.title}-${i}`} doc={d} on={!!k.folder_id} />)}
                          </View>
                        ) : null}
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                          <Button testID={`${id}-pick`} kind="secondary" label={tr(k.folder_id ? 'admin.drive.changeFolder' : 'admin.drive.pickFolder')} disabled={!s.connected || a.busy} onPress={() => setPicking({ title: manifestText(k.title, locale), path: `targets/${k.plugin}/${k.kind}`, subfolder: k.subfolder, hint: k.group ? tr('admin.drive.privateGroup', { name: k.group }) : undefined })} />
                          {k.folder_id ? <ConfirmButton testID={`${id}-clear`} label={tr('admin.drive.clear')} confirm={tr('admin.drive.clearConfirm')} disabled={a.busy} onPress={() => void clear(k)} /> : null}
                        </View>
                      </View>
                    </Card>
                  );
                })}
              </View>
            </Section>
            <Section title={fmtTerms(tr('admin.drive.groups'), g)} testID="drive-groups">
              <View style={{ gap: 12 }}>
                <Hint>{fmtTerms(tr('admin.drive.groupsHelp'), g)}</Hint>
                {groups.some((x) => x.folder_id) ? null : <Hint testID="drive-groups-none">{tr('admin.drive.groupNone')}</Hint>}
                {groups.filter((x) => x.folder_id).map((x) => (
                  <Card key={x.id} testID={`drive-group-${x.id}`}>
                    <View style={{ gap: 12 }}>
                      <View style={{ gap: 2 }}>
                        <Text style={[text, { fontWeight: '700' }]}>{x.name}</Text>
                        <Text style={text}>{x.folder_name}</Text>
                        <Hint>{accessText(x.access)}</Hint>
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <Button testID={`drive-group-${x.id}-pick`} kind="secondary" label={tr('admin.drive.changeFolder')} disabled={!s.connected || a.busy} onPress={() => pickGroup(x)} />
                        <ConfirmButton testID={`drive-group-${x.id}-clear`} label={tr('admin.drive.groupClear')} confirm={tr('admin.drive.groupClearConfirm')} disabled={a.busy} onPress={() => void clearGroup(x)} />
                      </View>
                    </View>
                  </Card>
                ))}
                <View style={{ alignSelf: 'flex-start' }}>
                  <Button testID="drive-group-add" kind="secondary" label={tr('admin.drive.groupAdd')} disabled={!s.connected || a.busy} onPress={() => setAdding(true)} />
                </View>
              </View>
            </Section>
          </>
        )}
      </View>
      {adding ? (
        <Sheet testID="drive-group-sheet" title={fmtTerms(tr('admin.drive.groupPick'), g)} onClose={() => setAdding(false)}>
          <Group>
            {groups.filter((x) => !x.folder_id).map((x) => (
              <ListRow key={x.id} testID={`drive-group-choose-${x.id}`} title={x.name} onPress={() => pickGroup(x)} />
            ))}
          </Group>
        </Sheet>
      ) : null}
      {picking ? (
        <FolderSheet
          target={picking}
          onClose={() => setPicking(null)}
          onSaved={() => {
            setPicking(null);
            void load();
          }}
        />
      ) : null}
    </AdminPage>
  );
}

function DocumentRow({ doc: d, on }: { doc: Document; on: boolean }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const state = d.error
    ? tr('admin.drive.docFailed', { error: d.error })
    : d.waiting || !d.stored_at
      ? tr('admin.drive.docWaiting')
      : tr('admin.drive.docStored', { when: new Date(d.stored_at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) });
  const body = (
    <>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{d.title}</Text>
        {on ? <Text style={{ fontSize: FS.sm, color: d.error ? t.danger : t.muted, lineHeight: 20 }}>{state}</Text> : null}
      </View>
      {d.url ? <ExternalLink size={17} color={t.muted} strokeWidth={2} /> : null}
    </>
  );
  const row = { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingVertical: 6, borderTopWidth: 1, borderTopColor: t.divider } as const;
  if (!d.url) return <View style={row}>{body}</View>;
  return (
    <Pressable accessibilityRole="link" accessibilityLabel={d.title} {...linkProps(d.url)} style={({ pressed, ...st }) => [row, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.7 }]}>
      {body}
    </Pressable>
  );
}

/** Ordner für Ordner nach unten; genommen wird der offene Ordner */
function FolderSheet({ target, onClose, onSaved }: { target: Target; onClose: () => void; onSaved: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const accessText = useAccessText();
  const a = useAdminAction();
  const { wrap } = a;
  const files = target.subfolder !== undefined;
  const [path, setPath] = useState<{ id: string; name: string }[]>([]);
  const [level, setLevel] = useState<Level | null>(null);
  const [sub, setSub] = useState(target.subfolder ?? '');
  const here = path.at(-1);

  useEffect(() => {
    let gone = false;
    setLevel(null);
    void wrap(() => auth.apiGet<Level>(`${BASE}/folders${here ? `?parent=${encodeURIComponent(here.id)}` : ''}`)).then((l) => {
      if (!gone && l) setLevel(l);
    });
    return () => {
      gone = true;
    };
  }, [auth, wrap, here]);

  const save = async () => {
    if (!level?.id) return;
    const body = { folder_id: level.id, ...(files ? { subfolder: sub.trim() } : {}) };
    if (await wrap(async () => (await auth.apiSend('PUT', `${BASE}/${target.path}`, body), true))) onSaved();
  };

  return (
    <Sheet
      testID="drive-sheet"
      title={target.title}
      onClose={onClose}
      dirty={files && sub !== target.subfolder}
      footer={here ? <Button testID="drive-take" label={tr('admin.drive.take', { name: here.name })} disabled={a.busy || !level?.id || (files && !level.writable)} onPress={() => void save()} /> : null}
    >
      <View style={{ gap: 14 }}>
        {here ? (
          <View style={{ gap: 6 }}>
            <Button testID="drive-up" kind="ghost" label={tr('admin.drive.up', { name: path.at(-2)?.name ?? tr('admin.drive.allDrives') })} onPress={() => setPath(path.slice(0, -1))} />
            <Text testID="drive-here" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{path.map((p) => p.name).join(' / ')}</Text>
            {level?.id ? <Hint testID="drive-here-access">{accessText(level.access)}</Hint> : null}
            {target.hint ? <Hint testID="drive-private">{target.hint}</Hint> : null}
            {files && level?.id && !level.writable ? <Text accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>{tr('admin.drive.readOnly')}</Text> : null}
          </View>
        ) : (
          <Hint>{files ? tr('admin.drive.pickHelp') : target.hint}</Hint>
        )}
        {a.error ? <Text testID="drive-sheet-error" accessibilityRole="alert" style={{ fontSize: FS.md, color: t.danger }}>{a.error}</Text> : null}
        {!level ? (
          a.error ? null : <Skeleton rows={3} />
        ) : level.folders.length ? (
          <Group>
            {level.folders.map((f) => {
              const name = f.name ?? tr('admin.drive.myDrive');
              return <ListRow key={f.id} testID={`drive-folder-${f.id}`} icon={Folder} title={name} onPress={() => setPath([...path, { id: f.id, name }])} />;
            })}
          </Group>
        ) : (
          <Hint>{tr('admin.drive.noFolders')}</Hint>
        )}
        {here && files ? <TextField testID="drive-subfolder" label={tr('admin.drive.subfolder')} help={tr('admin.drive.subfolderHelp', { year: `{${tr('admin.drive.subfolderYear')}}`, group: `{${tr('admin.drive.subfolderGroup')}}` })} value={sub} onChangeText={setSub} autoCorrect={false} maxLength={200} /> : null}
      </View>
    </Sheet>
  );
}
