/** Profil › Über die App: Versionen von App und Server des aktiven Vereins, Fehler melden, Lizenz und Quelltext. */
import { compareVersions, dateLocale, diag, fmtDay, manifestText, type MyPlugin } from '@clubforge/core';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, type TextStyle, View } from 'react-native';

import { APP_BUILD, APP_VERSION, LICENSE_NAME, PROJECT_URL, SAME_ORIGIN, SOURCE_URL } from '../../src/config';
import { useModule } from '../../src/club-config';
import { useClubs } from '../../src/clubs/context';
import { platformName } from '../../src/diagnostics';
import { useI18n } from '../../src/i18n';
import { useMyPlugins } from '../../src/plugins/data';
import { useSession } from '../../src/session';
import { useAppUpdate } from '../../src/ui/app-update';
import { useBranding } from '../../src/clubs/branding';
import { ClubforgeMark, LogoImage } from '../../src/ui/brand';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Button, DetailScreen, SwitchRow, Tag, Text } from '../../src/ui/kit';
import { copyText } from '../../src/ui/problem-report';
import { MenuRow, MenuSection } from '../../src/ui/profile-kit';
import { hasPublisherLinks, PublisherLinks } from '../../src/ui/publisher';
import { CARD_RADIUS, RADIUS, useTheme } from '../../src/ui/theme';

interface ServerVersion {
  version: string;
  build: string | null;
  min_app_version: string;
}

const withBuild = (version: string, build?: string | null) => (build ? `${version} (${build})` : version);

export default function About() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const { active, requiredApp } = useClubs();
  const brand = useBranding();
  const { update, openNews } = useAppUpdate();
  const [plugins, setPlugins] = useState<MyPlugin[]>([]);
  const integrations = useModule('integrations');
  const [copied, setCopied] = useState(false);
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
  const serverTitle = active ? tr('profile.about.serverOf', { name: active.manifest?.club.name ?? active.host }) : tr('profile.about.server');
  const serverHint = unreachable ? (cached ? tr('profile.about.unreachableCached') : tr('profile.about.unreachable')) : active?.host;

  const club = active?.manifest?.club.name ?? null;
  const app = withBuild(APP_VERSION, APP_BUILD);
  const platform = tr(`diag.platform.${platformName()}`);
  // „aktuell“ nur, wenn die App es weiß: im Web vom Server, sonst bleibt es offen
  const current = !update && SAME_ORIGIN && !!server && compareVersions(APP_VERSION, server.version) >= 0;
  const copy = () => {
    const lines = [`App ${app}, ${platform}`, `Server ${serverText}`, ...plugins.map((p) => `${manifestText(p.name, locale)} ${p.version}`)];
    void copyText(lines.join('\n')).then(() => setCopied(true), () => undefined);
  };
  const versionText = { fontFamily: FAMILY.display, fontSize: 24, lineHeight: 26, color: t.text } as const;

  return (
    <DetailScreen testID="about-page" title={tr('profile.aboutOpen')} back="/profile">
      <View style={{ maxWidth: 800, width: '100%', gap: 20 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 8 }}>
          {club && brand.logo ? (
            <View style={{ width: 64, height: 64, borderRadius: RADIUS, backgroundColor: t.navy, alignItems: 'center', justifyContent: 'center' }}>
              <LogoImage uri={brand.logo} size={54} />
            </View>
          ) : (
            <ClubforgeMark size={56} />
          )}
          <View style={{ flex: 1, gap: 6 }}>
            <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: t.text }}>{club ?? 'clubforge'}</Text>
            <Text style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 20 }}>
              {club ? `${tr('profile.about.poweredBy')} ${tr('profile.about.slogan')}` : tr('profile.about.slogan')}
            </Text>
          </View>
        </View>

        {needUpdate ? (
          <View testID="about-update" accessibilityRole="alert" style={{ padding: 12, paddingHorizontal: 14, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.signal }}>
            <Text style={{ fontSize: FS.md - 1, color: t.text, lineHeight: 21 }}>{tr('profile.about.update', { min: needUpdate })}</Text>
          </View>
        ) : null}

        <View testID="about-versions">
          <Text accessibilityRole="header" style={{ fontSize: FS.md - 1, fontWeight: '700', color: t.muted, marginBottom: 4 }}>
            {tr('profile.about.versions')}
          </Text>
          <MenuRow testID="about-app-version" title={tr('profile.about.app')} hint={platform} trailing={
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 10, flexShrink: 1 }}>
              {update || current ? <Tag testID="about-app-state" tone={update ? 'signal' : 'chip'} label={!update ? tr('profile.about.current') : update.version ? tr('profile.about.available', { version: update.version }) : tr('profile.about.availableNow')} /> : null}
              <Text selectable style={versionText}>{app}</Text>
            </View>
          } />
          {update ? (
            <View style={{ alignItems: 'flex-start', paddingVertical: 10 }}>
              <Button testID="about-update-now" label={tr(update.busy ? 'nav.update.busy' : update.store ? 'nav.update.get' : 'nav.update.now')} disabled={update.busy} onPress={update.run} />
            </View>
          ) : null}
          <MenuRow testID="about-server-version" title={serverTitle} hint={serverHint} trailing={<Text selectable style={versionText}>{serverText}</Text>} />
          <MenuRow testID="about-news" title={tr('profile.about.news')} onPress={openNews} />
        </View>
        {integrations ? <Plugins list={plugins} onList={setPlugins} style={versionText} /> : null}
        <Button testID="about-copy" kind="secondary" style={{ minHeight: 48 }} label={tr(copied ? 'profile.about.copied' : 'profile.about.copy')} onPress={copy} />

        {hasPublisherLinks ? (
          <View testID="about-legal">
            <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
              {tr('profile.about.legalTitle')}
            </Text>
            <Text style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 22 }}>{tr('profile.about.legalBody')}</Text>
            <PublisherLinks />
          </View>
        ) : null}

        <Diagnosis />

        <View testID="about-license" style={{ gap: 10 }}>
          <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
            {tr('profile.about.licenseTitle')}
          </Text>
          <Text style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 22 }}>{tr('profile.about.license', { license: LICENSE_NAME })}</Text>
          {SOURCE_URL ? (
            <Button testID="about-source" kind="secondary" style={{ minHeight: 48 }} label={tr('profile.about.source')} onPress={() => void Linking.openURL(SOURCE_URL)} />
          ) : null}
          <Button testID="about-site" kind="secondary" style={{ minHeight: 48 }} label={tr('profile.about.site')} onPress={() => void Linking.openURL(PROJECT_URL)} />
        </View>
      </View>
    </DetailScreen>
  );
}

/** Plugins mit Version für alle Mitglieder; ob es Neues gibt, sehen Vereins-Admins unter Verwaltung › System. */
function Plugins({ list, onList, style }: { list: MyPlugin[]; onList: (l: MyPlugin[]) => void; style: TextStyle }) {
  const { t: tr, locale } = useI18n();
  const { data } = useMyPlugins();
  useEffect(() => onList((data ?? []).filter((p) => p.version)), [data, onList]);
  if (!list.length) return null;
  return (
    <MenuSection title={tr('profile.about.plugins')} testID="about-plugins">
      {list.map((p) => (
        <MenuRow
          key={p.slug}
          testID={`about-plugin-${p.slug}`}
          title={manifestText(p.name, locale)}
          hint={[p.publisher ? tr('profile.about.pluginBy', { name: p.publisher }) : '', p.enabled ? '' : tr('profile.about.pluginOff')].filter(Boolean).join(', ')}
          trailing={<Text selectable style={style}>{p.version}</Text>}
        />
      ))}
    </MenuSection>
  );
}

/** Fehler melden und ausführliches Protokoll (Entwurf Diagnose § 3.2/3.3). */
function Diagnosis() {
  const { t: tr, locale } = useI18n();
  const [until, setUntil] = useState(() => diag.verboseUntil());
  return (
    <MenuSection title={tr('diag.section')} testID="about-diagnosis">
      <MenuRow testID="about-report" title={tr('diag.report')} hint={tr('diag.report_hint')} onPress={() => router.push('/profile/report-problem')} />
      <SwitchRow
        testID="about-verbose"
        label={tr('diag.verbose')}
        help={until ? tr('diag.verbose_on', { date: fmtDay(new Date(until).toISOString(), dateLocale(locale)) }) : tr('diag.verbose_off')}
        value={until !== null}
        onChange={(on) => {
          diag.setVerbose(on);
          setUntil(diag.verboseUntil());
        }}
      />
    </MenuSection>
  );
}
