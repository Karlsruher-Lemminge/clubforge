/**
 * Mitgliederquelle: „Das braucht dich“. Je Problem ein Block: was los ist und was hilft, darunter kurze Zeilen. Oben, was
 * jemanden gerade aussperrt; bei geteilten Adressen steht je Person, ob und womit sie hineinkommt.
 */
import { type AddressOwner, conflictGroups, dateLocale, fmtDay, lockedOut, memberGetsIn, type SyncConflict } from '@clubforge/core';
import { Fragment, type ReactNode, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../club-config';
import { useI18n } from '../i18n';
import { useSession } from '../session';
import { Hint } from '../ui/admin';
import { FS } from '../ui/fonts';
import { Button, Chip, Group, Text, TextField } from '../ui/kit';
import { useTheme } from '../ui/theme';
import type { SourceActions } from './actions';
import { BASE, type Tr } from './report';

function rejectionText(detail: string | null | undefined, tr: Tr): string {
  if (detail === 'not_member' || detail === 'member_conflict' || detail === 'identity_conflict') return tr(`admin.ms.rejection.${detail}`);
  return detail ?? '';
}

/** Suche für die Zuordnung über REST (Vereins-Admins): Wer sich noch nie angemeldet hat, ist mit
 * `members.hidden_until_login` nicht auf dem Gerät, gehört aber gerade hier zur Auswahl. */
function useAdminMemberSearch(q: string): { id: string; display_name: string }[] {
  const { auth } = useSession();
  const [found, setFound] = useState<{ id: string; display_name: string }[]>([]);
  useEffect(() => {
    if (q.length < 2) return setFound([]);
    let live = true;
    const h = setTimeout(() => {
      auth
        .apiGet<{ members: { id: string; display_name: string; status: string }[] }>(`/api/v1/admin/members?q=${encodeURIComponent(q)}&limit=8`)
        .then((r) => live && setFound(r.members.filter((m) => m.status === 'active')))
        .catch(() => live && setFound([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(h);
    };
  }, [q, auth]);
  return found;
}

/** Ein Problem: Anzahl und Name, eine Erklärung für alle Zeilen darunter. */
function Block({ count, title, why, children, testID }: { count: number; title: string; why: string; children: ReactNode; testID: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ gap: 8 }}>
      <View style={{ gap: 3 }}>
        <Text accessibilityRole="header" accessibilityLabel={`${count} ${title}`} style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
          <Text style={{ color: t.signal }}>{count}</Text>
          {`  ${title}`}
        </Text>
        <Text style={{ fontSize: FS.md, lineHeight: 21, color: t.muted, maxWidth: 620 }}>{why}</Text>
      </View>
      <Group>{children}</Group>
    </View>
  );
}

/** Eine Zeile: fette Überschrift, leiser Zusatz, Knopf rechts (schmal darunter) und darunter mehr. */
function Item({ title, note, action, children, testID }: { title: string; note?: string; action?: ReactNode; children?: ReactNode; testID: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={{ gap: 10, paddingVertical: 14, paddingHorizontal: 16 }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: '50%', gap: 2 }}>
          <Text style={{ fontSize: FS.md + 1, fontWeight: '700', color: t.text }}>{title}</Text>
          {note ? <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{note}</Text> : null}
        </View>
        {action}
      </View>
      {children}
    </View>
  );
}

function SharedAddress({ c, src }: { c: SyncConflict; src: SourceActions }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const calm = c.members.every(memberGetsIn);
  const save = () =>
    src.act(async () => {
      await auth.apiSend('PUT', `${BASE}/address-owner`, { email: c.email, member_id: pick });
      await src.load();
    }, tr('admin.ms.shared.saved'));
  return (
    <Item
      testID={`ms-conflict-${c.id}`}
      title={c.email ?? ''}
      note={calm ? tr('admin.ms.shared.calm') : undefined}
      action={<Button testID={`ms-shared-open-${c.id}`} kind="secondary" label={tr(open ? 'admin.ms.hide' : 'admin.ms.shared.decide')} onPress={() => setOpen(!open)} />}
    >
      <View style={{ gap: 8 }}>
        {c.members.map((m) => (
          <View key={m.id} style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 1 }}>
            <Text style={{ flexBasis: 180, flexShrink: 1, fontSize: FS.md, fontWeight: '700', color: t.text }}>{m.name}</Text>
            <Text style={{ flexShrink: 1, fontSize: FS.md, color: memberGetsIn(m) ? t.muted : t.signal }}>
              {m.login_email ? tr('admin.ms.shared.viaAddress', { email: m.login_email }) : m.linked ? tr('admin.ms.shared.viaLinked') : tr('admin.ms.shared.out')}
            </Text>
          </View>
        ))}
      </View>
      {open ? (
        <View style={{ gap: 10, padding: 14, borderRadius: 12, backgroundColor: t.bg }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.ms.shared.who')}</Text>
          <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {c.members.map((m) => (
              <Chip key={m.id} testID={`ms-shared-pick-${m.id}`} label={m.name} selected={pick === m.id} onPress={() => setPick(m.id)} />
            ))}
          </View>
          <Hint>{tr('admin.ms.shared.warning')}</Hint>
          <View style={{ alignItems: 'flex-start' }}>
            <Button testID={`ms-shared-save-${c.id}`} kind="secondary" label={tr('admin.ms.shared.save')} disabled={src.busy || !pick} onPress={() => void save()} />
          </View>
        </View>
      ) : null}
    </Item>
  );
}

function Rejected({ c, src }: { c: SyncConflict; src: SourceActions }) {
  const { t: tr, locale } = useI18n();
  const { auth } = useSession();
  const M = useAllTerms().member;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  // Schon mit anderer Anmeldung verknüpft (#3): Das Mitglied steht fest, die Zuordnung ist vorgewählt
  const [member, setMember] = useState<{ id: string; name: string } | null>(
    c.detail === 'identity_conflict' && c.members.length === 1 ? { id: c.members[0].id, name: c.members[0].name } : null,
  );
  const [reason, setReason] = useState('');
  const found = useAdminMemberSearch(search.trim());
  const names = c.members.map((m) => m.name).join(', ');
  const why = rejectionText(c.detail, tr);
  const resolve = () =>
    src.act(async () => {
      await auth.apiSend('POST', `${BASE}/conflicts/${c.id}/resolve`, { member_id: member?.id, reason: reason.trim() });
      await src.load();
    }, tr('admin.ms.resolved'));
  return (
    <Item
      testID={`ms-conflict-${c.id}`}
      title={c.email ?? tr('admin.ms.noEmail')}
      note={tr('admin.ms.rejectedNote', { why: names ? `${why} (${names})` : why, day: fmtDay(c.last_seen_at, dateLocale(locale)) })}
      action={c.resolvable ? <Button testID={`ms-conflict-open-${c.id}`} kind="secondary" label={tr(open ? 'admin.ms.hide' : 'admin.ms.assign')} onPress={() => setOpen(!open)} /> : undefined}
    >
      {open ? (
        <View style={{ gap: 8 }}>
          <TextField testID={`ms-conflict-search-${c.id}`} label={tr('admin.ms.searchMember', { member: M.one })} value={search} onChangeText={setSearch} maxLength={80} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {(search.trim().length >= 2 ? found.slice(0, 8) : []).map((m) => (
              <Chip key={m.id} label={m.display_name} selected={member?.id === m.id} onPress={() => setMember({ id: m.id, name: m.display_name })} />
            ))}
          </View>
          <TextField testID={`ms-conflict-reason-${c.id}`} label={tr('admin.ms.reason')} help={tr('admin.ms.reasonHelp')} value={reason} onChangeText={setReason} maxLength={300} />
          <Button
            testID={`ms-conflict-resolve-${c.id}`}
            label={member ? tr('admin.ms.assignNamed', { name: member.name }) : tr('admin.ms.choose', { member: M.one })}
            disabled={src.busy || !member || reason.trim().length < 3}
            onPress={() => void resolve()}
          />
        </View>
      ) : null}
    </Item>
  );
}

const OTHER = 'other';

/** Ein Datensatz der Quelle passt auf vorhandene Personen: Ein Admin bestätigt, wer gemeint ist. */
function Ambiguous({ c, src }: { c: SyncConflict; src: SourceActions }) {
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<string | null>(c.members.length === 1 ? c.members[0].id : null); // OTHER: keine der Personen
  const [reason, setReason] = useState('');
  const name = c.members.find((m) => m.id === pick)?.name ?? '';
  const save = () =>
    src.act(async () => {
      await auth.apiSend('POST', `${BASE}/conflicts/${c.id}/resolve`, { member_id: pick === OTHER ? null : pick, reason: reason.trim() });
      await src.load();
    }, tr(pick === OTHER ? 'admin.ms.link.savedOther' : 'admin.ms.link.saved'));
  return (
    <Item
      testID={`ms-conflict-${c.id}`}
      title={c.members.map((m) => m.name).join(', ') || tr('admin.ms.noMember')}
      note={c.detail ?? undefined}
      action={c.resolvable ? <Button testID={`ms-link-open-${c.id}`} kind="secondary" label={tr(open ? 'admin.ms.hide' : 'admin.ms.link.check')} onPress={() => setOpen(!open)} /> : undefined}
    >
      {open ? (
        <View style={{ gap: 10 }}>
          <Hint>{tr('admin.ms.link.warning', { email: c.email ?? tr('admin.ms.noEmail') })}</Hint>
          <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {[...c.members, { id: OTHER, name: tr('admin.ms.link.other') }].map((m) => (
              <Chip key={m.id} testID={`ms-link-pick-${m.id}`} label={m.name} selected={pick === m.id} onPress={() => setPick(m.id)} />
            ))}
          </View>
          <TextField testID={`ms-link-reason-${c.id}`} label={tr('admin.ms.reason')} help={tr('admin.ms.reasonHelp')} value={reason} onChangeText={setReason} maxLength={300} />
          <View style={{ alignItems: 'flex-start' }}>
            <Button
              testID={`ms-link-save-${c.id}`}
              label={pick === OTHER ? tr('admin.ms.link.saveOther') : pick ? tr('admin.ms.link.save', { name }) : tr('admin.ms.link.choose')}
              disabled={src.busy || !pick || reason.trim().length < 3}
              onPress={() => void save()}
            />
          </View>
        </View>
      ) : null}
    </Item>
  );
}

/** Wer keine Adresse hat; die Namen lädt erst der Knopf. */
function NoAddress({ src }: { src: SourceActions }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const [names, setNames] = useState<string[] | null>(null);
  const [open, setOpen] = useState(false);
  const show = () =>
    src.act(async () => {
      if (!open && !names) setNames((await auth.apiGet<{ members: { name: string }[] }>(`${BASE}/without-address`)).members.map((m) => m.name));
      setOpen(!open);
    });
  return (
    <Item
      testID="ms-no-email"
      title={tr('admin.ms.who')}
      action={<Button testID="ms-no-email-show" kind="secondary" label={tr(open ? 'admin.ms.hide' : 'admin.ms.show')} disabled={src.busy} onPress={() => void show()} />}
    >
      {open && names ? (
        <View testID="ms-no-email-list" style={{ gap: 5 }}>
          {names.map((n, i) => (
            <Text key={i} style={{ fontSize: FS.md, color: t.text }}>{n}</Text>
          ))}
        </View>
      ) : null}
    </Item>
  );
}

/** Festlegungen zu geteilten Adressen, mit dem Weg zurück. */
function Owners({ owners, src }: { owners: AddressOwner[]; src: SourceActions }) {
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const undo = (o: AddressOwner) =>
    src.act(async () => {
      await auth.apiSend('PUT', `${BASE}/address-owner`, { email: o.email, member_id: null });
      await src.load();
    }, tr('admin.ms.shared.undone'));
  return (
    <View testID="ms-owners" style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '700' }}>{tr('admin.ms.shared.decided')}</Text>
      <Group>
        {owners.map((o) => (
          <Item
            key={o.email}
            testID={`ms-owner-${o.member.id}`}
            title={o.email}
            note={tr('admin.ms.shared.belongs', { name: o.member.name, others: o.others.join(', ') })}
            action={<Button testID={`ms-owner-undo-${o.member.id}`} kind="ghost" label={tr('admin.ms.shared.undo')} disabled={src.busy} onPress={() => void undo(o)} />}
          />
        ))}
      </Group>
    </View>
  );
}

export function SourceTodo({ src, active, noEmail, source }: { src: SourceActions; active: number; noEmail: number; source: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const { conflicts, owners } = src;
  const groups = conflictGroups(conflicts);
  const out = lockedOut(conflicts, noEmail);
  const vars = { source, members: terms.member.other };
  return (
    <View testID="ms-conflicts" style={{ gap: 26 }}>
      <View style={{ gap: 3 }}>
        <Text accessibilityRole="header" style={{ fontSize: FS.xl, fontWeight: '700', color: t.text }}>{tr('admin.ms.todo')}</Text>
        {!groups.length && !noEmail ? <Hint>{tr('admin.ms.todoNone')}</Hint> : out ? <Hint>{tr('admin.ms.lockedOut', { count: out, active })}</Hint> : null}
      </View>
      {groups.map((g) => (
        <Block key={g.kind} testID={`ms-todo-${g.kind}`} count={g.items.length} title={tr(`admin.ms.todoKind.${g.kind}.title`, { count: g.items.length, ...vars })} why={tr(`admin.ms.todoKind.${g.kind}.why`, vars)}>
          {g.items.map((c) => (
            <Fragment key={c.id}>
              {c.kind === 'duplicate_email' ? (
                <SharedAddress c={c} src={src} />
              ) : c.kind === 'login_rejected' ? (
                <Rejected c={c} src={src} />
              ) : c.kind === 'ambiguous_match' ? (
                <Ambiguous c={c} src={src} />
              ) : (
                <Item testID={`ms-conflict-${c.id}`} title={c.members.map((m) => m.name).join(', ') || tr('admin.ms.noMember')} note={c.kind === 'admin_missing' ? undefined : (c.detail ?? undefined)} />
              )}
            </Fragment>
          ))}
        </Block>
      ))}
      {noEmail ? (
        <Block testID="ms-todo-no_email" count={noEmail} title={tr('admin.ms.todoKind.no_email.title', { count: noEmail, ...vars })} why={tr('admin.ms.todoKind.no_email.why', vars)}>
          <NoAddress src={src} />
        </Block>
      ) : null}
      {owners.length ? <Owners owners={owners} src={src} /> : null}
    </View>
  );
}
