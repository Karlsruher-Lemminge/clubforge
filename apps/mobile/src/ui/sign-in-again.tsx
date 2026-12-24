/**
 * Neue Anmeldung vor etwas, das den Zugang dauerhaft erweitert (Key, Anmeldeweg), ohne die alte zu beenden: Abmelden
 * löschte die Daten auf dem Gerät.
 */
import { useState } from 'react';

import { useClubs } from '../clubs/context';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { FS } from './fonts';
import { Text } from './kit';
import { LoginMethods, useLoginMethods } from './login-methods';
import { Panel } from './profile-kit';
import { useTheme } from './theme';

export function SignInAgain({ body, problem = null, providerStale, onDone, testID }: { body: string; /** Warum der letzte Versuch scheiterte */ problem?: string | null; /** Der Anbieter hat zuletzt nicht neu gefragt: ohne Hinweis drehte man sich im Kreis */ providerStale?: boolean; onDone: () => Promise<void>; testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth, signedIn } = useSession();
  const { active } = useClubs();
  const methods = useLoginMethods(auth.apiBase, active?.manifest ?? null);
  const [error, setError] = useState<string | null>(problem);
  return (
    <Panel testID={testID} style={{ gap: 12 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
        {tr('auth.again.title')}
      </Text>
      <Text style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 21 }}>{body}</Text>
      {providerStale ? (
        <Text testID={`${testID}-provider`} style={{ fontSize: FS.md - 1, color: t.text, lineHeight: 21 }}>
          {tr('auth.again.provider')}
        </Text>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
          {error}
        </Text>
      ) : null}
      {methods ? (
        <LoginMethods
          fresh
          auth={auth}
          methods={methods}
          onError={setError}
          onToken={async (tok) => {
            await signedIn(tok); // meldet sich hier jemand anderes an, öffnet das dessen Daten
            await onDone();
          }}
        />
      ) : null}
    </Panel>
  );
}
