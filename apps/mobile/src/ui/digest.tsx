/** Mail-Zusammenfassung (F-NOT-01): Auswahl aus, täglich, wöchentlich; im Profil und im Onboarding. */
import { DIGEST_DEFAULT, type DigestFrequency, fmtTerms, Q_MY_SETTING, setDigest } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useCalm } from '../display';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { FS } from './fonts';
import { Text } from './kit';
import { ChoiceGrid } from './profile-kit';
import { accentText, useTheme } from './theme';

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
  const calm = useCalm();
  const { t: tr } = useI18n();
  const { digest } = useMySetting();
  const terms = useAllTerms();
  const heading = title ?? tr('profile.digest.title');
  return (
    <View testID="digest" style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
        {heading}
      </Text>
      <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{fmtTerms(tr('profile.digest.body'), terms.group, terms)}</Text>
      <ChoiceGrid<DigestFrequency>
        label={heading}
        value={digest}
        onChange={(k) => void setDigest(db, me, k)}
        options={(['daily', 'weekly', 'off'] as const).map((k) => ({ key: k, label: tr(`profile.digest.${k}`), testID: `digest-${k}` }))}
      />
      <Text testID="digest-note" style={{ fontSize: FS.sm, color: calm ? t.muted : accentText(t) }}>
        {tr(`profile.digest.note.${digest}`)}
      </Text>
    </View>
  );
}
