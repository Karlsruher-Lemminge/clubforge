/** Rudel anlegen (F-RUD-05, nur Vereins-Admins). Kanal und Standard-Capabilities legt der Server an. */
import { createRudel, fmtTerms } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';

import { useTerms } from '../../src/clubs/branding';
import { useIsClubAdmin } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { DetailScreen, EmptyState } from '../../src/ui/kit';
import { RudelForm } from '../../src/ui/rudel-form';

export default function RudelNew() {
  const db = usePowerSync();
  const isAdmin = useIsClubAdmin();
  const g = useTerms();
  const { t: tr } = useI18n();
  const title = tr('rudel.create', { one: g.one });
  if (!isAdmin)
    return (
      <DetailScreen testID="rudel-new" title={title} back="/rudel">
        <EmptyState>{fmtTerms(tr('rudel.createOnlyAdmins'), g)}</EmptyState>
      </DetailScreen>
    );
  return (
    <DetailScreen testID="rudel-new" title={title} back="/rudel">
      <RudelForm
        full
        submitLabel={title}
        initial={{ name: '', description: '', department_id: null, icon: 'allgemein', color: '#095291', visibility: 'open' }}
        onSubmit={(v) => {
          void createRudel(db, { ...v, description: v.description || null }).then(() => router.replace('/rudel'));
        }}
        onCancel={() => router.replace('/rudel')}
      />
    </DetailScreen>
  );
}
