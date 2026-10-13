import { router, Slot } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { CLUB } from '../src/config';
import { listenForOpen } from '../src/push';
import { useSession, SessionProvider } from '../src/session';
import { useAppFonts } from '../src/ui/fonts';
import { LoginScreen } from '../src/ui/login';
import { Loading } from '../src/ui/kit';
import { Shell } from '../src/ui/shell';

/** Tippen auf eine Push-Benachrichtigung bei geöffneter App: zur Ziel-Seite wechseln (Service Worker, public/sw.js). */
function PushNavigation() {
  useEffect(() => listenForOpen((url) => router.push(url as never)), []);
  return null;
}

function Gate() {
  const { state } = useSession();
  if (state.status === 'loading') return <Loading label="Starte …" />;
  if (state.status === 'anonymous') return <LoginScreen reason={state.reason} />;
  return (
    <Shell>
      <PushNavigation />
      <Slot />
    </Shell>
  );
}

export default function RootLayout() {
  // Start erst mit den Schriften; nach 3 s oder bei Fehler geht es mit der Systemschrift weiter
  const fontsReady = useAppFonts();
  if (!fontsReady) return <View style={{ flex: 1, backgroundColor: CLUB.dark }} />;
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <SessionProvider>
        <Gate />
      </SessionProvider>
    </SafeAreaProvider>
  );
}
