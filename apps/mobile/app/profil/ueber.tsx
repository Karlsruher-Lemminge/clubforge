/** Profil › Über die App: Versionen von App und Server des aktiven Vereins, Lizenz und Quelltext. */
import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';

import { APP_BUILD, APP_VERSION, LICENSE_NAME, PROJECT_URL, SOURCE_URL } from '../../src/config';
import { useClubs } from '../../src/clubs/context';
import { useSession } from '../../src/session';
import { ClubforgeMark } from '../../src/ui/brand';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Button, DetailScreen, Group, ListRow, Section, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

interface ServerVersion {
  version: string;
  build: string | null;
  min_app_version: string;
}

const withBuild = (version: string, build?: string | null) => (build ? `${version} (${build})` : version);

export default function About() {
  const t = useTheme();
  const { auth } = useSession();
  const { active, requiredApp } = useClubs();
  const [server, setServer] = useState<ServerVersion | null>(null);
  const [unreachable, setUnreachable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    auth
      .apiGet<ServerVersion>('/api/v1/version')
      .then((v) => !cancelled && (setServer(v), setUnreachable(false)))
      .catch(() => !cancelled && setUnreachable(true));
    return () => {
      cancelled = true;
    };
  }, [auth]);

  const cached = active?.manifest?.server_version;
  const serverText = server ? withBuild(server.version, server.build) : cached ?? '–';
  const needUpdate = active ? requiredApp(active.host) : null;

  return (
    <DetailScreen testID="about-page" title="Über die App" back="/profil">
      <View style={{ maxWidth: 720, gap: 20 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <ClubforgeMark size={44} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}>clubforge</Text>
            <Text style={{ fontSize: FS.sm, color: t.muted }}>Eure App. Euer Server. Euer Verein.</Text>
          </View>
        </View>

        {needUpdate ? (
          <Text testID="about-update" accessibilityRole="alert" style={{ fontSize: FS.md, color: t.danger, fontWeight: '700' }}>
            Bitte App aktualisieren: Dieser Verein verlangt mindestens Version {needUpdate}.
          </Text>
        ) : null}

        <Section title="Versionen" testID="about-versions">
          <Group>
            <ListRow testID="about-app-version" title="App" trailing={<Text selectable style={{ color: t.muted, fontSize: FS.md }}>{withBuild(APP_VERSION, APP_BUILD)}</Text>} />
            <ListRow
              testID="about-server-version"
              title={active ? `Server von ${active.manifest?.club.name ?? active.host}` : 'Server'}
              subtitle={unreachable ? (cached ? 'Nicht erreichbar, Stand aus dem letzten Abgleich.' : 'Nicht erreichbar.') : active?.host}
              trailing={<Text selectable style={{ color: t.muted, fontSize: FS.md }}>{serverText}</Text>}
            />
          </Group>
        </Section>

        <Section title="Lizenz und Quelltext" testID="about-license">
          <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
            clubforge ist freie Software unter der {LICENSE_NAME}. Wer einen Server betreibt, darf ihn anpassen und muss den Quelltext seiner Fassung bereitstellen.
          </Text>
          {SOURCE_URL ? (
            <Button testID="about-source" kind="secondary" label="Quelltext ansehen" onPress={() => void Linking.openURL(SOURCE_URL)} />
          ) : (
            <Text testID="about-source-soon" style={{ fontSize: FS.md, color: t.muted }}>
              Quelltext wird mit dem Pilot veröffentlicht.
            </Text>
          )}
          <Button testID="about-site" kind="secondary" label="Projektwebseite" onPress={() => void Linking.openURL(PROJECT_URL)} />
        </Section>
      </View>
    </DetailScreen>
  );
}
