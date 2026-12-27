/** Gruppe anlegen (F-RUD-05, nur Vereins-Admins). Kanal und Standard-Capabilities legt der Server an. */
import { createRudel, fmtTerms, NO_GROUP_ICON } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { View } from 'react-native';

import { useTerms } from '../../src/clubs/branding';
import { useIsClubAdmin } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { Lock } from '../../src/ui/icons';
import { DetailScreen, EmptyState, Tag } from '../../src/ui/kit';
import { useSaveGroupImage } from '../../src/ui/group-image';
import { RudelForm } from '../../src/ui/rudel-form';
import { PALETTE } from '../../src/ui/rudel-meta';

export default function RudelNew() {
  const db = usePowerSync();
  const isAdmin = useIsClubAdmin();
  const saveImage = useSaveGroupImage();
  const g = useTerms();
  const { t: tr } = useI18n();
  const title = tr('rudel.create', { one: g.one });
  if (!isAdmin)
    return (
      <DetailScreen testID="rudel-new" title={title} back="/groups">
        <EmptyState icon={Lock} title={tr('rudel.createOnlyAdminsTitle')}>{fmtTerms(tr('rudel.createOnlyAdmins'), g)}</EmptyState>
      </DetailScreen>
    );
  return (
    <DetailScreen
      testID="rudel-new"
      title={title}
      back="/groups"
      actions={
        <View style={{ marginRight: 12 }}>
          <Tag label={tr('rudel.clubAdmin')} />
        </View>
      }
    >
      <RudelForm
        full
        submitLabel={title}
        initial={{ name: '', description: '', department_id: null, icon: NO_GROUP_ICON, color: PALETTE[0], visibility: 'open' }}
        hint={tr('rudel.createHint', { compound: g.compound })}
        onSubmit={(v, image) => {
          void createRudel(db, { ...v, description: v.description || null })
            .then((id) => saveImage(id, image, null))
            .then(() => router.replace('/groups'));
        }}
        onCancel={() => router.replace('/groups')}
      />
    </DetailScreen>
  );
}
