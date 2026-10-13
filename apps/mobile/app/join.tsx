/** Deep Link `org.clubforge.app://join?host=<host>`: Die Verarbeitung steht in app/_layout.tsx (useJoinLink), hier geht es zum Start. */
import { Redirect } from 'expo-router';

export default function Join() {
  return <Redirect href="/" />;
}
