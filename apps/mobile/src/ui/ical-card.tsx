/** Kalender-Abo (F-CAL-01) unter „Ich“ und in der Einführung; braucht eine Verbindung. */
import { fmtTerms } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, Share, View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { FS } from './fonts';
import { Button, Text } from './kit';
import { ChoiceGrid, Panel } from './profile-kit';
import { useTheme } from './theme';

interface IcalToken {
  url: string;
  webcal_url: string;
  scope: { mode: 'mine' | 'all' | 'rudel'; rudel_ids: string[] };
}

/** Link anlegen, Umfang wählen, öffnen, kopieren, erneuern. */
export function IcalCard() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const { auth } = useSession();
  const [token, setToken] = useState<IcalToken | null>(null);
  // Erst nach der ersten Antwort „einrichten“ anbieten, sonst würde ein Tippen einen vorhandenen Link erneuern
  const [loaded, setLoaded] = useState(false);
  // Boolesch, damit der Abruf nicht an der Sprache hängt und der Satz beim Umschalten neu entsteht
  const [unreachable, setUnreachable] = useState(false);
  const [copied, setCopied] = useState(false);

  const run = useCallback(
    (p: Promise<IcalToken | null>) =>
      p.then((next) => {
        setToken(next);
        setUnreachable(false);
      }).catch(() => setUnreachable(true)).finally(() => setLoaded(true)),
    [],
  );

  useEffect(() => {
    void run(auth.apiGet<IcalToken | null>('/api/v1/me/ical-token'));
  }, [auth, run]);

  const copy = async () => {
    if (!token) return;
    if (Platform.OS === 'web') await navigator.clipboard.writeText(token.url);
    else await Share.share({ message: token.url });
    setCopied(true);
  };
  const setMode = (mode: 'mine' | 'all') => void run(auth.apiSend('PATCH', '/api/v1/me/ical-token', { mode, rudel_ids: [] }));
  const half = { flexGrow: 1, flexBasis: 0, minWidth: 140 } as const;

  return (
    <Panel testID="ical">
      <Text accessibilityRole="header" style={{ fontSize: FS.lg + 1, fontWeight: '700', color: t.text }}>
        {tr('profile.ical.title')}
      </Text>
      <Text style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 21 }}>{fmtTerms(tr('profile.ical.body'), terms.group, terms)}</Text>
      {unreachable ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{tr('profile.ical.unreachable')}</Text> : null}
      {loaded && !token ? (
        <Button testID="ical-create" kind="secondary" label={tr('profile.ical.create')} onPress={() => void run(auth.apiSend('POST', '/api/v1/me/ical-token'))} />
      ) : null}
      {loaded && token ? (
        <>
          <ChoiceGrid
            label={tr('profile.ical.title')}
            value={token.scope.mode === 'all' ? 'all' : 'mine'}
            onChange={setMode}
            options={[
              { key: 'mine', label: tr('profile.ical.onlyMine'), testID: 'ical-mode-mine' },
              { key: 'all', label: fmtTerms(tr('profile.ical.allMine'), terms.group, terms), testID: 'ical-mode-all' },
            ]}
          />
          <Text testID="ical-url" selectable style={{ fontSize: FS.xs, color: t.muted }}>
            {token.url}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            <Button kind="secondary" style={half} label={tr('profile.ical.apple')} onPress={() => void Linking.openURL(token.webcal_url)} />
            <Button
              kind="secondary"
              style={half}
              label={tr('profile.ical.google')}
              onPress={() => void Linking.openURL(`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(token.webcal_url)}`)}
            />
          </View>
          <Button kind="secondary" testID="ical-copy" label={copied ? tr('profile.ical.copied') : tr('profile.ical.copy')} onPress={() => void copy()} />
          <Button kind="ghost" testID="ical-rotate" style={{ alignSelf: 'flex-start', paddingHorizontal: 0 }} label={tr('profile.ical.rotate')} onPress={() => void run(auth.apiSend('POST', '/api/v1/me/ical-token'))} />
        </>
      ) : null}
    </Panel>
  );
}
