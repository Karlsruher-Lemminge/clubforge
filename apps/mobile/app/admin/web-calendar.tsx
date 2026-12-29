/**
 * Verwaltung › Kalender für die Website (Server `web_calendars.py`): kommende Termine zum Einbetten und als öffentliches
 * Kalender-Abo. Code und Links nennt der Server nur einmal; gehen sie verloren, gibt es neue.
 */
import { sameValue } from '@clubforge/core';
import { useQuery } from '@powersync/react';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { copyToClipboard } from '../../src/clipboard';
import { useAllTerms } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { AddPanel, GroupPicker, Topic, UnsavedBar } from '../../src/ui/admin-forms';
import { leave, useLeaveGuard } from '../../src/ui/back';
import { FS, MONO } from '../../src/ui/fonts';
import { Globe } from '../../src/ui/icons';
import { whenText } from '../../src/ui/integrations-admin';
import { Button, ConfirmButton, EmptyState, Group, Skeleton, Switch, SwitchRow, Text, TextField } from '../../src/ui/kit';
import { ChoiceGrid, Panel } from '../../src/ui/profile-kit';
import { useTheme } from '../../src/ui/theme';
import { WebCalendarPreview, type WebTheme } from '../../src/ui/web-calendar-preview';

interface CalendarForm {
  name: string;
  rudel_ids: string[];
  groups_only: boolean;
  days: number;
  show_location: boolean;
  theme: WebTheme;
  /** wie getippt, mit Komma oder Leerzeichen getrennt */
  domains: string;
}
interface WebCalendar extends Omit<CalendarForm, 'domains'> {
  id: string;
  domains: string[];
  active: boolean;
  last_seen_at: string | null;
}
interface Links {
  id: string;
  url: string;
  ics_url: string;
  embed: string;
}

const BASE = '/api/v1/admin/web-calendars';
const EMPTY: CalendarForm = { name: '', rudel_ids: [], groups_only: false, days: 90, show_location: true, theme: 'auto', domains: '' };
const PERIODS = [30, 90, 180, 365];
const THEMES: WebTheme[] = ['auto', 'light', 'dark'];
const Q_GROUPS = "SELECT id, name FROM rudel WHERE kind <> 'all_members' AND archived_at IS NULL AND visibility <> 'private' ORDER BY name";

const toBody = (f: CalendarForm) => ({ ...f, name: f.name.trim(), domains: f.domains.split(/[\s,;]+/).filter(Boolean) });

export default function WebCalendarAdmin() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const { auth } = useSession();
  const a = useAdminAction();
  const { data: groups } = useQuery<{ id: string; name: string }>(Q_GROUPS);
  const [list, setList] = useState<WebCalendar[] | null>(null);
  const [form, setForm] = useState<CalendarForm>(EMPTY);
  const [saved, setSaved] = useState<CalendarForm>(EMPTY);
  const [editing, setEditing] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  // Bearbeiten meldet `UnsavedBar`, Anlegen hat keine
  useLeaveGuard(open && !editing && !sameValue(form, EMPTY));
  // Je Kalender, bis man sie ausblendet: Der Server nennt sie kein zweites Mal
  const [links, setLinks] = useState<Record<string, Links>>({});
  const hide = (id: string) => setLinks(({ [id]: _, ...rest }) => rest);
  const words = { events: terms.event.other, groups: terms.group.other };
  const { wrap } = a;

  const load = useCallback(async () => setList(await wrap(() => auth.apiGet<WebCalendar[]>(BASE))), [auth, wrap]);
  useEffect(() => {
    void load();
  }, [load]);

  const show = (v: boolean) => {
    setOpen(v);
    setForm(EMPTY);
    setEditing(null);
  };
  /** null bei einem Fehler. Verpackt, weil Löschen ohne Inhalt antwortet und das kein Fehler ist. */
  const act = async <T,>(p: () => Promise<T>, ok: string): Promise<{ value: T } | null> => {
    const r = await wrap(async () => ({ value: await p() }), ok);
    if (r) setList(await auth.apiGet<WebCalendar[]>(BASE).catch(() => list));
    return r;
  };
  const create = async () => {
    const r = await act(() => auth.apiSend<Links>('POST', BASE, toBody(form)), tr('admin.webcal.created'));
    if (!r) return;
    show(false);
    setLinks((cur) => ({ ...cur, [r.value.id]: r.value }));
  };
  const update = async (id: string) => {
    const r = await act(() => auth.apiSend<WebCalendar>('PUT', `${BASE}/${id}`, toBody(form)), tr('admin.saved'));
    if (r) show(false);
  };
  const renew = async (id: string) => {
    const r = await act(() => auth.apiSend<Links>('POST', `${BASE}/${id}/link`, {}), tr('admin.saved'));
    if (r) setLinks((cur) => ({ ...cur, [id]: r.value }));
  };
  const remove = async (id: string) => {
    if (!(await act(() => auth.apiSend('DELETE', `${BASE}/${id}`), tr('admin.webcal.removed')))) return;
    show(false);
    hide(id);
  };
  const set = (change: Partial<CalendarForm>) => setForm({ ...form, ...change });
  const edit = (c: WebCalendar) => {
    setEditing(c.id);
    // eine inzwischen private Gruppe steht nicht mehr zur Wahl und darf das Speichern nicht verhindern
    const next = { name: c.name, rudel_ids: c.rudel_ids.filter((id) => groups.some((g) => g.id === id)), groups_only: c.groups_only, days: c.days, show_location: c.show_location, theme: c.theme, domains: c.domains.join(', ') };
    setForm(next);
    setSaved(next);
    setOpen(true);
  };
  // Nie still abschalten: Fällt die letzte Gruppe weg, stünde sonst plötzlich der ganze Verein auf der Website
  const noGroup = form.groups_only && !form.rudel_ids.length;
  const invalid = !form.name.trim() || noGroup;
  const periods = PERIODS.includes(form.days) ? PERIODS : [...PERIODS, form.days].sort((x, y) => x - y);
  const label = { fontSize: FS.sm + 1, color: t.muted } as const;

  const fields = (
    <View style={{ gap: 14 }}>
      <TextField testID="webcal-name" label={tr('admin.webcal.name')} value={form.name} onChangeText={(name) => set({ name })} maxLength={80} placeholder={tr('admin.webcal.namePh')} />
      <View style={{ gap: 6 }}>
        <Text style={label}>{tr('admin.screens.days')}</Text>
        <ChoiceGrid label={tr('admin.screens.days')} value={String(form.days)} onChange={(d) => set({ days: Number(d) })} options={periods.map((d) => ({ key: String(d), label: tr('admin.webcal.daysN', { count: d }), testID: `webcal-days-${d}` }))} />
      </View>
      {groups.length ? (
        <View style={{ gap: 8 }}>
          <GroupPicker testID="webcal-groups" itemTestID="webcal-group" label={tr('admin.screens.groups', words)} groups={groups} value={form.rudel_ids} onChange={(rudel_ids) => set({ rudel_ids })} />
          <Hint>{tr('admin.screens.groupsHelp', words)}</Hint>
        </View>
      ) : null}
      <Group>
        {groups.length || form.groups_only ? (
          <SwitchRow testID="webcal-groups-only" label={tr('admin.webcal.groupsOnly', words)} help={tr(form.rudel_ids.length ? 'admin.webcal.groupsOnlyHelp' : 'admin.webcal.groupsOnlyPick', words)} value={form.groups_only} disabled={!form.groups_only && !form.rudel_ids.length} onChange={(groups_only) => set({ groups_only })} />
        ) : null}
        <SwitchRow testID="webcal-location" label={tr('admin.screens.location')} value={form.show_location} onChange={(show_location) => set({ show_location })} />
      </Group>
      <View style={{ gap: 6 }}>
        <Text style={label}>{tr('admin.webcal.theme')}</Text>
        <ChoiceGrid label={tr('admin.webcal.theme')} value={form.theme} onChange={(theme) => set({ theme })} options={THEMES.map((k) => ({ key: k, label: tr(`admin.webcal.themes.${k}`), testID: `webcal-theme-${k}` }))} />
      </View>
      <TextField testID="webcal-domains" label={tr('admin.webcal.domains')} help={tr('admin.webcal.domainsHelp')} value={form.domains} onChangeText={(domains) => set({ domains })} placeholder="www.example.org" autoCapitalize="none" autoCorrect={false} keyboardType="url" />
      <WebCalendarPreview form={form} groups={groups} />
      {editing ? (
        <UnsavedBar testID="webcal-save" dirty={!sameValue(form, saved)} busy={a.busy} invalid={invalid} onDiscard={() => setForm(saved)} onSave={() => void update(editing)} />
      ) : (
        <Button testID="webcal-save" label={tr('admin.webcal.create')} disabled={a.busy || invalid} onPress={() => void create()} />
      )}
    </View>
  );

  return (
    <AdminPage testID="admin-webcal" title={tr('admin.home.webcal')} subtitle={tr('admin.home.webcalSub', words)} action={a}>
      <View style={{ gap: 20, maxWidth: 760 }}>
        <Hint>{tr('admin.webcal.who', words)}</Hint>
        {!list ? (
          a.error ? <Button kind="secondary" label={tr('plugins.page.reload')} onPress={() => void load()} /> : <Skeleton />
        ) : !list.length ? (
          open ? null : (
            <EmptyState testID="webcal-empty" icon={Globe} title={tr('admin.webcal.none')}>
              {tr('admin.webcal.intro', words)}
            </EmptyState>
          )
        ) : (
          <Group>
            {list.map((c) => (
              <View key={c.id} testID={`webcal-${c.id}`}>
                <Topic
                  toggleID={`webcal-edit-${c.id}`}
                  title={c.name}
                  sub={!c.active ? tr('admin.webcal.off') : c.last_seen_at ? tr('admin.screens.seen', { when: whenText(c.last_seen_at, tr, locale) }) : tr('admin.screens.never')}
                  open={editing === c.id}
                  onToggle={() => leave(() => (editing === c.id ? show(false) : edit(c)))}
                  trailing={<Switch testID={`webcal-active-${c.id}`} label={tr('admin.webcal.active', { name: c.name })} value={c.active} disabled={a.busy} onChange={(active) => void act(() => auth.apiSend('PUT', `${BASE}/${c.id}/active`, { active }), tr(active ? 'admin.webcal.on' : 'admin.webcal.off'))} />}
                >
                  {fields}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <ConfirmButton testID={`webcal-link-${c.id}`} label={tr('admin.webcal.newLink')} confirm={tr('admin.webcal.newLinkConfirm')} disabled={a.busy} onPress={() => void renew(c.id)} />
                    <ConfirmButton testID={`webcal-remove-${c.id}`} label={tr('admin.remove')} confirm={tr('admin.webcal.removeConfirm')} disabled={a.busy} onPress={() => void remove(c.id)} />
                  </View>
                </Topic>
                {links[c.id] ? <View style={{ padding: 14, paddingTop: 0 }}><LinkBox links={links[c.id]!} onDone={() => hide(c.id)} /></View> : null}
              </View>
            ))}
          </Group>
        )}

        {list ? (
          <View testID="webcal-form">
            <AddPanel testID="webcal-add" label={tr('admin.webcal.new')} open={open && !editing} onOpen={(v) => leave(() => show(v))}>
              {fields}
            </AddPanel>
          </View>
        ) : null}
      </View>
    </AdminPage>
  );
}

/** Code zum Einbetten, Kalender-Abo und direkter Link, jeweils mit Knopf zum Kopieren. */
function LinkBox({ links, onDone }: { links: Links; onDone: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [copied, setCopied] = useState<{ key: string; ok: boolean } | null>(null);
  const parts = [
    { key: 'embed', value: links.embed },
    { key: 'ics', value: links.ics_url },
    { key: 'url', value: links.url },
  ] as const;
  return (
    <Panel testID="webcal-links">
      <Text accessibilityRole="alert" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.webcal.linksBody')}</Text>
      {parts.map(({ key, value }) => (
        <View key={key} style={{ gap: 6 }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr(`admin.webcal.link.${key}`)}</Text>
          <Hint>{tr(`admin.webcal.linkHelp.${key}`)}</Hint>
          <Text testID={`webcal-${key}`} selectable style={{ fontFamily: MONO, fontSize: FS.sm, color: t.text, backgroundColor: t.surface2, borderRadius: 8, padding: 10 }}>{value}</Text>
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID={`webcal-${key}-copy`} kind="secondary" label={copied?.key === key ? tr(copied.ok ? 'admin.integrations.copied' : 'admin.webcal.copyFailed') : tr('admin.integrations.copy')} onPress={() => void copyToClipboard(value).then(() => setCopied({ key, ok: true }), () => setCopied({ key, ok: false }))} />
          </View>
        </View>
      ))}
      <View style={{ alignSelf: 'flex-start' }}>
        <Button testID="webcal-links-done" kind="ghost" label={tr('admin.integrations.hide')} onPress={onDone} />
      </View>
    </Panel>
  );
}
