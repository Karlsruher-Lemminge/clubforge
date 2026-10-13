/** Fehlerseite des Logins (/anmelden?fehler=…): zeigt das LoginScreen im Rahmen der Anmeldung; Angemeldete gehen weiter zum Kalender. */
import { Redirect } from 'expo-router';

export default function SignedIn() {
  return <Redirect href="/" />;
}
