/**
 * Verwaltung › Orte (F-ADM-07, F-EVT-09): Vereinsorte für Termine und Treffpunkte von Fahrten. Löschen geht nur, wenn
 * kein Termin und keine Fahrt den Ort nutzt; sonst archivieren (bleibt an alten Terminen stehen).
 */
import { uuid7 } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { Button, Card, ConfirmButton, Group, ListRow, Section, TextField } from '../../src/ui/kit';

interface Place {
  id: string;
  name: string;
  address: string | null;
  lat: number | null;
  lon: number | null;
  archived_at: string | null;
}
type Draft = { id: string; name: string; address: string; lat: string; lon: string; fresh: boolean };

const num = (s: string) => (s.trim() ? Number(s.replace(',', '.')) : null);

export default function AdminPlaces() {
  const { t: tr } = useI18n();
  const E = useAllTerms().event;
  const a = useAdminAction();
  const { data: places } = useQuery<Place>('SELECT id, name, address, lat, lon, archived_at FROM place ORDER BY archived_at IS NOT NULL, name');
  const [draft, setDraft] = useState<Draft | null>(null);

  const valid = !!draft && !!draft.name.trim() && [draft.lat, draft.lon].every((v) => !v.trim() || Number.isFinite(num(v)));
  const save = () => {
    if (!draft) return;
    const payload = { id: draft.id, name: draft.name.trim(), address: draft.address.trim() || null, lat: num(draft.lat), lon: num(draft.lon) };
    void a.run(draft.fresh ? 'place.create' : 'place.update', payload, tr('admin.places.saved')).then((r) => r && setDraft(null));
  };
  const open = (p: Place) => setDraft({ id: p.id, name: p.name, address: p.address ?? '', lat: p.lat?.toString() ?? '', lon: p.lon?.toString() ?? '', fresh: false });

  return (
    <AdminPage testID="admin-places" title={tr('admin.home.places')} subtitle={tr('admin.home.placesSub', { events: E.other })} action={a}>
      <Section>
        <Group>
          {places.map((p) => (
            <ListRow key={p.id} testID={`place-${p.id}`} title={p.name} subtitle={[p.address, p.archived_at ? tr('admin.archived') : null].filter(Boolean).join(' · ') || undefined} onPress={() => open(p)} />
          ))}
        </Group>
        {draft ? (
          <Card testID="place-edit">
            <TextField testID="place-name" label={tr('admin.name')} value={draft.name} onChangeText={(v) => setDraft({ ...draft, name: v })} maxLength={120} />
            <TextField testID="place-address" label={tr('admin.address')} value={draft.address} onChangeText={(v) => setDraft({ ...draft, address: v })} maxLength={500} />
            <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap' }}>
              <View style={{ width: 160 }}>
                <TextField label={tr('admin.places.lat')} value={draft.lat} onChangeText={(v) => setDraft({ ...draft, lat: v })} keyboardType="decimal-pad" />
              </View>
              <View style={{ width: 160 }}>
                <TextField label={tr('admin.places.lon')} value={draft.lon} onChangeText={(v) => setDraft({ ...draft, lon: v })} keyboardType="decimal-pad" />
              </View>
            </View>
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              <Button testID="place-save" label={tr('common.save')} disabled={!valid || a.busy} onPress={save} />
              <Button kind="ghost" label={tr('common.cancel')} onPress={() => setDraft(null)} />
              {draft.fresh ? null : (
                <>
                  <Button kind="ghost" label={tr('admin.places.archive')} disabled={a.busy} onPress={() => void a.run('place.archive', { id: draft.id }, tr('admin.places.archivedDone')).then((r) => r && setDraft(null))} />
                  <ConfirmButton testID="place-delete" label={tr('common.delete')} confirm={tr('admin.places.deleteConfirm')} disabled={a.busy} onPress={() => void a.run('place.delete', { id: draft.id }, tr('admin.places.deleted')).then((r) => r && setDraft(null))} />
                </>
              )}
            </View>
          </Card>
        ) : (
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="place-add" kind="secondary" label={tr('admin.places.add')} onPress={() => setDraft({ id: uuid7(), name: '', address: '', lat: '', lon: '', fresh: true })} />
          </View>
        )}
        <Hint>{tr('admin.places.hint', { events: E.other })}</Hint>
      </Section>
    </AdminPage>
  );
}
