/** Mein Profil › Nachweis deiner Freigaben (F-MEM-03): jede Änderung einer Freigabe mit Zeitpunkt. */
import { dateLocale, fmtWhen, ownFieldsOf } from '@clubforge/core';
import { View } from 'react-native';

import { fieldLabel, visibilityLabel } from './edit';
import { useClubConfig } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useMyConsentLog } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { FS } from '../../src/ui/fonts';
import { DetailScreen, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

export default function Consents() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const own = ownFieldsOf(useClubConfig());
  const log = useMyConsentLog();
  const dl = dateLocale(locale);
  return (
    <DetailScreen testID="consents" title={tr('profile.edit.consent')} back="/profile/edit">
      <View testID="consent-log" style={{ gap: 6 }}>
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.edit.consentHint')}</Text>
        {log.data.length === 0 ? <Text testID="consent-empty" style={{ fontSize: FS.md - 1, color: t.muted }}>{tr('profile.edit.consentEmpty')}</Text> : null}
        {log.data.map((e) => (
          <View key={e.id} testID="consent-entry" style={{ paddingVertical: 4 }}>
            <Text style={{ fontSize: FS.sm, color: t.text }}>
              {`${fieldLabel(tr, e.field, own)}: ${visibilityLabel(tr, e.old_visibility, g)} → ${visibilityLabel(tr, e.new_visibility, g)}`}
            </Text>
            <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{fmtWhen(e.at, dl)}</Text>
          </View>
        ))}
      </View>
    </DetailScreen>
  );
}
