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
import { type Access, FolderSheet, type Target, useAccessText } from '../../src/ui/drive-folder';
import { GoogleAccountResult, GoogleAccountSection, type GoogleAccountStatus } from '../../src/ui/google-account';
import { ExternalLink } from '../../src/ui/icons';
import { Button, Card, ConfirmButton, Group, ListRow, Section, Skeleton, Text } from '../../src/ui/kit';
import { linkProps } from '../../src/ui/link-card';
import { Sheet } from '../../src/ui/sheet';
import { focusRing, useTheme } from '../../src/ui/theme';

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
interface DriveStatus extends GoogleAccountStatus {
  kinds: Kind[];
}
const BASE = '/api/v1/admin/drive';
const ERRORS = ['invalid_state', 'drive_denied', 'drive_scope_missing', 'drive_refused', 'forbidden', 'drive_unreachable'];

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
  const [picking, setPicking] = useState<(Target & { path: string }) | null>(null);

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
          onTake={async (folder, subfolder) => {
            const { path } = picking;
            const body = { folder_id: folder.id, ...(subfolder === undefined ? {} : { subfolder }) };
            await auth.apiSend('PUT', `${BASE}/${path}`, body);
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
