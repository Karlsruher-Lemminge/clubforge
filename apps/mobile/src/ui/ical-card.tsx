/** Kalender-Abo (F-CAL-01), eigene Seite unter „Ich“ und Blatt in der Einführung; braucht eine Verbindung. */
import { fmtTerms } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { Linking, Platform, Share, View } from 'react-native';

import { copyToClipboard } from '../clipboard';
import { useAllTerms } from '../club-config';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { FS } from './fonts';
import { Button, ConfirmButton, Text } from './kit';
import { ChoiceGrid } from './profile-kit';
import { useTheme } from './theme';

type Mode = 'mine' | 'all' | 'rudel';
interface IcalToken {
  url: string;
  webcal_url: string;
  scope: { mode: Mode; rudel_ids: string[] };
}

const PATH = '/api/v1/me/ical-token';

/** Einrichten, Umfang wählen, zum Kalender hinzufügen; darunter leise neuer Link und Ende. */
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
  const [ended, setEnded] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = useCallback((p: Promise<IcalToken | null>) => {
    setBusy(true);
    return p
      .then((next) => {
        setToken(next);
        setCopied(false);
        setUnreachable(false);
        setLoaded(true);
        return true;
      })
      .catch(() => {
        setUnreachable(true);
        return false;
      })
      .finally(() => setBusy(false));
  }, []);

  useEffect(() => {
    void run(auth.apiGet<IcalToken | null>(PATH));
  }, [auth, run]);

  const create = () => {
    setEnded(false);
    void run(auth.apiSend('POST', PATH));
  };
  const copy = async () => {
    if (!token) return;
    if (Platform.OS === 'web') await copyToClipboard(token.url);
    else await Share.share({ message: token.url });
    setCopied(true);
  };
  const setMode = (mode: Mode) => {
    // Einzelne Gruppen legt nur die Schnittstelle fest; die Wahl steht da, solange sie gilt
    if (mode !== 'rudel') void run(auth.apiSend('PATCH', PATH, { mode, rudel_ids: [] }));
  };
  const term = (key: string) => fmtTerms(tr(key), terms.group, terms);
  const muted = { fontSize: FS.md - 1, color: t.muted, lineHeight: 21 } as const;
  const head = (text: string) => (
    <Text accessibilityRole="header" style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>
      {text}
    </Text>
  );
  const half = { flexGrow: 1, flexBasis: 0, minWidth: 200 } as const;

  return (
    <View testID="ical" style={{ gap: 22 }}>
      <Text style={muted}>{term('profile.ical.body')}</Text>
      {unreachable ? <Text testID="ical-unreachable" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>{tr('profile.ical.unreachable')}</Text> : null}
      {ended ? <Text testID="ical-ended" accessibilityRole="alert" style={{ fontSize: FS.md, color: t.text }}>{tr('profile.ical.ended')}</Text> : null}
      {loaded && !token ? <Button testID="ical-create" kind={ended ? 'secondary' : 'primary'} label={tr('profile.ical.create')} disabled={busy} onPress={create} style={{ minHeight: 52 }} /> : null}
      {token ? (
        <>
          <View style={{ gap: 10 }}>
            {head(tr('profile.ical.what'))}
            <ChoiceGrid
              label={tr('profile.ical.what')}
              value={token.scope.mode}
              onChange={setMode}
              options={[
                { key: 'mine', label: tr('profile.ical.onlyMine'), testID: 'ical-mode-mine' },
                { key: 'all', label: term('profile.ical.allMine'), testID: 'ical-mode-all' },
                ...(token.scope.mode === 'rudel' ? [{ key: 'rudel' as const, label: term('profile.ical.someGroups'), testID: 'ical-mode-rudel' }] : []),
              ]}
            />
          </View>
          <View style={{ gap: 10 }}>
            {head(tr('profile.ical.add'))}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {Platform.OS === 'android' ? null : <Button testID="ical-apple" kind="secondary" style={half} label={tr('profile.ical.apple')} onPress={() => void Linking.openURL(token.webcal_url)} />}
              <Button testID="ical-google" kind="secondary" style={half} label={tr('profile.ical.google')} onPress={() => void Linking.openURL(`https://calendar.google.com/calendar/r?cid=${encodeURIComponent(token.webcal_url)}`)} />
            </View>
            <Text style={muted}>{tr('profile.ical.other')}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
              <Text testID="ical-url" selectable numberOfLines={1} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, fontSize: FS.sm, color: t.muted }}>
                {token.url}
              </Text>
              <Button kind="secondary" testID="ical-copy" label={copied ? tr('profile.ical.copied') : tr('profile.ical.copy')} onPress={() => void copy()} />
            </View>
          </View>
          <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 18 }}>
            {head(tr('profile.ical.manage'))}
            <Text style={muted}>{term('profile.ical.secret')}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginLeft: -8 }}>
              <ConfirmButton testID="ical-rotate" label={tr('profile.ical.rotate')} confirm={tr('profile.ical.rotateConfirm')} disabled={busy} onPress={create} />
              <ConfirmButton testID="ical-end" label={tr('profile.ical.end')} confirm={tr('profile.ical.endConfirm')} disabled={busy} onPress={() => void run(auth.apiSend('DELETE', PATH).then(() => null)).then(setEnded)} />
            </View>
          </View>
        </>
      ) : null}
    </View>
  );
}
