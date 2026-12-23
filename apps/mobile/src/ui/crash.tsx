/**
 * Fehlerseite statt eines leeren Bildschirms (Entwurf Diagnose § 3.2): „Neu laden“ und „Fehler melden“. Innerhalb der
 * Sitzung (`session`) lässt sich der Bericht senden, außerhalb nur teilen.
 */
import { diag } from '@clubforge/core';
import { reloadAppAsync } from 'expo';
import { Component, type ReactNode, useState } from 'react';
import { Platform, ScrollView, View } from 'react-native';

import { useI18n } from '../i18n';
import { useSession } from '../session';
import { FAMILY, FS } from './fonts';
import { Button, KEYBOARD_SCROLL, Text } from './kit';
import { ProblemReportForm, type ReportSession } from './problem-report';
import { useTheme } from './theme';

export class CrashBoundary extends Component<{ session?: boolean; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    diag.crash('render', error);
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return this.props.session ? <SessionCrash /> : <CrashScreen />;
  }
}

function SessionCrash() {
  const { state, auth, club, signedIn } = useSession();
  return <CrashScreen session={state.status === 'ready' ? { auth, club, db: state.db, me: state.me, signedIn } : undefined} />;
}

/** Neu laden führt immer zum Start, wie nativ: Dieselbe Ansicht bräche womöglich gleich wieder. */
function reload() {
  if (Platform.OS === 'web') window.location.replace('/');
  else void reloadAppAsync('crash');
}

function CrashScreen({ session }: { session?: ReportSession }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [reporting, setReporting] = useState(false);
  return (
    <ScrollView testID="crash-screen" style={{ flex: 1, backgroundColor: t.bg }} contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }} {...KEYBOARD_SCROLL}>
      <View style={{ width: '100%', maxWidth: 560, gap: 18, paddingVertical: 32 }}>
        <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, color: t.text }}>
          {tr('diag.crash_title')}
        </Text>
        <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 23 }}>{tr('diag.crash_body')}</Text>
        <Button testID="crash-reload" label={tr('diag.reload')} style={{ minHeight: 52 }} onPress={reload} />
        {reporting ? <ProblemReportForm session={session} /> : <Button testID="crash-report" kind="secondary" label={tr('diag.report')} onPress={() => setReporting(true)} />}
      </View>
    </ScrollView>
  );
}
