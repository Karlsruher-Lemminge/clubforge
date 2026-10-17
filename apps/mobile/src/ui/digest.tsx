/** Mail-Zusammenfassung (F-NOT-01): Auswahl aus, täglich, wöchentlich; im Profil und im Onboarding. */
import { DIGEST_DEFAULT, type DigestFrequency, fmtTerms, Q_MY_SETTING, setDigest } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { Chip, Section, Text } from './kit';
import { useTheme } from './theme';

/** Eigene Einstellungen aus `member_setting`; ohne Zeile die Standardwerte des Servers. */
export function useMySetting(): { digest: DigestFrequency; onboardedAt: string | null; loaded: boolean } {
  const me = useMe();
  const { data, isLoading } = useQuery<{ digest: string | null; onboarded_at: string | null }>(Q_MY_SETTING, [me]);
  const r = data[0];
  return { digest: (r?.digest as DigestFrequency | null) ?? DIGEST_DEFAULT, onboardedAt: r?.onboarded_at ?? null, loaded: !isLoading };
}

export function DigestChoice({ title }: { title?: string }) {
  const db = usePowerSync();
  const me = useMe();
  const t = useTheme();
  const { t: tr } = useI18n();
  const { digest } = useMySetting();
  const terms = useAllTerms();
  const options: { key: DigestFrequency; label: string }[] = [
    { key: 'daily', label: tr('profile.digest.daily') },
    { key: 'weekly', label: tr('profile.digest.weekly') },
    { key: 'off', label: tr('profile.digest.off') },
  ];
  return (
    <Section title={title ?? tr('profile.digest.title')} testID="digest">
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{fmtTerms(tr('profile.digest.body'), terms.group, terms)}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {options.map((o) => (
          <Chip key={o.key} testID={`digest-${o.key}`} label={o.label} selected={digest === o.key} onPress={() => void setDigest(db, me, o.key)} />
        ))}
      </View>
    </Section>
  );
}
