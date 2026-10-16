/**
 * Verwaltung › Orte (F-ADM-07, F-EVT-09): Vereinsorte für Termine und Treffpunkte von Fahrten. Löschen geht nur, wenn
 * kein Termin und keine Fahrt den Ort nutzt; sonst archivieren (bleibt an alten Terminen stehen).
 */
import { uuid7 } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { Button, Card, ConfirmButton, Group, ListRow, Section, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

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
  const t = useTheme();
  const E = useAllTerms().event;
  const a = useAdminAction();
  const { data: places } = useQuery<Place>('SELECT id, name, address, lat, lon, archived_at FROM place ORDER BY archived_at IS NOT NULL, name');
  const [draft, setDraft] = useState<Draft | null>(null);

  const valid = !!draft && !!draft.name.trim() && [draft.lat, draft.lon].every((v) => !v.trim() || Number.isFinite(num(v)));
  const save = () => {
    if (!draft) return;
    const payload = { id: draft.id, name: draft.name.trim(), address: draft.address.trim() || null, lat: num(draft.lat), lon: num(draft.lon) };
    void a.run(draft.fresh ? 'place.create' : 'place.update', payload, 'Ort gespeichert.').then((r) => r && setDraft(null));
  };
  const open = (p: Place) => setDraft({ id: p.id, name: p.name, address: p.address ?? '', lat: p.lat?.toString() ?? '', lon: p.lon?.toString() ?? '', fresh: false });

  return (
    <AdminPage testID="admin-places" title="Orte" subtitle={`Vereinsorte für ${E.other} und Fahrten`} action={a}>
      <Section>
        <Group>
          {places.map((p) => (
            <ListRow key={p.id} testID={`place-${p.id}`} title={p.name} subtitle={[p.address, p.archived_at ? 'archiviert' : null].filter(Boolean).join(' · ') || undefined} onPress={() => open(p)} />
          ))}
        </Group>
        {draft ? (
          <Card testID="place-edit">
            <TextField testID="place-name" label="Name" value={draft.name} onChangeText={(v) => setDraft({ ...draft, name: v })} maxLength={120} />
            <TextField testID="place-address" label="Adresse" value={draft.address} onChangeText={(v) => setDraft({ ...draft, address: v })} maxLength={500} />
            <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap' }}>
              <View style={{ width: 160 }}>
                <TextField label="Breite (optional)" value={draft.lat} onChangeText={(v) => setDraft({ ...draft, lat: v })} keyboardType="decimal-pad" />
              </View>
              <View style={{ width: 160 }}>
                <TextField label="Länge (optional)" value={draft.lon} onChangeText={(v) => setDraft({ ...draft, lon: v })} keyboardType="decimal-pad" />
              </View>
            </View>
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              <Button testID="place-save" label="Speichern" disabled={!valid || a.busy} onPress={save} />
              <Button kind="ghost" label="Abbrechen" onPress={() => setDraft(null)} />
              {draft.fresh ? null : (
                <>
                  <Button kind="ghost" label="Archivieren" disabled={a.busy} onPress={() => void a.run('place.archive', { id: draft.id }, 'Ort archiviert.').then((r) => r && setDraft(null))} />
                  <ConfirmButton testID="place-delete" label="Löschen" confirm="Ort endgültig löschen" disabled={a.busy} onPress={() => void a.run('place.delete', { id: draft.id }, 'Ort gelöscht.').then((r) => r && setDraft(null))} />
                </>
              )}
            </View>
          </Card>
        ) : (
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="place-add" kind="secondary" label="Ort anlegen" onPress={() => setDraft({ id: uuid7(), name: '', address: '', lat: '', lon: '', fresh: true })} />
          </View>
        )}
        <Hint>{`Archivierte Orte stehen für neue ${E.other} nicht mehr zur Auswahl.`}</Hint>
      </Section>
    </AdminPage>
  );
}
