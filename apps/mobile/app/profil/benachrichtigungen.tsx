/** Profil › Benachrichtigungen (F-NOT-02 AK1, F-NOT-04): Matrix pro Ereignistyp und Ruhezeit. */
import {
  effectiveChannel,
  fmtTerms,
  HM,
  isCustom,
  type MatrixRow,
  type ModuleKey,
  matrixWithDefaults,
  type NotificationChannel,
  NOTIFICATION_MATRIX,
  type PrefRow,
  resetNotificationPref,
  setQuietHours,
  toggleNotificationChannel,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig, useModules } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useNotificationPrefs, useQuietHours } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { TimeField } from '../../src/ui/date-field';
import { DigestChoice } from '../../src/ui/digest';
import { FS } from '../../src/ui/fonts';
import { Button, Card, Chip, DetailScreen, Section, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const CHANNELS: NotificationChannel[] = ['push', 'mail', 'bell'];

/** Eine Zeile der Matrix: drei Schalter; abweichend vom Standard ist am Zusatz „geändert“ erkennbar. */
function MatrixLine({ rule, pref, me }: { rule: MatrixRow; pref: PrefRow | undefined; me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const custom = CHANNELS.some((id) => isCustom(pref, id));
  const toggle = (channel: NotificationChannel) => void toggleNotificationChannel(db, me, rule, channel);
  const label = fmtTerms(tr(`notify.${rule.key}`, undefined, rule.label), g, terms);
  return (
    <View testID={`pref-${rule.key}`} style={{ gap: 8, paddingVertical: 10 }}>
      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{label}</Text>
      {rule.hint ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{fmtTerms(tr(`notify.hint.${rule.key}`, undefined, rule.hint), g, terms)}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        {CHANNELS.map((id) => {
          const channel = tr(`notify.channel.${id}`);
          if (rule.forced === id) {
            // Nicht abschaltbar (Neuigkeit „Wichtig“): als Hinweis statt als Schalter
            return (
              <Text key={id} testID={`pref-${rule.key}-${id}-forced`} style={{ fontSize: FS.sm, color: t.muted }}>
                {tr('notify.alwaysLine', { label: channel })}
              </Text>
            );
          }
          return <Chip key={id} testID={`pref-${rule.key}-${id}`} label={channel} selected={effectiveChannel(rule, pref, id)} onPress={() => toggle(id)} />;
        })}
        {custom ? <Button testID={`pref-${rule.key}-reset`} kind="ghost" label={tr('notify.screen.reset')} onPress={() => void resetNotificationPref(db, me, rule.key)} /> : null}
      </View>
      {custom ? (
        <Text testID={`pref-${rule.key}-changed`} style={{ fontSize: FS.xs, color: t.muted }}>
          {tr('notify.screen.changed')}
        </Text>
      ) : null}
    </View>
  );
}

function QuietHours({ me }: { me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const { t: tr } = useI18n();
  const q = useQuietHours();
  const [start, setStart] = useState(q.start);
  const [end, setEnd] = useState(q.end);
  useEffect(() => {
    setStart(q.start);
    setEnd(q.end);
  }, [q.start, q.end]);
  const valid = HM.test(start) && HM.test(end);
  const overnight = HM.test(start) && HM.test(end) && end <= start;
  return (
    <Section title={tr('notify.screen.quietTitle')} testID="quiet-hours">
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('notify.screen.quietBody')}</Text>
      <View style={{ alignSelf: 'flex-start' }}>
        <Chip
          testID="quiet-toggle"
          label={q.enabled ? tr('notify.screen.quietOn') : tr('notify.screen.quietOff')}
          selected={q.enabled}
          onPress={() => void setQuietHours(db, me, !q.enabled, q.start, q.end)}
        />
      </View>
      {q.enabled ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' }}>
          <View style={{ width: 140 }}>
            <TimeField testID="quiet-start" label={tr('notify.screen.from')} value={start} onChange={setStart} />
          </View>
          <View style={{ width: 140 }}>
            <TimeField testID="quiet-end" label={tr('notify.screen.until')} value={end} onChange={setEnd} help={overnight ? tr('notify.screen.nextMorning') : undefined} />
          </View>
          <View style={{ paddingTop: 22 }}>
            <Button testID="quiet-save" kind="secondary" label={tr('common.save')} disabled={!valid || (start === q.start && end === q.end)} onPress={() => void setQuietHours(db, me, true, start, end)} />
          </View>
        </View>
      ) : null}
      {!valid ? (
        <Text testID="quiet-error" style={{ fontSize: FS.sm, color: t.danger }}>
          {tr('notify.screen.quietInvalid')}
        </Text>
      ) : null}
    </Section>
  );
}

/** Schlüssel sind die Gruppen-Vorlagen der Matrix, nicht die Anzeige. */
const GROUP_MODULE: Record<string, ModuleKey> = { Mitfahrt: 'rides', Umfragen: 'polls', Neuigkeiten: 'news' };
const RULE_MODULE: Record<string, ModuleKey> = { integration_notice: 'integrations' };

export default function NotificationSettings() {
  const me = useMe();
  const { t: tr } = useI18n();
  const { data: prefs } = useNotificationPrefs();
  const byType = new Map(prefs.map((p) => [p.event_type, p]));
  const g = useTerms();
  const terms = useAllTerms();
  const cfg = useClubConfig();
  const modules = useModules();
  // Standardkanäle des Vereins; Regeln ausgeschalteter Module entfallen
  const matrix = matrixWithDefaults(NOTIFICATION_MATRIX, cfg).filter((r) => {
    const m = RULE_MODULE[r.key] ?? GROUP_MODULE[r.group];
    return !m || modules[m];
  });
  const groups = [...new Set(matrix.map((r) => r.group))];
  return (
    <DetailScreen
      testID="notification-settings-page"
      title={tr('nav.notifications')}
      subtitle={tr('notify.screen.subtitle')}
      back="/profil"
    >
      <View style={{ maxWidth: 720, gap: 20 }}>
        <DigestChoice />
        <QuietHours me={me} />
        {groups.map((grp) => {
          const sample = matrix.find((r) => r.group === grp);
          const title = fmtTerms(sample ? tr(`notify.group.${sample.key}`, undefined, sample.group) : grp, g, terms);
          return (
            <Section key={grp} title={title} testID={`pref-group-${grp}`}>
              <Card>
                {matrix.filter((r) => r.group === grp).map((r) => (
                  <MatrixLine key={r.key} rule={r} pref={byType.get(r.key)} me={me} />
                ))}
              </Card>
            </Section>
          );
        })}
      </View>
    </DetailScreen>
  );
}
