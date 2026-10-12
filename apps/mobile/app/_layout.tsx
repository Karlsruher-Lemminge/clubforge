import { Slot } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useSession, SessionProvider } from '../src/session';
import { LoginScreen } from '../src/ui/login';
import { Loading } from '../src/ui/kit';
import { Shell } from '../src/ui/shell';

function Gate() {
  const { state } = useSession();
  if (state.status === 'loading') return <Loading label="Starte …" />;
  if (state.status === 'anonymous') return <LoginScreen reason={state.reason} />;
  return (
    <Shell>
      <Slot />
    </Shell>
  );
}

export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <StatusBar style="light" />
      <SessionProvider>
        <Gate />
      </SessionProvider>
    </SafeAreaProvider>
  );
}
