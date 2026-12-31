// Muss vor allem anderen stehen: ergänzt auf Geräten crypto.getRandomValues (UUIDv7 für Commands)
import '../src/polyfills';
import { diag, normalizeHost, routeTemplate, SHARE_PATH } from '@clubforge/core';
import { router, Slot, usePathname, useGlobalSearchParams, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef, useState } from 'react';
import { useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { serverNext } from '../src/auth/server-next';
import { ClubConfigProvider } from '../src/club-config';
import { ClubforgeScope } from '../src/clubs/branding';
import { ClubProvider, launchBackground, useClubs } from '../src/clubs/context';
import { DesktopLinks, DesktopSession } from '../src/desktop-shell';
import { startDiagnostics } from '../src/diagnostics';
import { DisplayProvider } from '../src/display';
import { GroupTonesProvider } from '../src/group-tones';
import { I18nProvider, useI18n } from '../src/i18n';
import { LocaleFromAccount } from '../src/locale-sync';
import { AttachmentsProvider } from '../src/attachments-provider';
import { listenForOpen } from '../src/push';
import { startShell } from '../src/pwa';
import { LiveLocationProvider } from '../src/live-location';
import { postponeSecondStep, secondStepPostponed } from '../src/second-step-later';
import { SessionProvider, useSession } from '../src/session';
import { leftSharePage } from '../src/share';
import { listenForShare } from '../src/share-inbox';
import { leave, useBackKey } from '../src/ui/back';
import { EdgeBack } from '../src/ui/edge-back';
import { ConnectClubScreen } from '../src/ui/connect-club';
import { CrashBoundary } from '../src/ui/crash';
import { DisplayChoiceGate } from '../src/ui/display-choice';
import { useAppFonts } from '../src/ui/fonts';
import { SecondStepScreen } from '../src/ui/second-step';
import { ServerPage } from '../src/ui/server-page';
import { LoginScreen } from '../src/ui/login';
import { FontScaleProvider, KeyboardRoom, Loading } from '../src/ui/kit';
import { BlockedScreen, RestoreAccountScreen } from '../src/ui/restore-account';
import { CalendarScreen } from '../src/ui/calendar/screen';
import { ImageViewerHost } from '../src/ui/image-viewer';
import { QuickSearchProvider } from '../src/ui/quick-search';
import { Shell } from '../src/ui/shell';
import { SplitFrame } from '../src/ui/split';
import { ChatsList } from './chats/index';
import { RudelList } from './groups/index';
import { Directory } from './members/index';

// Vor dem ersten Rendern, damit auch ein Fehler beim Start im Protokoll steht
startDiagnostics();

const SPLIT_LISTS = { '/chats': <ChatsList />, '/groups': <RudelList />, '/members': <Directory />, '/calendar': <CalendarScreen /> } as const;

/** Tippen auf eine Push-Benachrichtigung bei geöffneter App: zur Ziel-Seite wechseln (Service Worker, public/sw.js). */
function PushNavigation() {
  useEffect(() => listenForOpen((url) => leave(() => router.push(url as never))), []);
  return null;
}

/** Aus einer anderen App geteilt (F-CHAT-12): zur Auswahl wechseln, sobald jemand angemeldet ist, und beim Verlassen aufräumen. */
function ShareListener() {
  const path = usePathname();
  useEffect(() => listenForShare((id) => leave(() => router.navigate(`${SHARE_PATH}?id=${id}` as never))), []);
  useEffect(() => leftSharePage(path), [path]);
  return null;
}

const hasHistory = () => router.canGoBack();

function BackKey() {
  useBackKey(hasHistory);
  return null;
}

/** Geöffnete Ansicht für das ausführliche Protokoll, nur als Vorlage (`/events/[id]`). */
function LogRoute() {
  const route = routeTemplate(useSegments());
  useEffect(() => diag.log('nav.open', { route }), [route]);
  return null;
}

/** Außerhalb der Komponenten: Ohne offene Datenbank baut `SessionProvider` alles unter sich neu auf. */
const place: { path: string | null; me: string | null; held: boolean } = { path: null, me: null, held: false };

/**
 * Der zweite Schritt nimmt die App vom Bildschirm, und mit ihr geht die Adresse verloren: danach zurück an dieselbe Stelle.
 * Steht neben dem `Slot`, weil es ohne ihn noch keine Navigation gibt.
 */
function KeepPlace({ me }: { me: string }) {
  const path = usePathname();
  useEffect(() => {
    const { path: back, held } = place;
    const same = place.me === me; // nie auf die Seite einer anderen Person
    place.held = false;
    place.me = me;
    if (!held || !same || !back || back === path) {
      place.path = path;
      return;
    }
    const later = setTimeout(() => router.replace(back as never), 0);
    return () => clearTimeout(later);
  }, [path, me]);
  return null;
}

function Gate() {
  const { state, secondStepDue } = useSession();
  const { t: tr } = useI18n();
  const [, setLater] = useState(0);
  const asks = state.status === 'ready' && !!secondStepDue && !secondStepPostponed(state.me);
  const held = state.status === 'second' || asks;
  useEffect(() => {
    if (held) place.held = true;
    else if (state.status === 'anonymous') place.path = null;
  }, [held, state.status]);
  if (state.status === 'loading') return <Loading spinner label={tr('common.starting')} />;
  if (state.status === 'anonymous') {
    return (
      <KeyboardRoom>
        <LoginScreen reason={state.reason} lost={state.lost} />
      </KeyboardRoom>
    );
  }
  if (state.status === 'blocked') return <BlockedScreen lost={state.lost} />;
  if (state.status === 'second') return <SecondStepScreen step={state.step} />;
  if (state.status === 'deleting') return <RestoreAccountScreen deleteAt={state.deleteAt} lost={state.lost} />;
  // Vor der Wahl der Darstellung: Wer nur zustimmen will, kommt erst danach in die App
  const next = serverNext();
  if (next) return <ServerPage url={next} />;
  // Vor der Einführung und allem anderen; „Später“ gilt bis morgen
  if (asks) {
    const postpone = () => {
      postponeSecondStep(state.me);
      setLater((n) => n + 1);
    };
    return <SecondStepScreen step="setup" due={secondStepDue!} onLater={postpone} />;
  }
  return (
    <ClubConfigProvider>
    <LocaleFromAccount />
    {/* Einmal je Gerät vor der App: Darstellung wählen (F-DAR-04) */}
    <DisplayChoiceGate>
    <GroupTonesProvider>
    <AttachmentsProvider>
    <LiveLocationProvider>
      <ImageViewerHost>
        <QuickSearchProvider>
        <Shell>
          <DesktopSession />
          <PushNavigation />
          <ShareListener />
          <BackKey />
          <SplitFrame lists={SPLIT_LISTS}>
            <EdgeBack>
              <Slot />
              <KeepPlace me={state.me} />
            </EdgeBack>
          </SplitFrame>
        </Shell>
        </QuickSearchProvider>
      </ImageViewerHost>
    </LiveLocationProvider>
    </AttachmentsProvider>
    </GroupTonesProvider>
    </DisplayChoiceGate>
    </ClubConfigProvider>
  );
}

/**
 * Deep Link `org.clubforge.app://join?host=<host>` (Route /join): ein verbundener Verein wird nur aktiviert, sonst
 * öffnet „Verein verbinden“ mit vorausgefüllter Adresse. Die Route selbst (app/join.tsx) leitet danach zum Start.
 */
function useJoinLink() {
  const { list, switchTo, startAdd, multi } = useClubs();
  const path = usePathname();
  const { host } = useGlobalSearchParams<{ host?: string }>();
  const handled = useRef<string | null>(null);
  useEffect(() => {
    if (path !== '/join') {
      handled.current = null;
      return;
    }
    const wanted = typeof host === 'string' ? host : '';
    if (!multi || !wanted || handled.current === wanted) return;
    handled.current = wanted;
    diag.log('club.join_link');
    let normalized: string | null = null;
    try {
      normalized = normalizeHost(wanted);
    } catch {
      /* ungültige Adresse: Eingabemaske mit dem Rohwert, die Prüfung meldet den Fehler */
    }
    if (normalized && list.clubs.some((c) => c.host === normalized)) switchTo(normalized);
    else startAdd(wanted);
  }, [path, host, multi, list.clubs, switchTo, startAdd]);
}

function ClubGate() {
  const { active, adding, multi } = useClubs();
  useJoinLink();
  const dark = useColorScheme() === 'dark';
  if (adding || !active) {
    const connect = (
      <KeyboardRoom>
        <ConnectClubScreen key={adding?.host ?? ''} initialHost={adding?.host} />
      </KeyboardRoom>
    );
    // Mehrvereins-App: das Gerüst trägt das clubforge-Design, die Statusleiste folgt dem hellen/dunklen Papier
    if (!multi) return connect;
    return (
      <ClubforgeScope>
        <StatusBar style={dark ? 'light' : 'dark'} />
        {connect}
      </ClubforgeScope>
    );
  }
  return (
    <SessionProvider key={active.host} club={active}>
      <StatusBar style="light" />
      <CrashBoundary session>
        <Gate />
      </CrashBoundary>
    </SessionProvider>
  );
}

export default function RootLayout() {
  // Start erst mit den Schriften; nach 3 s oder bei Fehler geht es mit der Systemschrift weiter
  const fontsReady = useAppFonts();
  // Web: App-Hülle für den Offline-Start und Updates (public/sw.js); nativ ohne Wirkung
  useEffect(() => startShell(), []);
  if (!fontsReady) return <View style={{ flex: 1, backgroundColor: launchBackground() }} />;
  return (
    <SafeAreaProvider>
      <I18nProvider>
        {/* Fängt, was außerhalb der Sitzung bricht: dort lässt sich der Bericht nur teilen */}
        <CrashBoundary>
          <DisplayProvider>
            <FontScaleProvider>
              <ClubProvider>
                <LogRoute />
                <DesktopLinks />
                <ClubGate />
              </ClubProvider>
            </FontScaleProvider>
          </DisplayProvider>
        </CrashBoundary>
      </I18nProvider>
    </SafeAreaProvider>
  );
}
