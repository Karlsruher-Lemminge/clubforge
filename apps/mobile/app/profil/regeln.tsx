/** Profil › Hilfe & Regeln (F-CHAT-08 AK10): Verhaltensregeln des Vereins, Kontakt für Meldungen und Bestätigung.
 *  Ohne Bestätigung der aktuellen Version ist nur Lesen möglich; bestätigen geht auch offline. */
import { acceptRules, fmtDay } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';

import { useRules } from '../../src/data';
import { useMe } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Button, Card, DetailScreen, Loading, Muted, Section, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

export default function Rules() {
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { rules, isLoading, needsAcceptance } = useRules();
  return (
    <DetailScreen testID="rules-screen" title="Hilfe & Regeln" back="/profil">
      {isLoading ? (
        <Loading />
      ) : !rules ? (
        <Muted>Der Verein hat noch keine Verhaltensregeln hinterlegt.</Muted>
      ) : (
        <>
          <Section title="Verhaltensregeln">
            <Card style={{ maxWidth: 720 }}>
              <Text testID="rules-text" style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
                {rules.body}
              </Text>
              <Muted>
                Fassung {rules.version} vom {fmtDay(rules.updated_at)}
              </Muted>
            </Card>
          </Section>
          {rules.contact ? (
            <Section title="Kontakt für Meldungen">
              <Text selectable style={{ fontSize: FS.md, color: t.text }}>
                {rules.contact}
              </Text>
            </Section>
          ) : null}
          {needsAcceptance ? (
            <Button
              testID="rules-accept"
              label="Gelesen und einverstanden"
              onPress={() => void acceptRules(db, me, rules.version).then(() => (router.canGoBack() ? router.back() : router.replace('/')))}
            />
          ) : (
            <Muted testID="rules-accepted">Du hast diese Fassung bestätigt.</Muted>
          )}
        </>
      )}
    </DetailScreen>
  );
}
