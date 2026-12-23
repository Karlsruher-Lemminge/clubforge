import { dateLocale, fmtDay, msg } from '@clubforge/core';
import { type ReactNode, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';

import { useBranding } from '../clubs/branding';
import { useClubs } from '../clubs/context';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { Logo } from './brand';
import { ClubSwitcher } from './club-switcher';
import { FS } from './fonts';
import { Button, Text } from './kit';
import { FONT, headerBg, useTheme } from './theme';

/** Gerüst wie der Login-Bildschirm, ohne Vereinskonfiguration, weil keine Datenbank offen ist. */
function HoldScreen({ testID, title, lines, children }: { testID: string; title: string; lines: string[]; children: (run: (action: () => Promise<void>) => void, busy: boolean) => ReactNode }) {
  const brand = useBranding();
  const t = useTheme();
  const { t: tr } = useI18n();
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
    <ScrollView testID={testID} style={{ flex: 1, backgroundColor: headerBg(t) }} contentContainerStyle={styles.fill}>
      <View style={styles.top}>
        <Logo size={120} />
        <Text accessibilityRole="header" style={[FONT.title, styles.title, { color: fg }]}>
          {title}
        </Text>
        {lines.map((line, i) => (
          <Text key={line} style={[styles.body, { color: i ? muted : fg }]}>
            {line}
          </Text>
        ))}
      </View>
      <View style={styles.bottom}>
        {error ? (
          <Text testID="restore-error" accessibilityRole="alert" style={[styles.body, { color: fg }]}>
            {error}
          </Text>
        ) : null}
        {children((action) => void run(action), busy)}
        {multi ? (
          <>
            <Button testID="club-switcher" kind="ghost" onNavy={!t.dark} label={tr('auth.login.switchClub')} onPress={() => setSwitching(true)} />
            <ClubSwitcher visible={switching} onClose={() => setSwitching(false)} />
          </>
        ) : null}
        <Text style={[styles.where, { color: muted }]}>{brand.name}</Text>
      </View>
    </ScrollView>
  );
}

/** Anmeldung während der Bedenkzeit nach „App-Konto löschen“: nur diese Rückfrage. Erst der Knopf stellt das Konto her. */
export function RestoreAccountScreen({ deleteAt, lost }: { deleteAt: string; lost: boolean }) {
  const { restoreAccount, logout } = useSession();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  return (
    <HoldScreen testID="restore-account" title={tr('appAccount.restore.title')} lines={[tr('appAccount.restore.body', { day: fmtDay(deleteAt, dateLocale(locale)) }), tr('appAccount.restore.kept'), ...(lost ? [tr('appAccount.restore.lost')] : [])]}>
      {(run, busy) => (
        <>
          <Button testID="restore-confirm" color={t.dark ? undefined : t.accent} label={tr('appAccount.restore.confirm')} disabled={busy} onPress={() => run(restoreAccount)} style={{ minHeight: 52 }} />
          <Button testID="restore-leave" kind="secondary" onNavy={!t.dark} label={tr('appAccount.restore.leave')} disabled={busy} onPress={() => run(logout)} style={{ minHeight: 48 }} />
        </>
      )}
    </HoldScreen>
  );
}

/** App-Sperre: Hinweis, abmelden und das App-Konto löschen (Store-Vorgabe). Die Sperre bleibt dabei bestehen. */
export function BlockedScreen({ lost }: { lost: boolean }) {
  const { deleteAccount, logout } = useSession();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [asking, setAsking] = useState(false);
  const [erase, setErase] = useState(true);
  const confirm = async () => {
    await deleteAccount(erase, (at) => msg('appAccount.deleted', { day: fmtDay(at, dateLocale(locale)) }));
  };
  const lines = asking
    ? [tr('appAccount.blocked.stays'), tr('appAccount.now'), tr('appAccount.grace'), tr('appAccount.after'), tr('appAccount.remains')]
    : [tr('appAccount.blocked.body'), ...(lost ? [tr('appAccount.restore.lost')] : [])];
  return (
    <HoldScreen testID="blocked-account" title={tr(asking ? 'appAccount.title' : 'appAccount.blocked.title')} lines={lines}>
      {(run, busy) =>
        asking ? (
          <>
            <Button testID="blocked-erase" kind="secondary" onNavy={!t.dark} label={tr(erase ? 'appAccount.blocked.eraseOn' : 'appAccount.blocked.eraseOff')} disabled={busy} onPress={() => setErase(!erase)} style={{ minHeight: 48 }} />
            <Button testID="blocked-confirm" color={t.signal} label={tr('appAccount.confirm')} disabled={busy} onPress={() => run(confirm)} style={{ minHeight: 52 }} />
            <Button testID="blocked-cancel" kind="ghost" onNavy={!t.dark} label={tr('appAccount.cancel')} disabled={busy} onPress={() => setAsking(false)} />
          </>
        ) : (
          <>
            <Button testID="blocked-logout" color={t.dark ? undefined : t.accent} label={tr('appAccount.blocked.logout')} disabled={busy} onPress={() => run(logout)} style={{ minHeight: 52 }} />
            <Button testID="blocked-delete" kind="ghost" onNavy={!t.dark} label={tr('appAccount.start')} disabled={busy} onPress={() => setAsking(true)} />
          </>
        )
      }
    </HoldScreen>
  );
}

const styles = StyleSheet.create({
  fill: { flexGrow: 1, paddingHorizontal: 24 },
  top: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingTop: 24 },
  bottom: { width: '100%', maxWidth: 420, alignSelf: 'center', gap: 12, paddingBottom: 20 },
  title: { fontSize: FS.xxl, textAlign: 'center' },
  body: { fontSize: FS.md, lineHeight: 23, textAlign: 'center', maxWidth: 420 },
  where: { fontSize: FS.sm, textAlign: 'center' },
});
