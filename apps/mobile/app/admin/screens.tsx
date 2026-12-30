/**
 * Verwaltung › Bildschirme (Server `screens.py`): Links, die kommende Termine ohne Konto zeigen, etwa auf dem Fernseher im
 * Vereinsheim. Den Link nennt der Server nur einmal; geht er verloren, gibt es einen neuen.
 */
import { sameValue } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { AddPanel, GroupPicker, Topic, UnsavedBar } from '../../src/ui/admin-forms';
import { leave, useLeaveGuard } from '../../src/ui/back';
import { FS } from '../../src/ui/fonts';
import { Monitor } from '../../src/ui/icons';
import { SecretBox, whenText } from '../../src/ui/integrations-admin';
import { Button, ConfirmButton, EmptyState, Group, Skeleton, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { ChoiceGrid } from '../../src/ui/profile-kit';
import { ScreenPreview } from '../../src/ui/screen-preview';
import { useTheme } from '../../src/ui/theme';

interface ScreenForm {
  name: string;
  rudel_ids: string[];
  days: number;
  show_location: boolean;
  show_news: boolean;
}
interface ClubScreen extends ScreenForm {
  id: string;
  last_seen_at: string | null;
}

const BASE = '/api/v1/admin/screens';
const EMPTY: ScreenForm = { name: '', rudel_ids: [], days: 7, show_location: true, show_news: false };
const DAYS = [1, 3, 7, 14];
const Q_GROUPS = "SELECT id, name FROM rudel WHERE kind <> 'all_members' AND archived_at IS NULL AND visibility <> 'private' ORDER BY name";

export default function ScreensAdmin() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const { auth } = useSession();
  const a = useAdminAction();
  const { data: groups } = useQuery<{ id: string; name: string }>(Q_GROUPS);
  const [list, setList] = useState<ClubScreen[] | null>(null);
  const [form, setForm] = useState<ScreenForm>(EMPTY);
  const [saved, setSaved] = useState<ScreenForm>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // Bearbeiten meldet `UnsavedBar`, Anlegen hat keine
  useLeaveGuard(open && !editing && !sameValue(form, EMPTY));
  // wo der Link entstand, steht er auch: am Bildschirm oder unter dem Formular
  const [link, setLink] = useState<{ at: string; url: string } | null>(null);
  const words = { events: terms.event.other, groups: terms.group.other };
  const { wrap } = a;

  const load = useCallback(async () => setList(await wrap(() => auth.apiGet<ClubScreen[]>(BASE))), [auth, wrap]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (at: string, p: () => Promise<{ url?: string } | null | undefined>, ok: string) => {
    let url: string | undefined;
    if ((await wrap(async () => ((url = (await p())?.url), true), ok)) === null) return;
    setLink(url ? { at, url } : null);
    // Beim neuen Link bleibt die Zeile offen, er steht direkt darunter
    if (at === 'form' || !url) show(false);
    setList(await auth.apiGet<ClubScreen[]>(BASE).catch(() => list));
  };
  const show = (v: boolean) => {
    setOpen(v);
    setForm(EMPTY);
    setEditing(null);
  };
  const body = { ...form, name: form.name.trim() };
  const submit = () =>
    editing ? act('form', async () => (await auth.apiSend('PUT', `${BASE}/${editing}`, body), null), tr('admin.saved')) : act('form', () => auth.apiSend<{ url: string }>('POST', BASE, body), tr('admin.screens.created'));
  const set = (change: Partial<ScreenForm>) => setForm({ ...form, ...change });
  const edit = (s: ClubScreen) => {
    setEditing(s.id);
    setLink(null);
    // eine inzwischen private Gruppe steht nicht mehr zur Wahl und darf das Speichern nicht verhindern
    const next = { name: s.name, rudel_ids: s.rudel_ids.filter((id) => groups.some((g) => g.id === id)), days: s.days, show_location: s.show_location, show_news: s.show_news };
    setForm(next);
    setSaved(next);
    setOpen(true);
  };
  const days = DAYS.includes(form.days) ? DAYS : [...DAYS, form.days].sort((x, y) => x - y);

  const shown = (at: string) => (link?.at === at ? <SecretBox s={{ kind: 'token', value: link.url }} body={tr('admin.screens.linkBody')} onDone={() => setLink(null)} /> : null);

  const fields = (
    <View style={{ gap: 14 }}>
      <TextField testID="screen-name" label={tr('admin.screens.name')} value={form.name} onChangeText={(name) => set({ name })} maxLength={80} placeholder={tr('admin.screens.namePh')} />
      <View style={{ gap: 6 }}>
        <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.screens.days')}</Text>
        <ChoiceGrid label={tr('admin.screens.days')} value={String(form.days)} onChange={(d) => set({ days: Number(d) })} options={days.map((d) => ({ key: String(d), label: tr('admin.screens.daysN', { count: d }), testID: `screen-days-${d}` }))} />
      </View>
      {groups.length ? (
        <View style={{ gap: 8 }}>
          <GroupPicker testID="screen-groups" itemTestID="screen-group" label={tr('admin.screens.groups', words)} groups={groups} value={form.rudel_ids} onChange={(rudel_ids) => set({ rudel_ids })} />
          <Hint>{tr('admin.screens.groupsHelp', words)}</Hint>
        </View>
      ) : null}
      <Group>
        <SwitchRow testID="screen-location" label={tr('admin.screens.location')} value={form.show_location} onChange={(show_location) => set({ show_location })} />
        <SwitchRow testID="screen-news" label={tr('admin.screens.news')} value={form.show_news} onChange={(show_news) => set({ show_news })} />
      </Group>
      <ScreenPreview form={form} />
      {editing ? (
        <UnsavedBar testID="screen-save" dirty={!sameValue(form, saved)} busy={a.busy} invalid={!body.name} onDiscard={() => setForm(saved)} onSave={() => void submit()} />
      ) : (
        <Button testID="screen-save" label={tr('admin.screens.create')} disabled={a.busy || !body.name} onPress={() => void submit()} />
      )}
    </View>
  );

  return (
    <AdminPage testID="admin-screens" title={tr('admin.home.screens')} subtitle={tr('admin.home.screensSub', words)} action={a}>
      <View style={{ gap: 20, maxWidth: 760 }}>
        <Hint>{tr('admin.screens.who', words)}</Hint>
        {!list ? (
          a.error ? <Button kind="secondary" label={tr('plugins.page.reload')} onPress={() => void load()} /> : <Skeleton />
        ) : !list.length ? (
          open ? null : (
            <EmptyState testID="screens-empty" icon={Monitor} title={tr('admin.screens.none')}>
              {tr('admin.screens.intro', words)}
            </EmptyState>
          )
        ) : (
          <Group>
            {list.map((s) => (
              <View key={s.id} testID={`screen-${s.id}`}>
                <Topic
                  toggleID={`screen-edit-${s.id}`}
                  title={s.name}
                  sub={s.last_seen_at ? tr('admin.screens.seen', { when: whenText(s.last_seen_at, tr, locale) }) : tr('admin.screens.never')}
                  open={editing === s.id}
                  onToggle={() => leave(() => (editing === s.id ? show(false) : edit(s)))}
                >
                  {fields}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <ConfirmButton testID={`screen-link-${s.id}`} label={tr('admin.screens.newLink')} confirm={tr('admin.screens.newLinkConfirm')} disabled={a.busy} onPress={() => void act(s.id, () => auth.apiSend<{ url: string }>('POST', `${BASE}/${s.id}/link`, {}), tr('admin.saved'))} />
                    <ConfirmButton testID={`screen-remove-${s.id}`} label={tr('admin.remove')} confirm={tr('admin.screens.removeConfirm')} disabled={a.busy} onPress={() => void act(s.id, async () => (await auth.apiSend('DELETE', `${BASE}/${s.id}`), null), tr('admin.screens.removed'))} />
                  </View>
                </Topic>
                {link?.at === s.id ? <View style={{ padding: 14, paddingTop: 0 }}>{shown(s.id)}</View> : null}
              </View>
            ))}
          </Group>
        )}

        {list ? (
          <View testID="screen-form">
            <AddPanel testID="screen-add" label={tr('admin.screens.new')} open={open && !editing} onOpen={(v) => leave(() => show(v))}>
              {fields}
            </AddPanel>
          </View>
        ) : null}
        {shown('form')}
      </View>
    </AdminPage>
  );
}
