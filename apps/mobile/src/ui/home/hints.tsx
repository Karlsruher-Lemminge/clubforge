/** Hinweise ganz oben auf „Heute“: was nicht warten kann, dazu einmalig, wo Kalender, Gruppen und Mitglieder stehen. */
import { dismissBanner, dismissHint, fmtDuration, HOME_NAV_HINT, minutesLeft, RECEIPTS_HINT } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAllTerms, useModule } from '../../club-config';
import { useTerms } from '../../clubs/branding';
import { useDismissed, useDismissedHints, useNowIso } from '../../data';
import { useI18n } from '../../i18n';
import { useSharing } from '../../live-location';
import type { NewsRow } from '../../news';
import { useReceiptsAvailable } from '../../receipts';
import { useMe } from '../../session';
import { pressed } from '../calendar/parts';
import { FS } from '../fonts';
import { X } from '../icons';
import { Button, CONTROL_TEXT_MAX, IconButton, StatusPill, Text, useTextScale } from '../kit';
import { useWidthClass } from '../layout';
import { RulesPrompt } from '../report';
import { CARD_RADIUS, useTheme } from '../theme';
import { newsHintKey } from './news';
import { SetupHint } from './setup-hint';

/** Zeile mit Marke in Signalfarbe; rechts optional „ausblenden“. */
function AlertRow({ testID, label, text, onPress, dismiss }: { testID: string; label: string; text: string; onPress: () => void; dismiss?: ReactNode }) {
  const t = useTheme();
  const stack = useTextScale() >= 1.5;
  return (
    <View style={[styles.alert, { borderWidth: 1, borderRadius: CARD_RADIUS, borderColor: t.signal, backgroundColor: t.surface, paddingLeft: 12 }]}>
      <Pressable testID={testID} accessibilityRole="button" onPress={onPress} style={(s) => [styles.alertBody, stack && { flexDirection: 'column', flexWrap: 'nowrap', alignItems: 'flex-start' }, ...pressed(t)(s as never)]}>
        <StatusPill label={label} color={t.signal} />
        <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ flexGrow: 1, flexShrink: 1, flexBasis: stack ? 'auto' : 160, fontSize: FS.md, fontWeight: '700', color: t.text }}>{text}</Text>
      </Pressable>
      {dismiss}
    </View>
  );
}

export function HomeHints({ lead }: { lead: NewsRow | undefined }) {
  const db = usePowerSync();
  const { t: tr } = useI18n();
  return (
    <>
      <RulesPrompt />
      <LiveHint />
      {lead ? (
        <AlertRow
          testID={`news-${lead.id}`}
          label={tr('news.important')}
          text={lead.title}
          onPress={() => router.push(`/neuigkeiten/${lead.id}`)}
          dismiss={<IconButton testID="news-lead-dismiss" icon={X} size={18} label={tr('home.news.dismiss', { title: lead.title })} onPress={() => void dismissBanner(db, newsHintKey(lead.id))} />}
        />
      ) : null}
      <NavHint />
      <ReceiptsHint />
      <SetupHint />
    </>
  );
}

/** Ein Tag ist lang: Wer den Chat nicht mehr öffnet, soll trotzdem wissen, dass dieses Gerät noch teilt. */
function LiveHint() {
  const { t: tr, locale } = useI18n();
  const now = Date.parse(useNowIso(30_000));
  const live = useSharing();
  if (!live) return null;
  const time = fmtDuration(minutesLeft(live.end, now), locale);
  return <AlertRow testID="home-live" label={tr('home.live.label')} text={tr(live.count > 1 ? 'home.live.many' : 'home.live.one', { time, count: live.count })} onPress={() => router.push(`/chats/${live.chat}`)} />;
}

/** Wo jetzt was steht (Entwurf § 9): je Person einmal, auf allen Geräten weg. */
function NavHint() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const g = useTerms();
  const M = useAllTerms().member;
  const members = useModule('directory');
  const side = useWidthClass() === 'desktop';
  const hints = useDismissedHints();
  // Auch lokal merken: Ein älterer Server kennt den Schlüssel nicht und nimmt ihn beim nächsten Sync wieder zurück
  const local = useDismissed();
  if (hints.has(HOME_NAV_HINT) || local.has(HOME_NAV_HINT)) return null;
  const dismiss = () => void dismissBanner(db, HOME_NAV_HINT).then(() => dismissHint(db, me, HOME_NAV_HINT));
  const key = side ? (members ? 'side' : 'sideNoMembers') : members ? 'phone' : 'phoneNoMembers';
  return (
    <View testID="home-nav-hint" accessibilityRole="summary" style={[styles.intro, { backgroundColor: t.surface2, borderRadius: CARD_RADIUS }]}>
      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('home.intro.title')}</Text>
      <Text style={{ fontSize: FS.md - 1, lineHeight: 21, color: t.text }}>{tr(`home.intro.${key}`, { groups: g.other, members: M.other })}</Text>
      <View style={{ flexDirection: 'row' }}>
        <Button testID="home-nav-hint-dismiss" kind="secondary" label={tr('home.intro.dismiss')} onPress={dismiss} />
      </View>
    </View>
  );
}

/** Lesebestätigung ist an, ohne dass jemand sie gewählt hat: einmal sagen, wo der Schalter ist. Nie zwei Hinweise zugleich. */
function ReceiptsHint() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const available = useReceiptsAvailable();
  const hints = useDismissedHints();
  const local = useDismissed();
  const seen = (k: string) => hints.has(k) || local.has(k);
  if (!available || !seen(HOME_NAV_HINT) || seen(RECEIPTS_HINT)) return null;
  const dismiss = () => void dismissBanner(db, RECEIPTS_HINT).then(() => dismissHint(db, me, RECEIPTS_HINT));
  return (
    <View testID="receipts-hint" accessibilityRole="summary" style={[styles.intro, { backgroundColor: t.surface2, borderRadius: CARD_RADIUS }]}>
      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('home.receipts.title')}</Text>
      <Text style={{ fontSize: FS.md - 1, lineHeight: 21, color: t.text }}>{tr('home.receipts.text')}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button
          testID="receipts-hint-open"
          kind="secondary"
          label={tr('home.receipts.open')}
          onPress={() => {
            dismiss();
            router.push('/profil');
          }}
        />
        <Button testID="receipts-hint-dismiss" kind="ghost" label={tr('home.intro.dismiss')} onPress={dismiss} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  alert: { flexDirection: 'row', alignItems: 'center', minHeight: 52 },
  alertBody: { flex: 1, minWidth: 0, minHeight: 48, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4, paddingVertical: 8, paddingRight: 8 },
  intro: { padding: 14, gap: 8 },
});
