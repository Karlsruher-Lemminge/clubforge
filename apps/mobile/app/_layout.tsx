// Muss vor allem anderen stehen: ergänzt auf Geräten crypto.getRandomValues (UUIDv7 für Commands)
import '../src/polyfills';
import { diag, normalizeHost, routeTemplate } from '@clubforge/core';
import { router, Slot, usePathname, useGlobalSearchParams, useSegments } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef } from 'react';
import { useColorScheme, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { serverNext } from '../src/auth/server-next';
import { ClubConfigProvider } from '../src/club-config';
import { ClubforgeScope } from '../src/clubs/branding';
import { ClubProvider, launchBackground, useClubs } from '../src/clubs/context';
import { DesktopLinks, DesktopSession } from '../src/desktop-shell';
import { startDiagnostics } from '../src/diagnostics';
import { DisplayProvider } from '../src/display';
import { I18nProvider, useI18n } from '../src/i18n';
import { LocaleFromAccount } from '../src/locale-sync';
import { AttachmentsProvider } from '../src/attachments-provider';
import { listenForOpen } from '../src/push';
import { startShell } from '../src/pwa';
import { SessionProvider, useSession } from '../src/session';
import { ConnectClubScreen } from '../src/ui/connect-club';
import { CrashBoundary } from '../src/ui/crash';
import { DisplayChoiceGate } from '../src/ui/display-choice';
import { useAppFonts } from '../src/ui/fonts';
import { LoginScreen } from '../src/ui/login';
import { Loading } from '../src/ui/kit';
import { BlockedScreen, RestoreAccountScreen } from '../src/ui/restore-account';
import { CalendarScreen } from '../src/ui/calendar/screen';
import { ImageViewerHost } from '../src/ui/image-viewer';
import { QuickSearchProvider } from '../src/ui/quick-search';
import { Shell } from '../src/ui/shell';
import { SplitFrame } from '../src/ui/split';
import { ChatsList } from './chats/index';
import { RudelList } from './rudel/index';
import { Directory } from './verzeichnis/index';

// Vor dem ersten Rendern, damit auch ein Fehler beim Start im Protokoll steht
startDiagnostics();

const SPLIT_LISTS = { '/chats': <ChatsList />, '/rudel': <RudelList />, '/verzeichnis': <Directory />, '/kalender': <CalendarScreen /> } as const;

/** Tippen auf eine Push-Benachrichtigung bei geöffneter App: zur Ziel-Seite wechseln (Service Worker, public/sw.js). */
function PushNavigation() {
  useEffect(() => listenForOpen((url) => router.push(url as never)), []);
  return null;
}

/** Geöffnete Ansicht für das ausführliche Protokoll, nur als Vorlage (`/termin/[id]`). */
function LogRoute() {
  const route = routeTemplate(useSegments());
  useEffect(() => diag.log('nav.open', { route }), [route]);
  return null;
}

/**
 * Weiter zu der Seite des Servers, die auf die Anmeldung wartet (Zustimmung für einen Assistenten). Erst mit bestätigter
 * Sitzung: `ready` zeigt auch lokale Daten einer abgelaufenen, und der Server schickte sofort wieder hierher.
 */
function ToServerPage({ url }: { url: string }) {
  const { t: tr } = useI18n();
  const { confirmed } = useSession();
  useEffect(() => {
    if (confirmed) window.location.replace(url);
  }, [url, confirmed]);
  return <Loading label={tr('common.starting')} />;
}

function Gate() {
  const { state } = useSession();
  const { t: tr } = useI18n();
  if (state.status === 'loading') return <Loading label={tr('common.starting')} />;
  if (state.status === 'anonymous') return <LoginScreen reason={state.reason} lost={state.lost} />;
  if (state.status === 'blocked') return <BlockedScreen lost={state.lost} />;
  if (state.status === 'deleting') return <RestoreAccountScreen deleteAt={state.deleteAt} lost={state.lost} />;
  // Vor der Wahl der Darstellung: Wer nur zustimmen will, kommt erst danach in die App
  const next = serverNext();
  if (next) return <ToServerPage url={next} />;
  return (
    <ClubConfigProvider>
    <LocaleFromAccount />
    {/* Einmal je Gerät vor der App: Darstellung wählen (F-DAR-04) */}
    <DisplayChoiceGate>
    <AttachmentsProvider>
      <ImageViewerHost>
        <QuickSearchProvider>
        <Shell>
          <DesktopSession />
          <PushNavigation />
          <SplitFrame lists={SPLIT_LISTS}>
            <Slot />
          </SplitFrame>
        </Shell>
        </QuickSearchProvider>
      </ImageViewerHost>
    </AttachmentsProvider>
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
    const connect = <ConnectClubScreen key={adding?.host ?? ''} initialHost={adding?.host} />;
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
            <ClubProvider>
              <LogRoute />
              <DesktopLinks />
              <ClubGate />
            </ClubProvider>
          </DisplayProvider>
        </CrashBoundary>
      </I18nProvider>
    </SafeAreaProvider>
  );
}
