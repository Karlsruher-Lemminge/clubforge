/** Profil › Benachrichtigungen (F-NOT-02 AK1, F-NOT-04): Matrix pro Ereignistyp und Ruhezeit. */
import {
  effectiveChannel,
  HM,
  isCustom,
  type MatrixRow,
  type NotificationChannel,
  NOTIFICATION_MATRIX,
  type PrefRow,
  resetNotificationPref,
  setQuietHours,
  toggleNotificationChannel,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';

import { useNotificationPrefs, useQuietHours } from '../../src/data';
import { useMe } from '../../src/session';
import { Body, Button, Card, Muted, Row, Screen, Title } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const CHANNELS: { id: NotificationChannel; label: string }[] = [
  { id: 'push', label: 'Push' },
  { id: 'mail', label: 'Mail' },
  { id: 'bell', label: 'Glocke' },
];

/** Eine Zeile der Matrix: drei Schalter; abweichend vom Standard ist am Zusatz „geändert“ erkennbar. */
function MatrixLine({ rule, pref, me }: { rule: MatrixRow; pref: PrefRow | undefined; me: string }) {
  const db = usePowerSync();
  const custom = CHANNELS.some((c) => isCustom(pref, c.id));
  const toggle = (channel: NotificationChannel) => void toggleNotificationChannel(db, me, rule, channel);
  return (
    <View testID={`pref-${rule.key}`} style={{ gap: 6, paddingVertical: 6 }}>
      <Body>{rule.label}</Body>
      {rule.hint ? <Muted style={{ fontSize: 12 }}>{rule.hint}</Muted> : null}
      <Row style={{ flexWrap: 'wrap' }}>
        {CHANNELS.map((c) => (
          <Button
            key={c.id}
            testID={`pref-${rule.key}-${c.id}`}
            kind="toggle"
            label={c.label}
            active={effectiveChannel(rule, pref, c.id)}
            onPress={() => toggle(c.id)}
          />
        ))}
        {custom ? (
          <Button
            testID={`pref-${rule.key}-reset`}
            kind="secondary"
            label="Standard"
            onPress={() => void resetNotificationPref(db, me, rule.key)}
          />
        ) : null}
      </Row>
      {custom ? <Muted testID={`pref-${rule.key}-changed`} style={{ fontSize: 12 }}>geändert</Muted> : null}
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
  const input = { borderWidth: 1, borderColor: t.border, borderRadius: 8, padding: 8, width: 90, color: t.text, backgroundColor: t.surface } as const;
  return (
    <Card testID="quiet-hours">
      <Body style={{ fontWeight: '700' }}>Ruhezeit</Body>
      <Muted>In der Ruhezeit kommt kein Push. Ausnahmen: Nachrücken von der Warteliste und eine Absage, wenn der Termin in den nächsten 12 Stunden beginnt.</Muted>
      <Row style={{ flexWrap: 'wrap' }}>
        <Button
          testID="quiet-toggle"
          kind="toggle"
          label={q.enabled ? 'Ruhezeit an' : 'Ruhezeit aus'}
          active={q.enabled}
          onPress={() => void setQuietHours(db, me, !q.enabled, q.start, q.end)}
        />
      </Row>
      {q.enabled ? (
        <Row style={{ flexWrap: 'wrap' }}>
          <Muted>von</Muted>
          <TextInput testID="quiet-start" value={start} onChangeText={setStart} placeholder="22:00" placeholderTextColor={t.muted} style={input} />
          <Muted>bis</Muted>
          <TextInput testID="quiet-end" value={end} onChangeText={setEnd} placeholder="07:00" placeholderTextColor={t.muted} style={input} />
          <Button
            testID="quiet-save"
            label="Speichern"
            disabled={!valid || (start === q.start && end === q.end)}
            onPress={() => void setQuietHours(db, me, true, start, end)}
          />
        </Row>
      ) : null}
      {!valid ? <Muted testID="quiet-error">Bitte Uhrzeiten als HH:MM angeben, z. B. 22:00.</Muted> : null}
    </Card>
  );
}

export default function NotificationSettings() {
  const me = useMe();
  const { data: prefs } = useNotificationPrefs();
  const byType = new Map(prefs.map((p) => [p.event_type, p]));
  const groups = [...new Set(NOTIFICATION_MATRIX.map((r) => r.group))];
  return (
    <Screen testID="notification-settings-page">
      <Row>
        <Button kind="secondary" label="‹ Profil" onPress={() => (router.canGoBack() ? router.back() : router.replace('/profil'))} />
      </Row>
      <Title>Benachrichtigungen</Title>
      <Muted>
        Eingeschaltet ist, was hervorgehoben ist. Die Voreinstellung gilt, bis du etwas änderst; „Standard“ stellt sie wieder her. Pro Unterhaltung
        (Alles, Nur Erwähnungen, Stumm) stellst du es in der Unterhaltung ein.
      </Muted>
      <QuietHours me={me} />
      {groups.map((g) => (
        <Card key={g} testID={`pref-group-${g}`}>
          <Body style={{ fontWeight: '700' }}>{g}</Body>
          {NOTIFICATION_MATRIX.filter((r) => r.group === g).map((r) => (
            <MatrixLine key={r.key} rule={r} pref={byType.get(r.key)} me={me} />
          ))}
        </Card>
      ))}
    </Screen>
  );
}
