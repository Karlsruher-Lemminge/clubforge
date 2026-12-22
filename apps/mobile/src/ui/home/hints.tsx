/** Hinweise ganz oben auf „Heute“: was nicht warten kann, dazu einmalig, wo Kalender, Gruppen und Mitglieder stehen. */
import { dateLocale, dismissBanner, dismissHint, fmtDay, fmtTime, HOME_NAV_HINT } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useAllTerms, useModule } from '../../club-config';
import { useTerms } from '../../clubs/branding';
import { type UpcomingRow, useDismissed, useDismissedHints } from '../../data';
import { useCalm } from '../../display';
import { useI18n } from '../../i18n';
import type { NewsRow } from '../../news';
import { useMe } from '../../session';
import { pressed } from '../calendar/parts';
import { FS } from '../fonts';
import { X } from '../icons';
import { Button, IconButton, StatusPill, Text } from '../kit';
import { useWidthClass } from '../layout';
import { RulesPrompt } from '../report';
import { RADIUS, useTheme } from '../theme';
import { newsHintKey } from './news';

/** Zeile mit Marke in Signalfarbe; rechts optional „ausblenden“. */
function AlertRow({ testID, label, text, onPress, dismiss }: { testID: string; label: string; text: string; onPress: () => void; dismiss?: ReactNode }) {
  const t = useTheme();
  const calm = useCalm();
  return (
    <View style={[styles.alert, calm ? { borderBottomWidth: 1, borderColor: t.divider } : { borderWidth: 1, borderRadius: RADIUS, borderColor: t.signal, backgroundColor: t.surface, paddingLeft: 12 }]}>
      <Pressable testID={testID} accessibilityRole="button" onPress={onPress} style={(s) => [styles.alertBody, ...pressed(t)(s as never)]}>
        <StatusPill label={label} color={t.signal} />
        <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 160, fontSize: FS.md, fontWeight: '700', color: t.text }}>{text}</Text>
      </Pressable>
      {dismiss}
    </View>
  );
}

export function HomeHints({ cancelled, lead }: { cancelled: UpcomingRow[]; lead: NewsRow | undefined }) {
  const db = usePowerSync();
  const { t: tr, locale } = useI18n();
  const loc = dateLocale(locale);
  return (
    <>
      <RulesPrompt />
      {cancelled.map((o) => (
        <AlertRow
          key={o.id}
          testID={`home-cancelled-${o.id}`}
          label={tr('home.cancelled.label')}
          text={tr('home.cancelled.text', { title: o.title, when: `${fmtDay(o.start_at, loc)}, ${fmtTime(o.start_at, loc)}` })}
          onPress={() => router.push(`/termin/${o.id}`)}
        />
      ))}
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
    </>
  );
}

/** Wo jetzt was steht (Entwurf § 9): je Person einmal, auf allen Geräten weg. */
function NavHint() {
  const t = useTheme();
  const calm = useCalm();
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
    <View testID="home-nav-hint" accessibilityRole="summary" style={[styles.intro, calm ? { paddingHorizontal: 0 } : { backgroundColor: t.surface2, borderRadius: RADIUS }]}>
      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('home.intro.title')}</Text>
      <Text style={{ fontSize: FS.md - 1, lineHeight: 21, color: t.text }}>{tr(`home.intro.${key}`, { groups: g.other, members: M.other })}</Text>
      <View style={{ flexDirection: 'row' }}>
        <Button testID="home-nav-hint-dismiss" kind="secondary" label={tr('home.intro.dismiss')} onPress={dismiss} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  alert: { flexDirection: 'row', alignItems: 'center', minHeight: 52 },
  alertBody: { flex: 1, minWidth: 0, minHeight: 48, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4, paddingVertical: 8, paddingRight: 8 },
  intro: { padding: 14, gap: 8 },
});
