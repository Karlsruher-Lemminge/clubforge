/** Rudel anlegen (F-RUD-05, nur Vereins-Admins). Kanal und Standard-Capabilities legt der Server an. */
import { createRudel } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';

import { useIsClubAdmin } from '../../src/data';
import { Empty, Screen, Title } from '../../src/ui/kit';
import { RudelForm } from '../../src/ui/rudel-form';

export default function RudelNew() {
  const db = usePowerSync();
  const isAdmin = useIsClubAdmin();
  if (!isAdmin)
    return (
      <Screen testID="rudel-new">
        <Empty>Rudel legen nur Vereins-Admins an.</Empty>
      </Screen>
    );
  return (
    <Screen testID="rudel-new">
      <Title>Rudel anlegen</Title>
      <RudelForm
        full
        submitLabel="Rudel anlegen"
        initial={{ name: '', description: '', department_id: null, icon: 'allgemein', color: '#095291', visibility: 'open' }}
        onSubmit={(v) => {
          void createRudel(db, { ...v, description: v.description || null }).then(() => router.replace('/rudel'));
        }}
        onCancel={() => router.replace('/rudel')}
      />
    </Screen>
  );
}
