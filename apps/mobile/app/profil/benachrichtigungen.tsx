/** Profil › Benachrichtigungen (F-NOT-02 AK1, F-NOT-04): Matrix pro Ereignistyp und Ruhezeit. */
import {
  effectiveChannel,
  HM,
  isCustom,
  type MatrixRow,
  type NotificationChannel,
  matrixWithDefaults,
  type ModuleKey,
  NOTIFICATION_MATRIX,
  type PrefRow,
  resetNotificationPref,
  setQuietHours,
  toggleNotificationChannel,
  fmtTerms,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig, useModules } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useNotificationPrefs, useQuietHours } from '../../src/data';
import { useMe } from '../../src/session';
import { TimeField } from '../../src/ui/date-field';
import { DigestChoice } from '../../src/ui/digest';
import { FS } from '../../src/ui/fonts';
import { Button, Card, Chip, DetailScreen, Section, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const CHANNELS: { id: NotificationChannel; label: string }[] = [
  { id: 'push', label: 'Push' },
  { id: 'mail', label: 'Mail' },
  { id: 'bell', label: 'Glocke' },
];

/** Eine Zeile der Matrix: drei Schalter; abweichend vom Standard ist am Zusatz „geändert“ erkennbar. */
function MatrixLine({ rule, pref, me }: { rule: MatrixRow; pref: PrefRow | undefined; me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const g = useTerms();
  const terms = useAllTerms();
  const custom = CHANNELS.some((c) => isCustom(pref, c.id));
  const toggle = (channel: NotificationChannel) => void toggleNotificationChannel(db, me, rule, channel);
  return (
    <View testID={`pref-${rule.key}`} style={{ gap: 8, paddingVertical: 10 }}>
      <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{fmtTerms(rule.label, g, terms)}</Text>
      {rule.hint ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{fmtTerms(rule.hint, g, terms)}</Text> : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        {CHANNELS.map((c) =>
          rule.forced === c.id ? (
            // Nicht abschaltbar (Neuigkeit „Wichtig“): als Hinweis statt als Schalter
            <Text key={c.id} testID={`pref-${rule.key}-${c.id}-forced`} style={{ fontSize: FS.sm, color: t.muted }}>
              {c.label}: immer
            </Text>
          ) : (
            <Chip key={c.id} testID={`pref-${rule.key}-${c.id}`} label={c.label} selected={effectiveChannel(rule, pref, c.id)} onPress={() => toggle(c.id)} />
          ),
        )}
        {custom ? <Button testID={`pref-${rule.key}-reset`} kind="ghost" label="Standard" onPress={() => void resetNotificationPref(db, me, rule.key)} /> : null}
      </View>
      {custom ? (
        <Text testID={`pref-${rule.key}-changed`} style={{ fontSize: FS.xs, color: t.muted }}>
          geändert
        </Text>
      ) : null}
    </View>
  );
}

function QuietHours({ me }: { me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const q = useQuietHours();
  const [start, setStart] = useState(q.start);
  const [end, setEnd] = useState(q.end);
  useEffect(() => {
    setStart(q.start);
    setEnd(q.end);
  }, [q.start, q.end]);
  const valid = HM.test(start) && HM.test(end);
  return (
    <Section title="Ruhezeit" testID="quiet-hours">
      <Text style={{ fontSize: FS.sm, color: t.muted }}>
        In der Ruhezeit kommt kein Push. Ausnahmen: Nachrücken von der Warteliste und eine Absage, wenn der Termin in den nächsten 12 Stunden beginnt.
      </Text>
      <View style={{ alignSelf: 'flex-start' }}>
        <Chip testID="quiet-toggle" label={q.enabled ? 'Ruhezeit an' : 'Ruhezeit aus'} selected={q.enabled} onPress={() => void setQuietHours(db, me, !q.enabled, q.start, q.end)} />
      </View>
      {q.enabled ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, alignItems: 'flex-start' }}>
          <View style={{ width: 140 }}>
            <TimeField testID="quiet-start" label="Von" value={start} onChange={setStart} />
          </View>
          <View style={{ width: 140 }}>
            <TimeField testID="quiet-end" label="Bis" value={end} onChange={setEnd} help={HM.test(start) && HM.test(end) && end <= start ? 'am nächsten Morgen' : undefined} />
          </View>
          <View style={{ paddingTop: 22 }}>
            <Button testID="quiet-save" kind="secondary" label="Speichern" disabled={!valid || (start === q.start && end === q.end)} onPress={() => void setQuietHours(db, me, true, start, end)} />
          </View>
        </View>
      ) : null}
      {!valid ? (
        <Text testID="quiet-error" style={{ fontSize: FS.sm, color: t.danger }}>
          Bitte beide Uhrzeiten wählen.
        </Text>
      ) : null}
    </Section>
  );
}

const GROUP_MODULE: Record<string, ModuleKey> = { Mitfahrt: 'rides', Umfragen: 'polls', Neuigkeiten: 'news' };
const RULE_MODULE: Record<string, ModuleKey> = { integration_notice: 'integrations' };

export default function NotificationSettings() {
  const t = useTheme();
  const me = useMe();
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
      title="Benachrichtigungen"
      subtitle="Hervorgehoben ist eingeschaltet. „Standard“ stellt die Voreinstellung wieder her. Pro Unterhaltung stellst du Alles, Nur Erwähnungen oder Stumm in der Unterhaltung ein."
      back="/profil"
    >
      <View style={{ maxWidth: 720, gap: 20 }}>
        <DigestChoice />
        <QuietHours me={me} />
        {groups.map((grp) => (
          <Section key={grp} title={fmtTerms(grp, g, terms)} testID={`pref-group-${grp}`}>
            <Card>
              {matrix.filter((r) => r.group === grp).map((r) => (
                <MatrixLine key={r.key} rule={r} pref={byType.get(r.key)} me={me} />
              ))}
            </Card>
          </Section>
        ))}
      </View>
    </DetailScreen>
  );
}
