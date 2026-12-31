/** Ordner im verbundenen Google Drive wählen (Server `drive.py`) und zeigen, wer ihn öffnen kann */
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useI18n } from '../i18n';
import { useSession } from '../session';
import { Hint, useAdminAction } from './admin';
import { FS } from './fonts';
import { Folder } from './icons';
import { Button, Group, ListRow, Skeleton, Text, TextField } from './kit';
import { Sheet } from './sheet';
import { useTheme } from './theme';

const BASE = '/api/v1/admin/drive';

export interface Access {
  anyone: boolean;
  domains: string[];
  groups: string[];
  people: number;
}
/** Wofür ein Ordner gewählt wird */
export interface Target {
  title: string;
  /** Hier wird abgelegt: Das Konto braucht Schreibrecht. Sonst liest clubforge nur. */
  writes?: boolean;
  /** Fehlt ohne Unterordner */
  subfolder?: string;
  hint?: string;
}
interface Level {
  id?: string;
  name?: string;
  access?: Access | null;
  writable?: boolean;
  folders: { id: string; name: string | null; drive: boolean }[];
}

export function useAccessText() {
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

/** Ordner für Ordner nach unten; genommen wird der offene Ordner */
export function FolderSheet({ target, onClose, onTake }: { target: Target; onClose: () => void; onTake: (folder: { id: string; name: string; access: Access | null }, subfolder?: string) => Promise<void> | void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const accessText = useAccessText();
  const a = useAdminAction();
  const { wrap } = a;
  const named = target.subfolder !== undefined;
  const files = target.writes || named;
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
    if (!level?.id || !here) return;
    const folder = { id: level.id, name: level.name ?? here.name, access: level.access ?? null };
    await wrap(async () => (await onTake(folder, named ? sub.trim() : undefined), true));
  };

  return (
    <Sheet
      testID="drive-sheet"
      title={target.title}
      onClose={onClose}
      dirty={named && sub !== target.subfolder}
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
          <Hint>{named ? tr('admin.drive.pickHelp') : target.hint}</Hint>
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
        {here && named ? <TextField testID="drive-subfolder" label={tr('admin.drive.subfolder')} help={tr('admin.drive.subfolderHelp', { year: `{${tr('admin.drive.subfolderYear')}}`, group: `{${tr('admin.drive.subfolderGroup')}}` })} value={sub} onChangeText={setSub} autoCorrect={false} maxLength={200} /> : null}
      </View>
    </Sheet>
  );
}
