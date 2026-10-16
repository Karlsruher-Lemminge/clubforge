/** Mail-Zusammenfassung (F-NOT-01): Auswahl aus, täglich, wöchentlich; im Profil und im Onboarding. */
import { DIGEST_DEFAULT, type DigestFrequency, Q_MY_SETTING, setDigest } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useMe } from '../session';
import { FS } from './fonts';
import { Chip, Section, Text } from './kit';
import { useTheme } from './theme';

const OPTIONS: { key: DigestFrequency; label: string }[] = [
  { key: 'daily', label: 'Täglich' },
  { key: 'weekly', label: 'Wöchentlich' },
  { key: 'off', label: 'Aus' },
];

/** Eigene Einstellungen aus `member_setting`; ohne Zeile die Standardwerte des Servers. */
export function useMySetting(): { digest: DigestFrequency; onboardedAt: string | null; loaded: boolean } {
  const me = useMe();
  const { data, isLoading } = useQuery<{ digest: string | null; onboarded_at: string | null }>(Q_MY_SETTING, [me]);
  const r = data[0];
  return { digest: (r?.digest as DigestFrequency | null) ?? DIGEST_DEFAULT, onboardedAt: r?.onboarded_at ?? null, loaded: !isLoading };
}

export function DigestChoice({ title = 'Mail-Zusammenfassung' }: { title?: string }) {
  const db = usePowerSync();
  const me = useMe();
  const t = useTheme();
  const { digest } = useMySetting();
  const E = useAllTerms().event;
  return (
    <Section title={title} testID="digest">
      <Text style={{ fontSize: FS.sm, color: t.muted }}>
        Deine {E.other} der nächsten 7 Tage, neue {E.other}, Neuigkeiten, Mitfahrten, offene Umfragen und ungelesene Nachrichten in einer Mail: täglich um 7 Uhr
        oder montags um 7 Uhr. Ist nichts Neues dabei, kommt keine Mail.
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {OPTIONS.map((o) => (
          <Chip key={o.key} testID={`digest-${o.key}`} label={o.label} selected={digest === o.key} onPress={() => void setDigest(db, me, o.key)} />
        ))}
      </View>
    </Section>
  );
}
