/**
 * QR-Code scannen: ein Scanner für alle Stellen. Der Inhalt geht nur an die Seite, die gefragt hat; er wird weder geöffnet noch
 * protokolliert. Ohne Kamera oder Berechtigung bleibt das Einfügen.
 */
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';

import { useI18n } from '../i18n';
import { useSafeAreaInsets } from './insets';
import { Button, Text } from './kit';
import { AppModal } from './modal';
import type { ScanButtonProps } from './scanner.web';
import { useTheme } from './theme';

export type { ScanButtonProps };
export const CAN_SCAN: boolean = true;
export function ScanButton<T>({ testID, read, onScan, disabled, kind = 'secondary' }: ScanButtonProps<T>) {
  const { t: tr } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button testID={testID} kind={kind} label={tr('auth.scan.open')} disabled={disabled} style={{ minHeight: 48 }} onPress={() => setOpen(true)} />
      {open ? <Scanner read={read} onClose={() => setOpen(false)} onScan={(s) => (setOpen(false), onScan(s))} /> : null}
    </>
  );
}

function Scanner<T>({ read, onScan, onClose }: Pick<ScanButtonProps<T>, 'read' | 'onScan'> & { onClose: () => void }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { t: tr } = useI18n();
  const [permission, ask] = useCameraPermissions();
  const [light, setLight] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  // Die Kamera meldet denselben Code viele Male in der Sekunde
  const last = useRef<string | null>(null);
  const done = useRef(false);
  const see = (data: string) => {
    if (done.current || data === last.current) return;
    last.current = data;
    const r = read(data);
    if ('wrong' in r) return setWrong(r.wrong);
    done.current = true;
    onScan(r.found);
  };
  return (
    <AppModal animationType="slide" onRequestClose={onClose}>
      <View testID="scanner" style={{ flex: 1, backgroundColor: t.bg, paddingTop: insets.top + 12, paddingBottom: insets.bottom + 12, paddingHorizontal: 16, gap: 12 }}>
        <Text accessibilityRole="header" style={{ fontSize: 22, fontWeight: '700', color: t.text }}>{tr('auth.scan.title')}</Text>
        {permission?.granted ? (
          <>
            <Text style={{ color: t.text, lineHeight: 22 }}>{tr('auth.scan.body')}</Text>
            <View style={{ flex: 1, minHeight: 200, borderRadius: 12, overflow: 'hidden', backgroundColor: '#000' }}>
              <CameraView style={StyleSheet.absoluteFill} facing="back" enableTorch={light} barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={(r) => see(r.data)} />
            </View>
            {wrong ? <Text testID="scan-wrong" accessibilityRole="alert" style={{ color: t.danger, lineHeight: 22 }}>{wrong}</Text> : null}
            <Button testID="scan-light" kind="secondary" label={tr(light ? 'auth.scan.lightOff' : 'auth.scan.light')} onPress={() => setLight(!light)} />
          </>
        ) : permission ? (
          <View style={{ flex: 1, gap: 12 }}>
            <Text testID="scan-permission" style={{ color: t.text, lineHeight: 22 }}>{tr(permission.canAskAgain ? 'auth.scan.ask' : 'auth.scan.denied')}</Text>
            {permission.canAskAgain ? (
              <Button testID="scan-allow" label={tr('auth.scan.allow')} onPress={() => void ask()} />
            ) : (
              <Button testID="scan-settings" label={tr('auth.scan.settings')} onPress={() => void Linking.openSettings()} />
            )}
          </View>
        ) : (
          <View style={{ flex: 1 }} />
        )}
        <Button testID="scan-cancel" kind="secondary" label={tr('common.cancel')} onPress={onClose} />
      </View>
    </AppModal>
  );
}
