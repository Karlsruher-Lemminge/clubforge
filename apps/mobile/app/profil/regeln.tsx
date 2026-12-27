/** Profil › Hilfe & Regeln (F-CHAT-08 AK10): Verhaltensregeln des Vereins, Kontakt für Meldungen und Bestätigung.
 *  Ohne Bestätigung der aktuellen Version ist nur Lesen möglich; bestätigen geht auch offline. */
import { acceptRules, dateLocale, fmtDay } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { View } from 'react-native';

import { useRules } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { FAMILY, FS } from '../../src/ui/fonts';
import { FileText } from '../../src/ui/icons';
import { Button, DetailScreen, EmptyState, Loading, Muted, Text } from '../../src/ui/kit';
import { Panel } from '../../src/ui/profile-kit';
import { CARD_RADIUS, useTheme } from '../../src/ui/theme';

export default function Rules() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { rules, isLoading, needsAcceptance } = useRules();
  const dl = dateLocale(locale);
  const subhead = { fontSize: FS.lg, fontWeight: '700', color: t.text } as const;
  return (
    <DetailScreen testID="rules-screen" title={tr('profile.help')} back="/profil">
      <View style={{ maxWidth: 800, width: '100%', gap: 16 }}>
        {isLoading ? (
          <Loading />
        ) : !rules ? (
          <EmptyState icon={FileText} title={tr('profile.rules.empty')} />
        ) : (
          <>
            {needsAcceptance ? (
              <View testID="rules-pending" accessibilityRole="alert" style={{ padding: 12, paddingHorizontal: 14, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.signal }}>
                <Text style={{ fontSize: FS.md - 1, color: t.text, lineHeight: 21 }}>
                  <Text style={{ fontWeight: '700', color: t.signal }}>{tr('profile.rules.newVersion')}</Text> {tr('profile.rules.pendingBody')}
                </Text>
              </View>
            ) : null}

            <View style={{ gap: 10 }}>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
                <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: 34, lineHeight: 36, color: t.text }}>
                  {tr('profile.rules.heading')}
                </Text>
                <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.rules.version', { version: rules.version, day: fmtDay(rules.updated_at, dl) })}</Text>
              </View>
              <Panel style={{ padding: 14 }}>
                <Text testID="rules-text" style={{ fontSize: FS.md, color: t.text, lineHeight: 23 }}>
                  {rules.body}
                </Text>
              </Panel>
            </View>

            {needsAcceptance ? (
              <Button
                testID="rules-accept"
                style={{ minHeight: 52 }}
                label={tr('profile.rules.accept')}
                onPress={() => void acceptRules(db, me, rules.version).then(() => (router.canGoBack() ? router.back() : router.replace('/')))}
              />
            ) : (
              <Muted testID="rules-accepted">{tr('profile.rules.accepted')}</Muted>
            )}

            {rules.contact ? (
              <View style={{ gap: 6 }}>
                <Text accessibilityRole="header" style={subhead}>
                  {tr('profile.rules.contact')}
                </Text>
                <Text selectable style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 21 }}>
                  {rules.contact}
                </Text>
              </View>
            ) : null}
          </>
        )}

        <View style={{ gap: 6 }}>
          <Text accessibilityRole="header" style={subhead}>
            {tr('profile.rules.howTitle')}
          </Text>
          <Text style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 21 }}>{tr('profile.rules.howBody')}</Text>
          <View style={{ alignSelf: 'flex-start' }}>
            <Button kind="ghost" testID="rules-my-reports" style={{ paddingHorizontal: 0 }} label={tr('profile.reportsOpen')} onPress={() => router.push('/profil/meldungen' as never)} />
          </View>
        </View>
      </View>
    </DetailScreen>
  );
}
