/**
 * Neue Version: Karte am Handy, Kasten in der Seitenleiste, „Was ist neu“ und die kurze Meldung danach. Im Web liegt die
 * neue Fassung schon im Service Worker (pwa.web.ts), installierte Apps kennen sie aus der Vereinskonfiguration
 * (`app_releases`). Regeln: core `app-update.ts`.
 */
import { localDay, newerRelease, parseReleaseNotes, type ReleaseNote } from '@clubforge/core';
import { router } from 'expo-router';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Linking, type LayoutChangeEvent, Pressable, StyleSheet, View } from 'react-native';

import { useClubConfig } from '../club-config';
import { useClubs } from '../clubs/context';
import { APP_BUILD, APP_VERSION, SAME_ORIGIN } from '../config';
import { platformName } from '../diagnostics';
import { useI18n } from '../i18n';
import { useShellUpdate } from '../pwa';
import { useSession } from '../session';
import { loadNote, saveNote } from '../update-store';
import { leave } from './back';
import { FAMILY, FS } from './fonts';
import { Info, X } from './icons';
import { Button, Skeleton, Text } from './kit';
import { Sheet } from './sheet';
import { CARD_RADIUS, focusRing, INPUT_RADIUS, useTheme } from './theme';
import { holdToastSpace, useToastSpace } from './toast-space';

export interface AppUpdate {
  /** `null`, wenn die neue Fassung dieselbe Nummer trägt */
  version: string | null;
  store: boolean;
  busy: boolean;
  /** „Später“ gilt noch: nur der Punkt an „Ich“ und „Über die App“ sagen es */
  later: boolean;
  run: () => void;
  postpone: () => void;
}

interface Value {
  update: AppUpdate | null;
  /** Nach einem Wechsel, bis die Meldung verschwindet; Text der Version, leer bei gleicher Nummer */
  done: string | null;
  closeDone: () => void;
  openNews: () => void;
}

const Ctx = createContext<Value>({ update: null, done: null, closeDone: () => {}, openNews: () => {} });
export const useAppUpdate = () => useContext(Ctx);

const RUNNING = `${APP_VERSION}|${APP_BUILD}`;
const DONE_MS = 8000;

export function AppUpdateProvider({ children }: { children: ReactNode }) {
  const { ready, reload } = useShellUpdate();
  const cfg = useClubConfig();
  const { auth } = useSession();
  const release = SAME_ORIGIN ? null : newerRelease(cfg, platformName(), APP_VERSION);
  const [served, setServed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [until, setUntil] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [news, setNews] = useState(false);
  const [today, setToday] = useState(() => localDay(new Date()));

  useEffect(() => {
    void loadNote('later').then(setUntil);
    void loadNote('seen').then((was) => {
      if (was !== RUNNING) void saveNote('seen', RUNNING);
      if (was && was !== RUNNING) setDone(was.split('|')[0] === APP_VERSION ? '' : APP_VERSION);
    });
    const timer = setInterval(() => setToday(localDay(new Date())), 60_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (done === null) return;
    const timer = setTimeout(() => setDone(null), DONE_MS);
    return () => clearTimeout(timer);
  }, [done]);
  // Server und Web-App kommen aus demselben Image: seine Version ist die der wartenden Fassung
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void auth.apiGet<{ version: string }>('/api/v1/version').then((v) => !cancelled && setServed(v.version), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [ready, auth]);

  const url = release?.url;
  const run = useCallback(() => {
    if (url) return void Linking.openURL(url);
    leave(() => {
      setBusy(true);
      reload();
    });
  }, [url, reload]);
  const postpone = useCallback(() => {
    const day = localDay(new Date());
    setUntil(day);
    void saveNote('later', day);
  }, []);
  const version = release ? release.version : served !== null && served !== APP_VERSION ? served : null;
  const on = ready || !!release;
  const value = useMemo<Value>(
    () => ({
      update: on ? { version, store: !!release, busy, later: until === today, run, postpone } : null,
      done,
      closeDone: () => setDone(null),
      openNews: () => setNews(true),
    }),
    [on, version, release, busy, until, today, run, postpone, done],
  );
  return (
    <Ctx.Provider value={value}>
      {children}
      {news ? <WhatsNew onClose={() => setNews(false)} /> : null}
    </Ctx.Provider>
  );
}

function useTitle(u: AppUpdate): string {
  const { t: tr } = useI18n();
  if (!u.version) return tr('nav.update.ready');
  return tr(u.store ? 'nav.update.store' : 'nav.update.readyVersion', { version: u.version });
}

/** Handy: Karte über der unteren Leiste, nur auf den Hauptseiten. Danach kurz „Aktualisiert“. */
export function UpdateCard({ show }: { show: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { update, done, closeDone, openNews } = useAppUpdate();
  const card = show && !!update && !update.later;
  const visible = card || done !== null;
  const [height, setHeight] = useState(0);
  const space = useToastSpace('app-update');
  useEffect(() => (visible && height ? holdToastSpace('app-update', space + height + 8) : undefined), [visible, height, space]);
  if (!visible) return null;
  const onLayout = (e: LayoutChangeEvent) => setHeight(Math.round(e.nativeEvent.layout.height));
  const box = { backgroundColor: t.surface, borderColor: t.border };
  return (
    <View style={[styles.float, { bottom: 12 + space }]} pointerEvents="box-none">
      {card ? (
        <View testID="update-card" accessibilityLiveRegion="polite" onLayout={onLayout} style={[styles.card, box]}>
          <CardText u={update} />
          <View style={styles.buttons}>
            <Button testID="update-now" label={tr(update.busy ? 'nav.update.busy' : update.store ? 'nav.update.get' : 'nav.update.now')} disabled={update.busy} onPress={update.run} />
            <Button testID="update-later" kind="secondary" label={tr('nav.update.later')} disabled={update.busy} onPress={update.postpone} />
            <Button testID="update-news" kind="ghost" label={tr('nav.update.news')} disabled={update.busy} onPress={openNews} />
          </View>
        </View>
      ) : (
        <View testID="update-done" accessibilityLiveRegion="polite" onLayout={onLayout} style={[styles.card, styles.done, box]}>
          <Text style={{ flex: 1, minWidth: 140, fontSize: FS.md, fontWeight: '700', color: t.text }}>{done ? tr('nav.update.doneVersion', { version: done }) : tr('nav.update.done')}</Text>
          {done ? <Button testID="update-done-news" kind="ghost" label={tr('nav.update.news')} onPress={openNews} /> : null}
          <Pressable testID="update-done-close" accessibilityRole="button" accessibilityLabel={tr('common.close')} onPress={closeDone} style={(s) => [styles.close, (s as { focused?: boolean }).focused && focusRing(t)]}>
            <X size={20} color={t.muted} strokeWidth={2} />
          </Pressable>
        </View>
      )}
    </View>
  );
}

function CardText({ u }: { u: AppUpdate }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View style={{ gap: 2 }}>
      <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{useTitle(u)}</Text>
      <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{u.store ? tr('nav.update.have', { version: APP_VERSION }) : tr('nav.update.moment')}</Text>
    </View>
  );
}

/** Seitenleiste: ohne Neues die Version als Weg zu „Über die App“, sonst der Hinweis; er verdeckt nichts und bleibt stehen. */
export function SidebarVersion() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { update } = useAppUpdate();
  if (!update)
    return (
      <Pressable testID="nav-version" accessibilityRole="link" onPress={() => leave(() => router.push('/profile/about'))} style={({ pressed, ...s }) => [styles.version, (s as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}>
        <Text style={{ color: t.mutedOnNavy, fontSize: FS.xs }}>{tr('nav.update.version', { version: APP_VERSION })}</Text>
      </Pressable>
    );
  return <SidebarUpdate u={update} />;
}

function SidebarUpdate({ u }: { u: AppUpdate }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { openNews } = useAppUpdate();
  return (
    <View testID="update-card" accessibilityLiveRegion="polite" style={styles.side}>
      <Text style={{ color: t.onNavy, fontSize: FS.md, fontWeight: '700' }}>{useTitle(u)}</Text>
      {u.version ? <Text style={{ color: t.mutedOnNavy, fontSize: FS.sm }}>{tr('nav.update.have', { version: APP_VERSION })}</Text> : null}
      <Button testID="update-now" label={tr(u.busy ? 'nav.update.busy' : u.store ? 'nav.update.get' : 'nav.update.now')} disabled={u.busy} onPress={u.run} />
      <Pressable testID="update-news" accessibilityRole="button" onPress={openNews} style={({ pressed, ...s }) => [styles.link, (s as { focused?: boolean }).focused && focusRing(t, true), pressed && { opacity: 0.7 }]}>
        <Text style={{ color: t.onNavy, fontSize: FS.sm, fontWeight: '700', textDecorationLine: 'underline' }}>{tr('nav.update.news')}</Text>
      </Pressable>
    </View>
  );
}

/** Der Server des aktiven Vereins verlangt eine neuere App (`min_app_version`): bleibt stehen, bis aktualisiert ist. */
export function RequiredUpdate() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { active, requiredApp } = useClubs();
  const { reload } = useShellUpdate();
  const { update } = useAppUpdate();
  const min = active ? requiredApp(active.host) : null;
  if (!min) return null;
  const go = update?.run ?? (SAME_ORIGIN ? () => leave(reload) : null);
  return (
    <View testID="update-banner" accessibilityRole="alert" style={[styles.banner, { backgroundColor: t.surface2 }]}>
      <Info size={16} color={t.danger} strokeWidth={1.8} />
      <Text style={{ color: t.text, fontSize: FS.sm, flex: 1, minWidth: 180 }}>{tr('nav.updateBanner', { min })}</Text>
      {go ? <Button testID="update-banner-button" label={tr(update?.store ? 'nav.update.get' : 'nav.update.now')} disabled={update?.busy} onPress={go} /> : null}
    </View>
  );
}

function WhatsNew({ onClose }: { onClose: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const [notes, setNotes] = useState<ReleaseNote[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    auth.apiGet<unknown>('/api/v1/version/notes').then((r) => !cancelled && setNotes(parseReleaseNotes(r)), () => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [auth]);
  const text = { fontSize: FS.md, lineHeight: 22, color: t.text };
  return (
    <Sheet visible testID="whats-new" title={tr('nav.update.news')} onClose={onClose}>
      <View style={{ gap: 20, paddingBottom: 12 }}>
        {failed ? <Text style={text}>{tr('profile.about.newsOffline')}</Text> : !notes ? <Skeleton /> : null}
        {notes && !notes.length ? <Text style={text}>{tr('profile.about.newsNone')}</Text> : null}
        {notes?.map((n) => (
          <View key={n.version} style={{ gap: 8 }}>
            <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}>{n.version}</Text>
            {(locale === 'en' ? n.en : n.de).map((x) => (
              <View key={x} style={{ flexDirection: 'row', gap: 8 }}>
                <Text style={text}>•</Text>
                <Text style={[text, { flex: 1 }]}>{x}</Text>
              </View>
            ))}
          </View>
        ))}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  float: { position: 'absolute', left: 12, right: 12, alignItems: 'center' },
  card: { width: '100%', maxWidth: 520, borderRadius: CARD_RADIUS, borderWidth: 1, padding: 16, gap: 12, boxShadow: '0 6px 24px rgba(0,0,0,0.18)' },
  done: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', paddingVertical: 6, paddingRight: 6 },
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  close: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: INPUT_RADIUS },
  version: { minHeight: 44, marginHorizontal: 12, paddingHorizontal: 12, justifyContent: 'center', borderRadius: INPUT_RADIUS },
  side: { marginHorizontal: 12, padding: 12, gap: 8, borderRadius: CARD_RADIUS, backgroundColor: 'rgba(255,255,255,0.08)' },
  link: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: INPUT_RADIUS },
  banner: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingVertical: 8, paddingHorizontal: 16 },
});
