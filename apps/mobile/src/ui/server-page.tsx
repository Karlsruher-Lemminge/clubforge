/**
 * Weiter zu der Seite des Servers, die auf die Anmeldung wartet: die Zustimmung für einen Assistenten
 * (server/clubforge/personal/oauth.py), die eine frische Anmeldung verlangt wie ein neuer Key, oder die Anmeldung bei
 * einer App (server/clubforge/oidc), die nur auf deren Wunsch eine neue braucht. Ob es so weitergeht, sagt hier
 * der Server und nicht die Adresse; er prüft beim Öffnen und beim Zustimmen selbst noch einmal.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { loginErrorText } from '../auth/messages';
import type { ServerNext } from '../auth/server-next';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { FS } from './fonts';
import { Button, Loading, Text } from './kit';
import { SignInAgain } from './sign-in-again';
import { useTheme } from './theme';

interface Age {
  fresh: boolean;
  provider_stale: boolean;
}

/** Wer hier entscheidet, und was über der Anmeldung steht */
const WAITING: Record<ServerNext, { age: string; login: string }> = {
  '/api/v1/oauth/authorize': { age: '/api/v1/me/personal-keys', login: 'personal.connections.login' },
  '/api/v1/oidc/authorize': { age: '/api/v1/oidc/pending', login: 'apps.login' },
};

export function ServerPage({ url }: { url: ServerNext }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const showError = useErrorText();
  const { auth, confirmed } = useSession();
  const [age, setAge] = useState<Age | null>(null);
  const [error, setError] = useState<unknown>(null);
  const leaving = useRef(false);
  const [failed] = useState(() => new URLSearchParams(window.location.search).get('fehler'));

  const check = useCallback(async () => {
    if (leaving.current) return;
    setError(null);
    try {
      const now = await auth.apiGet<Age>(WAITING[url].age);
      if (now.fresh) {
        leaving.current = true;
        window.location.replace(url);
      } else setAge(now); // die Eingabe bleibt stehen: Hierher führt auch jeder Wechsel zurück aus dem Mailprogramm
    } catch (e) {
      setError(e);
    }
  }, [auth, url]);
  // `ready` zeigt auch lokale Daten einer abgelaufenen Sitzung; der Server schickte dann sofort wieder hierher
  useEffect(() => {
    if (confirmed) void check();
  }, [confirmed, check]);

  if (!age && !error) return <Loading spinner label={tr('common.starting')} />;
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, width: '100%', maxWidth: 520, alignSelf: 'center' }} keyboardShouldPersistTaps="handled">
        {error ? (
          <>
            <Text accessibilityRole="alert" style={{ fontSize: FS.md, color: t.danger }}>
              {showError(error)}
            </Text>
            <Button testID="consent-retry" kind="secondary" label={tr('personal.connections.retry')} onPress={() => void check()} />
          </>
        ) : null}
        {age ? <SignInAgain testID="consent-sign-in" body={tr(WAITING[url].login)} problem={failed ? loginErrorText(failed) : null} providerStale={age.provider_stale} onDone={check} /> : null}
      </ScrollView>
    </SafeAreaView>
  );
}
