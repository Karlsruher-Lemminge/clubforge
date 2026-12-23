/**
 * Dialoge der App zu einem Plugin: Zustimmung und Link nach außen. Sie liegen über dem Rahmen, und das Plugin beeinflusst
 * darin nur Namen und Herausgeber (vom Admin geprüft) und das Ziel des Links, das vollständig dasteht.
 */
import { consentText } from '@clubforge/core';
import type { ConsentAsk } from '@clubforge/plugin-host';
import { useState } from 'react';
import { Linking, View } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from '../ui/fonts';
import { SwitchRow, Text } from '../ui/kit';
import { useTheme } from '../ui/theme';
import { AskDialog, type AskDialogProps } from './ask-dialog';
import { useConsentTerms } from './data';

type Asking = AskDialogProps['plugin'];

export function ConsentDialog({ plugin, ask, onAnswer, onStolen }: { plugin: Asking; ask: ConsentAsk; onStolen: () => void; onAnswer: (extra: string[] | null) => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const terms = useConsentTerms();
  const [extra, setExtra] = useState<string[]>([]);
  const body = { fontSize: FS.md, lineHeight: 22, color: t.text };
  return (
    <AskDialog
      testID="plugin-consent"
      title={tr('plugins.consent.title', { name: plugin.name })}
      plugin={plugin}
      onStolen={onStolen}
      confirm={{ testID: 'plugin-consent-allow', label: tr('plugins.consent.allow'), onPress: () => onAnswer(extra) }}
      cancel={{ testID: 'plugin-consent-deny', label: tr('plugins.consent.deny'), onPress: () => onAnswer(null) }}
    >
      <Text style={body}>{tr('plugins.consent.intro')}</Text>
      <View style={{ gap: 6 }}>
        {ask.required.map((s) => (
          <Text key={s} testID={`plugin-consent-${s}`} style={body}>
            • {consentText(s, locale, terms)}
          </Text>
        ))}
      </View>
      {ask.optional.length ? (
        <View style={{ gap: 4, borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 12 }}>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('plugins.consent.optional')}</Text>
          {ask.optional.map((s) => (
            <SwitchRow
              key={s}
              testID={`plugin-consent-${s}`}
              label={consentText(s, locale, terms)}
              help={tr('plugins.background')}
              value={extra.includes(s)}
              onChange={(on) => setExtra((now) => (on ? [...now, s] : now.filter((x) => x !== s)))}
            />
          ))}
        </View>
      ) : null}
      <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{tr('plugins.consent.revocable')}</Text>
    </AskDialog>
  );
}

export function ExternalDialog({ plugin, url, onAnswer, onStolen }: { plugin: Asking; url: string; onStolen: () => void; onAnswer: (opened: boolean) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <AskDialog
      testID="plugin-external"
      title={tr('plugins.external.title')}
      plugin={plugin}
      onStolen={onStolen}
      // Öffnen im Tippen selbst, sonst hält der Browser es für ein Pop-up
      confirm={{ testID: 'plugin-external-open', label: tr('plugins.external.open'), onPress: () => (void Linking.openURL(url), onAnswer(true)) }}
      cancel={{ testID: 'plugin-external-cancel', label: tr('common.cancel'), onPress: () => onAnswer(false) }}
    >
      <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>{tr('plugins.external.intro', { name: plugin.name })}</Text>
      <Text testID="plugin-external-url" selectable style={{ fontSize: FS.md, lineHeight: 22, fontWeight: '700', color: t.text }}>
        {url}
      </Text>
      <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{tr('plugins.external.warn')}</Text>
    </AskDialog>
  );
}
