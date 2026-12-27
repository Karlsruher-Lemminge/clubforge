/**
 * Was in der Einführung offen blieb: Bild oder Benachrichtigungen. Je Person bis zum Wegtippen, auf allen Geräten; wer die
 * Einführung zu Ende geht, sieht den Hinweis nicht (`app/willkommen.tsx`). Nie zugleich mit einem anderen Hinweis.
 */
import { dismissBanner, dismissHint, HOME_NAV_HINT, RECEIPTS_HINT, SETUP_HINT } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';

import { useAttachmentsEnabled, useMemberPhoto } from '../../attachment-context';
import { useDismissed, useDismissedHints } from '../../data';
import { canPickFiles } from '../../files';
import { useI18n } from '../../i18n';
import { notificationPermission, pushSupport } from '../../push';
import { useReceiptsAvailable } from '../../receipts';
import { useMe } from '../../session';
import { User, X } from '../icons';
import { Group, IconButton, ListRow } from '../kit';

export function SetupHint() {
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const photo = useMemberPhoto(me);
  const photos = useAttachmentsEnabled() && canPickFiles;
  const receipts = useReceiptsAvailable();
  const hints = useDismissedHints();
  const local = useDismissed();
  const seen = (k: string) => hints.has(k) || local.has(k);
  const noPhoto = photos && !photo;
  const noPush = pushSupport() === 'ok' && notificationPermission() !== 'granted';
  if ((!noPhoto && !noPush) || !seen(HOME_NAV_HINT) || (receipts && !seen(RECEIPTS_HINT)) || seen(SETUP_HINT)) return null;
  const what = noPhoto && noPush ? 'both' : noPhoto ? 'photo' : 'push';
  return (
    <Group testID="home-setup">
      <ListRow
        testID="home-setup-open"
        icon={User}
        title={tr(what === 'both' ? 'home.setup.two' : 'home.setup.one')}
        subtitle={tr(`home.setup.${what}`)}
        chevron={false}
        onPress={() => router.push('/willkommen' as never)}
        trailing={<IconButton testID="home-setup-dismiss" icon={X} size={18} label={tr('home.setup.dismiss')} onPress={() => void dismissBanner(db, SETUP_HINT).then(() => dismissHint(db, me, SETUP_HINT))} />}
      />
    </Group>
  );
}
