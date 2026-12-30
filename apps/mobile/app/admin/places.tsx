/**
 * Verwaltung › Orte (F-ADM-07, F-EVT-09): Vereinsorte für Termine und Treffpunkte von Fahrten. Löschen geht nur, wenn
 * kein Termin und keine Fahrt den Ort nutzt; sonst archivieren (bleibt an alten Terminen stehen).
 */
import { draftChanged, uuid7 } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { ClosablePanel, Topic } from '../../src/ui/admin-forms';
import { leave, useLeaveGuard } from '../../src/ui/back';
import { MapPin, Plus } from '../../src/ui/icons';
import { Button, ConfirmButton, EmptyState, Group, Segmented, Skeleton, TextField } from '../../src/ui/kit';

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
  const { data: places, isLoading } = useQuery<Place>('SELECT id, name, address, lat, lon, archived_at FROM place ORDER BY archived_at IS NOT NULL, name');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [stored, setStored] = useState<Draft | null>(null);
  const begin = (d: Draft | null) => (setDraft(d), setStored(d));
  useLeaveGuard(!!draft && draftChanged(stored, draft));

  const valid = !!draft && !!draft.name.trim() && [draft.lat, draft.lon].every((v) => !v.trim() || Number.isFinite(num(v)));
  const save = () => {
    if (!draft) return;
    const payload = { id: draft.id, name: draft.name.trim(), address: draft.address.trim() || null, lat: num(draft.lat), lon: num(draft.lon) };
    void a.run(draft.fresh ? 'place.create' : 'place.update', payload, tr('admin.places.saved')).then((r) => r && setDraft(null));
  };
  const open = (p: Place) => begin({ id: p.id, name: p.name, address: p.address ?? '', lat: p.lat?.toString() ?? '', lon: p.lon?.toString() ?? '', fresh: false });

  const [filter, setFilter] = useState<'active' | 'archived' | 'all'>('active');
  const shown = places.filter((p) => filter === 'all' || (filter === 'archived') === !!p.archived_at);
  const geo = (p: Place) => p.lat != null && p.lon != null;

  const editor = (d: Draft) => (
    <View testID="place-edit" style={{ gap: 12 }}>
      <TextField testID="place-name" label={tr('admin.name')} value={d.name} onChangeText={(v) => setDraft({ ...d, name: v })} maxLength={120} />
      <TextField testID="place-address" label={tr('admin.address')} value={d.address} onChangeText={(v) => setDraft({ ...d, address: v })} maxLength={500} />
      <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap' }}>
        <View style={{ flexGrow: 1, flexBasis: 120 }}>
          <TextField testID="place-lat" label={tr('admin.places.lat')} value={d.lat} onChangeText={(v) => setDraft({ ...d, lat: v })} keyboardType="decimal-pad" />
        </View>
        <View style={{ flexGrow: 1, flexBasis: 120 }}>
          <TextField testID="place-lon" label={tr('admin.places.lon')} value={d.lon} onChangeText={(v) => setDraft({ ...d, lon: v })} keyboardType="decimal-pad" />
        </View>
      </View>
      <Hint>{tr('admin.places.coordsHint')}</Hint>
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        <Button testID="place-save" label={tr('common.save')} disabled={!valid || a.busy} onPress={save} />
        {d.fresh ? null : (
          <>
            {places.find((p) => p.id === d.id)?.archived_at ? (
              <Button testID="place-unarchive" kind="secondary" label={tr('admin.places.unarchive')} disabled={a.busy} onPress={() => void a.run('place.unarchive', { id: d.id }, tr('admin.places.unarchived')).then((r) => r && setDraft(null))} />
            ) : (
              <Button testID="place-archive" kind="secondary" label={tr('admin.places.archive')} disabled={a.busy} onPress={() => void a.run('place.archive', { id: d.id }, tr('admin.places.archivedDone')).then((r) => r && setDraft(null))} />
            )}
            <ConfirmButton testID="place-delete" label={tr('common.delete')} confirm={tr('admin.places.deleteConfirm')} disabled={a.busy} onPress={() => void a.run('place.delete', { id: d.id }, tr('admin.places.deleted')).then((r) => r && setDraft(null))} />
          </>
        )}
      </View>
    </View>
  );

  return (
    <AdminPage testID="admin-places" title={tr('admin.home.places')} subtitle={tr('admin.home.placesSub', { events: E.other })} action={a}>
      <View style={{ gap: 14 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
          <Segmented
            value={filter}
            onChange={(k) => leave(() => (setDraft(null), setFilter(k)))}
            options={[
              { key: 'active', label: tr('admin.places.filterActive'), testID: 'places-filter-active' },
              { key: 'archived', label: tr('admin.places.filterArchived'), testID: 'places-filter-archived' },
              { key: 'all', label: tr('admin.places.filterAll'), testID: 'places-filter-all' },
            ]}
          />
          {draft ? null : <Button testID="place-add" label={tr('admin.places.add')} icon={Plus} onPress={() => begin({ id: uuid7(), name: '', address: '', lat: '', lon: '', fresh: true })} />}
        </View>
        {draft?.fresh ? (
          <ClosablePanel title={tr('admin.places.newTitle')} onClose={() => leave(() => setDraft(null))}>
            {editor(draft)}
          </ClosablePanel>
        ) : null}
        {shown.length ? (
          <Group>
            {shown.map((p) => (
              <Topic
                key={p.id}
                toggleID={`place-${p.id}`}
                title={p.name}
                sub={[p.archived_at && filter === 'all' ? tr('admin.archived') : null, p.address || tr('admin.places.noAddress'), geo(p) ? null : tr('admin.places.noCoords')].filter(Boolean).join(' · ')}
                open={draft?.id === p.id}
                onToggle={() => leave(() => (draft?.id === p.id ? setDraft(null) : open(p)))}
              >
                {draft?.id === p.id ? editor(draft) : null}
              </Topic>
            ))}
          </Group>
        ) : isLoading ? (
          <Skeleton />
        ) : filter === 'archived' ? (
          <EmptyState>{tr('admin.places.noneArchived')}</EmptyState>
        ) : (
          <EmptyState icon={MapPin} title={tr('admin.places.none')}>{tr('admin.places.noneHelp', { events: E.other })}</EmptyState>
        )}
      </View>
      <Hint>{tr('admin.places.hint', { events: E.other })}</Hint>
    </AdminPage>
  );
}
