/**
 * Video abspielen. Im Web das `<video>` des Browsers mit seinen eigenen Knöpfen (Tastatur, Vollbild, Lautstärke); nativ
 * öffnet das System die Adresse in seinem Player, das spart ein weiteres natives Modul.
 */
import { createElement, useState } from 'react';
import { Platform, View } from 'react-native';

import { openUrl } from '../files';
import { useI18n } from '../i18n';
import { FS } from './fonts';
import { CirclePlay } from './icons';
import { Button, Text } from './kit';

export function VideoPlayer({ url, name, poster, autoPlay, onDark, testID = 'video-player' }: { url: string; name: string; poster?: string | null; autoPlay?: boolean; onDark?: boolean; testID?: string }) {
  const { t: tr } = useI18n();
  const [failed, setFailed] = useState(false);
  if (Platform.OS !== 'web')
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Button testID={testID} label={tr('attachments.video.open')} onPress={() => void openUrl(url).catch(() => setFailed(true))} />
      </View>
    );
  return (
    <View style={{ flex: 1, justifyContent: 'center' }}>
      {createElement('video', {
        'data-testid': testID,
        src: url,
        poster: poster ?? undefined,
        controls: true,
        autoPlay,
        playsInline: true,
        preload: 'metadata',
        'aria-label': name,
        onError: () => setFailed(true),
        style: { width: '100%', height: '100%', maxHeight: '100%', objectFit: 'contain', backgroundColor: '#000' },
      })}
      {failed ? (
        <Text testID="video-failed" accessibilityLiveRegion="polite" style={{ color: onDark ? '#fff' : undefined, fontSize: FS.sm, textAlign: 'center', padding: 8 }}>
          {tr('attachments.video.playFailed')}
        </Text>
      ) : null}
    </View>
  );
}

/** ▶ in der Mitte eines Standbilds; nur Zier, der Knopf darum trägt den Namen. */
export function PlayBadge({ size = 44 }: { size?: number }) {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' }}>
      <View testID="play-badge" style={{ borderRadius: size, backgroundColor: 'rgba(0,0,0,0.55)' }}>
        <CirclePlay size={size} color="#fff" strokeWidth={1.5} />
      </View>
    </View>
  );
}
