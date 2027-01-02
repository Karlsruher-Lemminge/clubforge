/**
 * Verwaltung › Mitglieder › QR-Code zum Verbinden, in Vereinen mit Server. Der Code ist nur die öffentliche Adresse: Im Browser öffnet
 * sie die Anmeldung, in der App „Verein verbinden“ mit Vorschau. Wer hineindarf, entscheidet weiter der Server.
 */
import { clubUrl, qrPage } from '@clubforge/core';
import { useState } from 'react';
import { Platform, Share, View } from 'react-native';

import { copyToClipboard } from '../../src/clipboard';
import { useI18n } from '../../src/i18n';
import { useOwnOrigin } from '../../src/own-origin';
import { CAN_PRINT, printHtml } from '../../src/print';
import { useSession } from '../../src/session';
import { AdminPage, Hint, Warning } from '../../src/ui/admin';
import { Button, Text } from '../../src/ui/kit';
import { QrCode } from '../../src/ui/qr';
import { useTheme } from '../../src/ui/theme';

const CAN_SHARE = Platform.OS !== 'web' || (typeof navigator !== 'undefined' && 'share' in navigator);

export default function ClubCodePage() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { club } = useSession();
  const origin = useOwnOrigin();
  const url = origin ? `${origin}/` : clubUrl(club.host);
  const name = club.manifest?.club.name ?? '';
  const [copied, setCopied] = useState<'copy' | 'copied' | 'copyFailed'>('copy');
  const [failed, setFailed] = useState(false);
  const p = (key: string, vars?: Record<string, string>) => tr(`admin.clubCode.${key}`, vars);
  const print = () =>
    void printHtml(qrPage({ lang: locale, title: name, purpose: p('paperPurpose'), facts: [p('who')], notes: [p('how')], code: url, text: url, textLabel: p('paperText') })).then(
      () => setFailed(false),
      () => setFailed(true),
    );
  return (
    <AdminPage testID="club-code" title={p('title')} subtitle={p('sub')} back="/admin/members">
      <View style={{ gap: 14, maxWidth: 560 }}>
        <Hint>{p('body')}</Hint>
        <Text style={{ color: t.text, lineHeight: 22 }}>{p('who')}</Text>
        <QrCode testID="club-code-qr" content={url} label={p('qr', { url })} size={280} />
        <Text testID="club-code-url" selectable style={{ color: t.text, fontWeight: '700', textAlign: 'center' }}>{url}</Text>
        <Hint>{p('how')}</Hint>
        {CAN_PRINT ? <Button testID="club-code-print" label={p('print')} onPress={print} /> : null}
        {failed ? <Warning>{p('printFailed')}</Warning> : null}
        <Button testID="club-code-copy" kind="secondary" label={p(copied)} onPress={() => void copyToClipboard(url).then(() => setCopied('copied'), () => setCopied('copyFailed'))} />
        {CAN_SHARE ? <Button testID="club-code-share" kind="secondary" label={p('share')} onPress={() => void Share.share({ message: p('message', { club: name, url }) }).catch(() => undefined)} /> : null}
      </View>
    </AdminPage>
  );
}
