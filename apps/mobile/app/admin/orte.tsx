/**
 * Verwaltung › Orte (F-ADM-07, F-EVT-09): Vereinsorte für Termine und Treffpunkte von Fahrten. Löschen geht nur, wenn
 * kein Termin und keine Fahrt den Ort nutzt; sonst archivieren (bleibt an alten Terminen stehen).
 */
import { uuid7 } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, TableHead, useAdminAction, useAdminWide } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Plus } from '../../src/ui/icons';
import { Button, ConfirmButton, EmptyState, Segmented, Tag, Text, TextField } from '../../src/ui/kit';
import { CARD_RADIUS, focusRing, useTheme } from '../../src/ui/theme';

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
  const { t: tr } = useI18n();
  const wide = useAdminWide(820);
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

  const [filter, setFilter] = useState<'active' | 'archived' | 'all'>('active');
  const shown = places.filter((p) => filter === 'all' || (filter === 'archived') === !!p.archived_at);
  const geo = (p: Place) => p.lat != null && p.lon != null;

  return (
    <AdminPage testID="admin-places" title={tr('admin.home.places')} subtitle={tr('admin.home.placesSub', { events: E.other })} action={a}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <Segmented
          value={filter}
          onChange={setFilter}
          options={[
            { key: 'active', label: tr('admin.places.filterActive'), testID: 'places-filter-active' },
            { key: 'archived', label: tr('admin.places.filterArchived'), testID: 'places-filter-archived' },
            { key: 'all', label: tr('admin.places.filterAll'), testID: 'places-filter-all' },
          ]}
        />
        <Button testID="place-add" label={tr('admin.places.add')} icon={Plus} onPress={() => setDraft({ id: uuid7(), name: '', address: '', lat: '', lon: '', fresh: true })} />
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <View style={{ flexGrow: 3, flexShrink: 1, flexBasis: 380, minWidth: 0 }}>
          {shown.length ? (
            <View style={{ borderRadius: CARD_RADIUS, overflow: 'hidden', backgroundColor: t.surface, borderWidth: t.dark ? 0 : 1, borderColor: t.divider }}>
              {wide ? <TableHead cols={[{ label: tr('admin.places.colName') }, { label: tr('admin.places.colMap'), width: 150 }]} /> : null}
              {shown.map((p, i) => (
                <Pressable
                  key={p.id}
                  testID={`place-${p.id}`}
                  onPress={() => open(p)}
                  accessibilityRole="button"
                  accessibilityLabel={tr('admin.places.editNamed', { name: p.name })}
                  style={(st) => [
                    { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 4, paddingVertical: 12, paddingHorizontal: 14, minHeight: 56 },
                    { borderTopWidth: wide || i > 0 ? 1 : 0, borderTopColor: t.divider },
                    draft?.id === p.id && { backgroundColor: t.surface2 },
                    { opacity: st.pressed ? 0.8 : p.archived_at ? 0.75 : 1 },
                    (st as { focused?: boolean }).focused ? focusRing(t) : null,
                  ]}
                >
                  <View style={{ flexGrow: 1, flexBasis: 200, minWidth: 0, gap: 2 }}>
                    <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{p.name}</Text>
                    <Text style={{ fontSize: FS.sm, color: t.muted }}>{p.address || tr('admin.places.noAddress')}</Text>
                  </View>
                  {p.archived_at ? <Tag tone="muted" label={tr('admin.archived')} /> : null}
                  <Text style={{ width: wide ? 150 : undefined, fontSize: FS.sm, color: geo(p) ? t.text : t.faint }}>
                    {geo(p) ? tr('admin.places.onMap') : tr('admin.places.noCoords')}
                  </Text>
                </Pressable>
              ))}
            </View>
          ) : (
            <EmptyState>{filter === 'archived' ? tr('admin.places.noneArchived') : tr('admin.places.none')}</EmptyState>
          )}
        </View>
        {draft ? (
          <View testID="place-edit" style={{ flexGrow: 2, flexShrink: 1, flexBasis: 300, minWidth: 0, gap: 12, padding: 16, borderRadius: CARD_RADIUS, backgroundColor: t.surface, borderWidth: 1, borderColor: t.text }}>
            <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
              {draft.fresh ? tr('admin.places.newTitle') : tr('admin.places.editTitle')}
            </Text>
            <TextField testID="place-name" label={tr('admin.name')} value={draft.name} onChangeText={(v) => setDraft({ ...draft, name: v })} maxLength={120} />
            <TextField testID="place-address" label={tr('admin.address')} value={draft.address} onChangeText={(v) => setDraft({ ...draft, address: v })} maxLength={500} />
            <View style={{ flexDirection: 'row', gap: 12, flexWrap: 'wrap' }}>
              <View style={{ flexGrow: 1, flexBasis: 120 }}>
                <TextField testID="place-lat" label={tr('admin.places.lat')} value={draft.lat} onChangeText={(v) => setDraft({ ...draft, lat: v })} keyboardType="decimal-pad" />
              </View>
              <View style={{ flexGrow: 1, flexBasis: 120 }}>
                <TextField testID="place-lon" label={tr('admin.places.lon')} value={draft.lon} onChangeText={(v) => setDraft({ ...draft, lon: v })} keyboardType="decimal-pad" />
              </View>
            </View>
            <Hint>{tr('admin.places.coordsHint')}</Hint>
            <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
              <Button testID="place-save" label={tr('common.save')} disabled={!valid || a.busy} onPress={save} />
              <Button kind="secondary" label={tr('common.cancel')} onPress={() => setDraft(null)} />
              {draft.fresh ? null : (
                <>
                  {places.find((p) => p.id === draft.id)?.archived_at ? null : (
                    <Button kind="secondary" label={tr('admin.places.archive')} disabled={a.busy} onPress={() => void a.run('place.archive', { id: draft.id }, tr('admin.places.archivedDone')).then((r) => r && setDraft(null))} />
                  )}
                  <ConfirmButton testID="place-delete" label={tr('common.delete')} confirm={tr('admin.places.deleteConfirm')} disabled={a.busy} onPress={() => void a.run('place.delete', { id: draft.id }, tr('admin.places.deleted')).then((r) => r && setDraft(null))} />
                </>
              )}
            </View>
          </View>
        ) : null}
      </View>
      <Hint>{tr('admin.places.hint', { events: E.other })}</Hint>
    </AdminPage>
  );
}
