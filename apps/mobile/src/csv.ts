/** CSV und andere Textdateien vom Server speichern: im Browser als Download, am Handy über das Teilen-Blatt. */
import { Platform, Share } from 'react-native';

import { type AuthClient, failure } from './auth/types';
import { activeLocale } from './locale-active';
import { shareText } from './share-file';

/** `text()` entfernt das BOM, an dem Excel und Numbers UTF-8 erkennen. */
const csvText = (s: string) => `\uFEFF${s.replace(/^\uFEFF/, '')}`;

export const saveCsv = (auth: AuthClient, path: string, fallback: string): Promise<void> => saveText(auth, path, fallback, csvText);

export async function saveText(auth: AuthClient, path: string, fallback: string, prepare = (s: string) => s): Promise<void> {
  const res = await fetch(auth.apiBase + path, { credentials: 'same-origin', headers: { ...(await auth.headers()), 'Accept-Language': activeLocale() } });
  if (!res.ok) throw await failure(res);
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallback;
  if (Platform.OS === 'web') download(name, await res.blob());
  else if (Platform.OS === 'ios') await shareText(prepare(await res.text()), name);
  else await Share.share({ title: name, message: (await res.text()).replace(/^\uFEFF/, '') });
}

export function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
