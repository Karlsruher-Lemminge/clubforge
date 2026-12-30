/**
 * Dateien einer Gruppe aus dem Drive des Vereins (Server `group_files.py`), nur online. Dieselbe Liste steht im Reiter
 * „Dateien“ und als Auswahl im Chat und am Termin. Öffnen geht über clubforge, also auch ohne Google-Konto.
 */
import { dateLocale, fmtBytes, serviceLink } from '@clubforge/core';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Platform, View } from 'react-native';

import type { AuthClient } from '../auth/types';
import { useModule } from '../club-config';
import { saveFile } from '../files';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { FS } from './fonts';
import { ChevronLeft, ExternalLink, File, FileText, Folder, type IconType, Presentation, Smartphone, Table } from './icons';
import { Button, EmptyState, Group, IconButton, ListRow, Skeleton, Text, TextField } from './kit';
import { Sheet } from './sheet';
import { useTheme } from './theme';

export interface GroupFile {
  id: string;
  name: string;
  mime: string;
  folder: boolean;
  size: number | null;
  modified_at: string | null;
  url: string | null;
  /** Die App bekommt den Inhalt; sonst öffnet die Datei nur Google */
  openable: boolean;
}
interface Level {
  name: string;
  path: { id: string; name: string }[];
  files: GroupFile[];
  more: boolean;
}

const openLink = (url: string) => void Linking.openURL(url);
const FRESH_MS = 60_000;
const known = new WeakMap<AuthClient, { at: number; ids: string[]; running?: Promise<string[]> }>();

/** Eigene Gruppen mit verbundenem Ordner. Ohne Netz gilt der letzte Stand dieser Sitzung. */
export function useFolderGroups(): string[] {
  const on = useModule('drive');
  const { auth } = useSession();
  const [ids, setIds] = useState<string[]>(() => known.get(auth)?.ids ?? []);
  useEffect(() => {
    if (!on) return;
    let gone = false;
    const hit = known.get(auth);
    if (hit) setIds(hit.ids);
    if (hit && !hit.running && Date.now() - hit.at < FRESH_MS) return;
    const running = hit?.running ?? auth.apiGet<{ groups: string[] }>('/api/v1/drive/groups').then((r) => r.groups);
    known.set(auth, { at: hit?.at ?? 0, ids: hit?.ids ?? [], running });
    running.then(
      (groups) => {
        known.set(auth, { at: Date.now(), ids: groups });
        if (!gone) setIds(groups);
      },
      () => void known.set(auth, { at: 0, ids: hit?.ids ?? [] }),
    );
    return () => {
      gone = true;
    };
  }, [auth, on]);
  return on ? ids : [];
}

const ICONS: [RegExp, IconType][] = [
  [/folder$/, Folder],
  [/spreadsheet|excel|csv/, Table],
  [/presentation|powerpoint/, Presentation],
  [/document|word|pdf|^text\//, FileText],
];
const iconOf = (f: GroupFile): IconType => (f.folder ? Folder : (ICONS.find(([re]) => re.test(f.mime))?.[1] ?? File));

/** `onPick`: Antippen wählt die Datei, statt sie zu öffnen */
export function GroupFiles({ rudelId, onPick }: { rudelId: string; onPick?: (f: GroupFile) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const { auth } = useSession();
  const [folder, setFolder] = useState<string | null>(null);
  const [words, setWords] = useState('');
  const [q, setQ] = useState('');
  const [level, setLevel] = useState<Level | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const turn = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setQ(words.trim()), 400);
    return () => clearTimeout(timer);
  }, [words]);

  const load = useCallback(async () => {
    const mine = ++turn.current;
    setLevel(null);
    setFailed(null);
    setProblem(null);
    const ask = q ? `?q=${encodeURIComponent(q)}` : folder ? `?folder=${encodeURIComponent(folder)}` : '';
    try {
      const next = await auth.apiGet<Level>(`/api/v1/drive/groups/${rudelId}/files${ask}`);
      if (mine === turn.current) setLevel(next);
    } catch (e) {
      if (mine === turn.current) setFailed(e);
    }
  }, [auth, folder, q, rudelId]);
  useEffect(() => {
    void load();
    return () => void turn.current++;
  }, [load]);

  const open = async (f: GroupFile) => {
    setProblem(null);
    if (!f.openable) return f.url ? openLink(f.url) : undefined;
    setOpening(f.id);
    try {
      const r = await auth.apiGet<{ url: string; name: string }>(`/api/v1/drive/groups/${rudelId}/files/${encodeURIComponent(f.id)}/url`);
      await saveFile(r.url, r.name);
    } catch (e) {
      setProblem(e);
    } finally {
      setOpening(null);
    }
  };
  const press = (f: GroupFile) => {
    if (f.folder) {
      setWords('');
      setQ('');
      setFolder(f.id);
    } else if (onPick) onPick(f);
    else void open(f);
  };
  const about = (f: GroupFile) => {
    if (opening === f.id) return tr('rudel.files.opening');
    const day = f.modified_at ? new Date(f.modified_at).toLocaleDateString(dateLocale(locale), { dateStyle: 'medium' }) : null;
    return [day ? tr('rudel.files.changed', { day }) : null, f.size ? fmtBytes(f.size, locale) : null, !f.openable && !onPick ? tr('rudel.files.onlyGoogle') : null].filter(Boolean).join(', ');
  };

  const path = level?.path ?? [];
  const up = path.at(-2);
  return (
    <View testID="group-files" style={{ gap: 14 }}>
      <TextField testID="files-search" label={tr('rudel.files.search')} value={words} onChangeText={setWords} autoCorrect={false} autoCapitalize="none" returnKeyType="search" maxLength={100} />
      {!q && path.length ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <IconButton testID="files-up" icon={ChevronLeft} label={tr('rudel.files.up', { name: up?.name ?? level?.name ?? '' })} onPress={() => setFolder(up?.id ?? null)} />
          <Text testID="files-path" style={{ flex: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>{path.map((p) => p.name).join(' / ')}</Text>
        </View>
      ) : null}
      {problem ? <Text testID="files-problem" accessibilityRole="alert" style={{ fontSize: FS.md, color: t.danger }}>{errorText(problem)}</Text> : null}
      {failed ? (
        <View style={{ gap: 10, alignItems: 'flex-start' }}>
          <Text testID="files-error" accessibilityRole="alert" style={{ fontSize: FS.md, color: t.danger }}>{errorText(failed)}</Text>
          <Button testID="files-retry" kind="secondary" label={tr('plugins.page.reload')} onPress={() => void load()} />
          {folder ? <Button testID="files-top" kind="ghost" label={tr('rudel.files.top')} onPress={() => setFolder(null)} /> : null}
        </View>
      ) : !level ? (
        <Skeleton rows={4} />
      ) : level.files.length ? (
        <Group>
          {level.files.map((f) => (
            <View key={f.id} style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <ListRow testID={`file-${f.id}`} icon={iconOf(f)} title={f.name} subtitle={f.folder ? undefined : about(f)} chevron={f.folder} onPress={() => press(f)} />
              </View>
              {!onPick && f.url && (f.openable || f.folder) ? <IconButton testID={`file-${f.id}-google`} icon={ExternalLink} label={tr('rudel.files.inGoogle', { name: f.name })} onPress={() => openLink(f.url!)} /> : null}
            </View>
          ))}
        </Group>
      ) : (
        <EmptyState testID="files-empty" icon={Folder} title={tr(q ? 'rudel.files.noHits' : 'rudel.files.empty')} />
      )}
      {level?.more ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('rudel.files.more')}</Text> : null}
    </View>
  );
}

/** Nur Links, die die App auch als Datei von Google erkennt, werden übernommen */
export const fileLink = (f: GroupFile): string | null => (f.url && serviceLink(f.url) ? f.url : null);

/**
 * Datei wählen. Mit `device` steht davor die Wahl zwischen Gerät und Google Drive; iOS öffnet seinen Datei-Dialog erst,
 * wenn das Blatt ganz zu ist.
 */
export function FilePickSheet({ groups, device, onPick, onClose }: { groups: { id: string; name: string }[]; device?: () => void; onPick: (f: GroupFile, url: string) => void; onClose: () => void }) {
  const { t: tr } = useI18n();
  const [source, setSource] = useState<string | null>(!device && groups.length === 1 ? groups[0].id : null);
  const [bad, setBad] = useState(false);
  const t = useTheme();
  let body: ReactNode;
  if (source)
    body = (
      <>
        {bad ? <Text accessibilityRole="alert" style={{ fontSize: FS.md, color: t.danger }}>{tr('rudel.files.noLink')}</Text> : null}
        <GroupFiles
          rudelId={source}
          onPick={(f) => {
            const url = fileLink(f);
            if (url) onPick(f, url);
            else setBad(true);
          }}
        />
      </>
    );
  else
    body = (
      <Group>
        {device ? (
          <ListRow
            testID="pick-device"
            icon={Smartphone}
            title={tr('rudel.files.fromDevice')}
            onPress={() => {
              onClose();
              if (Platform.OS === 'web') device();
              else setTimeout(device, 400);
            }}
          />
        ) : null}
        {groups.map((g) => (
          <ListRow key={g.id} testID={`pick-drive-${g.id}`} icon={Folder} title={tr('rudel.files.fromDrive')} subtitle={g.name} onPress={() => setSource(g.id)} />
        ))}
      </Group>
    );
  return (
    <Sheet testID="file-pick" title={tr('rudel.files.pick')} onClose={onClose}>
      <View style={{ gap: 14 }}>{body}</View>
    </Sheet>
  );
}
