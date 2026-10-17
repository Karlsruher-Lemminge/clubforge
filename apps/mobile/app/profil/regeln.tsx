/** Profil › Hilfe & Regeln (F-CHAT-08 AK10): Verhaltensregeln des Vereins, Kontakt für Meldungen und Bestätigung.
 *  Ohne Bestätigung der aktuellen Version ist nur Lesen möglich; bestätigen geht auch offline. */
import { acceptRules, dateLocale, fmtDay } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';

import { useRules } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, Card, DetailScreen, Loading, Muted, Section, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

export default function Rules() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { rules, isLoading, needsAcceptance } = useRules();
  const dl = dateLocale(locale);
  return (
    <DetailScreen testID="rules-screen" title={tr('profile.help')} back="/profil">
      {isLoading ? (
        <Loading />
      ) : !rules ? (
        <Muted>{tr('profile.rules.empty')}</Muted>
      ) : (
        <>
          <Section title={tr('profile.rules.heading')}>
            <Card style={{ maxWidth: 720 }}>
              <Text testID="rules-text" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
                {rules.body}
              </Text>
              <Muted>{tr('profile.rules.version', { version: rules.version, day: fmtDay(rules.updated_at, dl) })}</Muted>
            </Card>
          </Section>
          {rules.contact ? (
            <Section title={tr('profile.rules.contact')}>
              <Text selectable style={{ fontSize: FS.md, color: t.text }}>
                {rules.contact}
              </Text>
            </Section>
          ) : null}
          {needsAcceptance ? (
            <Button
              testID="rules-accept"
              label={tr('profile.rules.accept')}
              onPress={() => void acceptRules(db, me, rules.version).then(() => (router.canGoBack() ? router.back() : router.replace('/')))}
            />
          ) : (
            <Muted testID="rules-accepted">{tr('profile.rules.accepted')}</Muted>
          )}
        </>
      )}
    </DetailScreen>
  );
}
