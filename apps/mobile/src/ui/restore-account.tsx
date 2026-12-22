import { dateLocale, fmtDay } from '@clubforge/core';
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { useBranding } from '../clubs/branding';
import { useClubs } from '../clubs/context';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { Logo } from './brand';
import { ClubSwitcher } from './club-switcher';
import { FS } from './fonts';
import { Button, Text } from './kit';
import { FONT, headerBg, useTheme } from './theme';

/**
 * Anmeldung während der Bedenkzeit nach „App-Konto löschen“: nur diese Rückfrage, sonst nichts von der App. Wie der
 * Login-Bildschirm ohne Vereinskonfiguration, weil keine Datenbank offen ist. Erst der Knopf stellt das Konto her.
 */
export function RestoreAccountScreen({ deleteAt }: { deleteAt: string }) {
  const { restoreAccount, logout } = useSession();
  const brand = useBranding();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const { multi } = useClubs();
  const [switching, setSwitching] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fg = t.dark ? t.text : t.onNavy;
  const muted = t.dark ? t.muted : t.mutedOnNavy;
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };
  return (
    <View testID="restore-account" style={[styles.fill, { backgroundColor: headerBg(t) }]}>
      <View style={styles.top}>
        <Logo size={120} />
        <Text accessibilityRole="header" style={[FONT.title, styles.title, { color: fg }]}>
          {tr('appAccount.restore.title')}
        </Text>
        <Text style={[styles.body, { color: fg }]}>{tr('appAccount.restore.body', { day: fmtDay(deleteAt, dateLocale(locale)) })}</Text>
        <Text style={[styles.body, { color: muted }]}>{tr('appAccount.restore.kept')}</Text>
      </View>
      <View style={styles.bottom}>
        {error ? (
          <Text testID="restore-error" accessibilityRole="alert" style={[styles.body, { color: fg }]}>
            {error}
          </Text>
        ) : null}
        <Button testID="restore-confirm" color={t.dark ? undefined : t.accent} label={tr('appAccount.restore.confirm')} disabled={busy} onPress={() => void run(restoreAccount)} style={{ minHeight: 52 }} />
        <Button testID="restore-leave" kind="secondary" onNavy={!t.dark} label={tr('appAccount.restore.leave')} disabled={busy} onPress={() => void run(logout)} style={{ minHeight: 48 }} />
        {multi ? (
          <>
            <Button testID="club-switcher" kind="ghost" onNavy={!t.dark} label={tr('auth.login.switchClub')} onPress={() => setSwitching(true)} />
            <ClubSwitcher visible={switching} onClose={() => setSwitching(false)} />
          </>
        ) : null}
        <Text style={[styles.where, { color: muted }]}>{brand.name}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, paddingHorizontal: 24 },
  top: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingTop: 24 },
  bottom: { width: '100%', maxWidth: 420, alignSelf: 'center', gap: 12, paddingBottom: 20 },
  title: { fontSize: FS.xxl, textAlign: 'center' },
  body: { fontSize: FS.md, lineHeight: 23, textAlign: 'center', maxWidth: 420 },
  where: { fontSize: FS.sm, textAlign: 'center' },
});
