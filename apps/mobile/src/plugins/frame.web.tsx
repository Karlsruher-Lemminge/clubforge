/**
 * Plugin-Seite im Web: abgeschotteter Rahmen und Brücke (Entwurf § 7.1, § 7.2). Prüfung der Nachrichten und Handler stehen
 * in packages/plugin-host; hier nur, was die App dazu zeigt.
 */
import { type ConsentAsk, type HostUi, openPlugin, packageUrl, pageContext, pluginHandlers, type PluginHost } from '@clubforge/plugin-host';
import { router } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';

import { useI18n } from '../i18n';
import { useMe, useSession } from '../session';
import { FS } from '../ui/fonts';
import { EmptyState, Text } from '../ui/kit';
import { CARD_RADIUS, useTheme } from '../ui/theme';
import { pluginApi } from './data';
import { ConsentDialog, ExternalDialog } from './dialogs';
import { ShareAppSheet } from './share-sheet';
import type { PluginFrameProps } from './types';

/** `id` je Frage: Ein neuer Dialog wartet wieder, auch wenn er den alten nahtlos ablöst */
type Open = { id: number } & (
  | { kind: 'consent'; ask: ConsentAsk; answer: (extra: string[] | null) => void }
  | { kind: 'external'; url: string; answer: (opened: boolean) => void }
  | { kind: 'share'; text?: string; target?: string; answer: (shared: boolean) => void }
);
type Toast = { text: string; kind: 'info' | 'success' | 'error' };

const TOAST_MS = 6000;
const ENDED = { left: 'plugins.page.left', outdated: 'plugins.page.outdated', gone: 'plugins.page.missing', stolen: 'plugins.page.stolen' } as const;

export function PluginFrame({ plugin, page, name, title, target }: PluginFrameProps) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const me = useMe();
  const box = useRef<View>(null);
  const host = useRef<PluginHost | null>(null);
  const [run, setRun] = useState(0);
  const [ended, setEnded] = useState<keyof typeof ENDED | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);

  const context = useMemo(
    () =>
      pageContext({
        plugin: { slug: plugin.slug, version: plugin.version },
        page: page.id,
        locale,
        dark: t.dark,
        colors: { bg: t.bg, surface: t.surface, text: t.text, muted: t.muted, border: t.border, primary: t.primary, onPrimary: t.onPrimary, danger: t.danger },
        target,
        settings: plugin.settings,
        group: plugin.group,
      }),
    [plugin, page.id, locale, t, target],
  );
  const first = useRef(context);
  first.current = context;

  useEffect(() => {
    let asked = 0;
    const ui: HostUi = {
      person: me,
      page: page.id,
      consent: (ask, signal) =>
        new Promise((resolve) => {
          const answer = (extra: string[] | null) => (setOpen(null), resolve(extra));
          signal.addEventListener('abort', () => answer(null), { once: true });
          setOpen({ id: ++asked, kind: 'consent', ask, answer });
        }),
      openExternal: (url) => new Promise((resolve) => setOpen({ id: ++asked, kind: 'external', url, answer: (ok) => (setOpen(null), resolve(ok)) })),
      share: (text, target) => new Promise((resolve) => setOpen({ id: ++asked, kind: 'share', text, target, answer: (ok) => (setOpen(null), resolve(ok)) })),
      toast: (text, kind) => setToast({ text, kind }),
      resize: () => {}, // die Seite füllt den Platz und scrollt selbst
      navigate: (path) => router.push(path as never),
      ownHosts: [window.location.hostname],
      gone: () => (setEnded('gone'), host.current?.close()),
    };
    const h = openPlugin({
      container: box.current as unknown as HTMLElement,
      src: packageUrl(plugin.slug, plugin.version, page.path),
      title: `${name}: ${title}`,
      plugin: { id: plugin.slug, version: plugin.version, identity: plugin.identity, scopes: plugin.scopes },
      context: first.current,
      handlers: pluginHandlers(plugin.slug, plugin.identity, pluginApi(auth), ui),
      onClose: (reason) => {
        setOpen(null);
        setToast(null);
        if (reason !== 'closed') setEnded(reason === 'second_document' ? 'left' : 'outdated');
      },
      onError: (method, e) => console.error(`Plugin ${plugin.slug}: ${method}`, e),
    });
    Object.assign(h.frame.style, { border: '0', width: '100%', height: '100%', display: 'block' });
    host.current = h;
    return () => {
      host.current = null;
      h.close();
    };
    // Name und Titel sind nur Beschriftung; ein Sprachwechsel soll die Seite nicht neu laden
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth, me, plugin, page, run]);

  // Nach Inhalt, nicht nach Objekt: Sonst bekäme das Plugin bei jedem Zeichnen ein `context.changed`
  const seen = JSON.stringify(context);
  useEffect(() => host.current?.setContext(first.current), [seen]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);

  /** Erst das Nein, dann schließen: Es gilt auch nach „Neu laden“ */
  const stolen = (no: () => void) => () => (no(), setEnded('stolen'), host.current?.close());
  const asking = { name, publisher: plugin.publisher };
  return (
    <View style={{ flex: 1 }}>
      {ended ? (
        <EmptyState testID="plugin-ended" action={{ label: tr('plugins.page.reload'), testID: 'plugin-reload', onPress: () => (setEnded(null), setRun((n) => n + 1)) }}>
          {tr(ENDED[ended])}
        </EmptyState>
      ) : null}
      <View ref={box} testID="plugin-frame" style={{ flex: 1, display: ended ? 'none' : 'flex', backgroundColor: t.bg }} />
      {toast ? (
        <Pressable
          testID="plugin-toast"
          accessibilityRole="alert"
          onPress={() => setToast(null)}
          style={{ position: 'absolute', left: 16, right: 16, bottom: 16, maxWidth: 520, alignSelf: 'center', padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: toast.kind === 'error' ? t.danger : t.border, backgroundColor: t.surface }}
        >
          {/* Der Name steht davor: Der Hinweis kommt vom Plugin, nicht von clubforge */}
          <Text style={{ fontSize: FS.md, color: toast.kind === 'error' ? t.danger : t.text }}>{tr('plugins.page.toast', { name, text: toast.text })}</Text>
        </Pressable>
      ) : null}
      {open?.kind === 'consent' ? <ConsentDialog key={open.id} plugin={asking} ask={open.ask} onAnswer={open.answer} onStolen={stolen(() => open.answer(null))} /> : null}
      {open?.kind === 'external' ? <ExternalDialog key={open.id} plugin={asking} url={open.url} onAnswer={open.answer} onStolen={stolen(() => open.answer(false))} /> : null}
      {open?.kind === 'share' ? <ShareAppSheet key={open.id} app={{ slug: plugin.slug, page: page.id, target: open.target, text: open.text, group: plugin.group }} onClose={open.answer} /> : null}
    </View>
  );
}
