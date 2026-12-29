/**
 * Neuer Chat (F-CHAT-06, Entwurf „Startblock“): ein bis neun Personen auswählen; mit einer Person wird die bestehende
 * Unterhaltung geöffnet. Ohne Suche stehen oben die Personen, mit denen ich am meisten direkt schreibe, darunter die
 * eigenen Gruppen: Dort startet die Auswahl ein neues Thema (F-CHAT-01, dieselbe Funktion wie auf der Gruppen-Seite).
 * Mit `?thema=1` („Thema starten“) stehen nur die Gruppen da, mit `&rudel=<id>` ist eine schon gewählt.
 */
import { cap, createTopic, dateLocale, fmtStamp, fmtTerms, startDirect } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { StepHeading } from '../../src/ui/event-form';
import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { type RudelRow, useMemberSearch, useMyRudel, useTopicGroups } from '../../src/data';
import { type FrequentContact, useFrequentContacts } from '../../src/frequent-contacts';
import { useGroupTone } from '../../src/group-tones';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Check, Search, X } from '../../src/ui/icons';
import { GroupAvatar } from '../../src/ui/group-icon';
import { Avatar, Button, KeyboardSafe, NavyHeader, Screen, SwitchRow, Tag, Text, TextField, TextInput, useTextScale, useTightForKeyboard } from '../../src/ui/kit';
import { focusRing, INPUT_RADIUS, markInk, RADIUS, statusFill, type Theme, useTheme } from '../../src/ui/theme';
import { useReserveToastSpace } from '../../src/ui/toast-space';

const MAX_OTHERS = 9; // zusammen mit mir höchstens 10 Personen
const FREQUENT_SHOWN = 7;

type Tr = ReturnType<typeof useI18n>['t'];

/** Woher ich die Person kenne; wann zuletzt, steht rechts daneben. */
function contextLine(c: FrequentContact | undefined, tr: Tr): string | undefined {
  if (!c?.lastAt) return undefined;
  if (c.direct) return tr('chat.new.direct');
  return c.via?.subject ? tr('chat.new.inNamed', { name: c.via.subject }) : tr('chat.new.inUntitled');
}

const firstName = (name: string) => name.split(/\s+/)[0] || name;

export default function NewChat() {
  const params = useLocalSearchParams<{ thema?: string; rudel?: string }>();
  const topic = params.thema === '1';
  const t = useTheme();
  const stack = useTextScale() >= 1.5;
  const tight = useTightForKeyboard();
  const tone = useGroupTone();
  const { t: tr, locale } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const dl = dateLocale(locale);
  const [search, setSearch] = useState('');
  const [title, setTitle] = useState('');
  const [subject, setSubject] = useState('');
  const [chosen, setChosen] = useState<{ id: string; name: string }[]>([]);
  const [rudelId, setRudelId] = useState<string | null>(topic ? (params.rudel ?? null) : null);
  const [adminsOnly, setAdminsOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const q = search.trim();
  const searching = q.length >= 2;
  const found = useMemberSearch(q);
  const frequent = useFrequentContacts();
  const myRudel = useMyRudel();
  const byId = useMemo(() => new Map(frequent.data.map((c) => [c.id, c])), [frequent.data]);

  const needle = q.toLowerCase();
  const matches = (name: string) => !needle || name.toLowerCase().includes(needle);
  const people = searching
    ? found.data.map((m) => ({ id: m.id, display_name: m.display_name, avatar_color: m.avatar_color, blocked: m.blocked > 0 }))
    : frequent.data.filter((c) => matches(c.display_name)).slice(0, FREQUENT_SHOWN);
  const mayTopic = useTopicGroups().ids;
  const groups = myRudel.data.filter((r) => mayTopic.has(r.id) && matches(r.name));
  const rudel = myRudel.data.find((r) => r.id === rudelId && mayTopic.has(r.id)) ?? null;
  const full = chosen.length >= MAX_OTHERS;

  const toggle = (id: string, name: string) => {
    setRudelId(null);
    setChosen((cur) => (cur.some((c) => c.id === id) ? cur.filter((c) => c.id !== id) : cur.length < MAX_OTHERS ? [...cur, { id, name }] : cur));
  };
  const pickRudel = (r: RudelRow) => {
    setChosen([]);
    setRudelId(rudel?.id === r.id ? null : r.id);
  };

  const start = async () => {
    setBusy(true);
    try {
      const id = rudel ? await createTopic(db, me, rudel.id, subject.trim(), adminsOnly) : await startDirect(db, me, chosen.map((c) => c.id), title);
      router.replace(`/chats/${id}`);
    } finally {
      setBusy(false);
    }
  };

  // Fußzeile wie im Entwurf: Hinweis, Feld und ein Knopf, dessen Text sagt, was passiert
  let note: string | null = null;
  let cta = tr('chat.new.open');
  let disabled = busy;
  let field: ReactNode = null;
  if (rudel) {
    note = fmtTerms(tr(adminsOnly ? 'chat.new.noteTopicAdmins' : 'chat.new.noteTopic', { name: rudel.name, count: rudel.member_count }), g, terms);
    cta = fmtTerms(tr('chat.new.startTopic'), g, terms);
    disabled ||= !subject.trim();
    field = (
      <>
        <TextField
          testID="dm-topic-subject"
          label={tr('chat.new.topicSubject')}
          value={subject}
          onChangeText={setSubject}
          maxLength={120}
          placeholder={tr('chat.new.topicSubjectPlaceholder')}
        />
        {/* Über der Tastatur gehört der Platz dem Betreff */}
        {tight ? null : <SwitchRow testID="dm-topic-admins-only" label={tr('rudel.topics.adminsOnly')} value={adminsOnly} onChange={setAdminsOnly} />}
      </>
    );
  } else if (topic) {
    note = fmtTerms(tr('chat.new.noteTopicPick'), g);
    cta = fmtTerms(tr('chat.new.startTopic'), g, terms);
    disabled = true;
  } else if (chosen.length === 0) {
    note = mayTopic.size ? fmtTerms(tr('chat.new.notePick'), g, terms) : tr('chat.new.subtitle');
    disabled = true;
  } else if (chosen.length === 1) {
    const name = firstName(chosen[0].name);
    const existing = byId.get(chosen[0].id)?.direct;
    if (existing) note = tr('chat.new.noteExisting', { name });
    cta = existing ? tr('chat.new.openWith', { name }) : tr('chat.new.startWith', { name });
  } else {
    cta = tr('chat.new.startMany', { count: chosen.length + 1 });
    if (full) note = fmtTerms(tr('chat.new.noteFull'), g, terms);
    field = (
      <TextField
        testID="dm-title"
        label={tr('chat.new.title')}
        help={tr('chat.new.optional')}
        value={title}
        onChangeText={setTitle}
        maxLength={120}
        placeholder={chosen.map((c) => firstName(c.name)).join(', ')}
      />
    );
  }

  const tokens = rudel ? [{ id: rudel.id, name: rudel.name, testID: `dm-chosen-rudel-${rudel.id}`, remove: () => setRudelId(null) }] : chosen.map((c) => ({ ...c, testID: `dm-chosen-${c.id}`, remove: () => toggle(c.id, c.name) }));
  const reserve = useReserveToastSpace(!tight || tokens.length > 0);
  const searchLabel = fmtTerms(tr(topic ? 'chat.new.searchGroup' : 'chat.new.searchAny'), g, terms);

  const hint = note ? (
    <Text testID="dm-note" style={{ color: t.muted, fontSize: FS.md - 1, lineHeight: 20 }}>
      {note}
    </Text>
  ) : null;

  return (
    <KeyboardSafe testID="chat-new-page" style={{ backgroundColor: t.bg }}>
      <NavyHeader title={topic ? fmtTerms(tr('chat.new.startTopic'), g, terms) : tr('chat.newChat')} onBack={() => (router.canGoBack() ? router.back() : router.replace('/chats'))} />
      <View style={[styles.band, { paddingTop: 18 }]}>
        <StepHeading>{tr(topic ? 'chat.new.headingTopic' : 'chat.new.heading')}</StepHeading>
        <SearchField t={t} label={searchLabel} placeholder={topic ? tr('chat.new.placeholder') : fmtTerms(tr('chat.new.placeholderAny'), g, terms)} value={search} onChange={setSearch} />
        {tokens.length ? (
          <View accessibilityLabel={tr('chat.new.chosenList')} style={styles.tokens}>
            {tokens.map((c) => (
              <Pressable
                key={c.id}
                testID={c.testID}
                accessibilityRole="button"
                accessibilityLabel={tr('chat.new.remove', { name: c.name })}
                onPress={c.remove}
                style={({ pressed, ...st }) => [styles.token, { backgroundColor: statusFill(t).bg }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.8 }]}
              >
                <Text numberOfLines={1} style={{ color: statusFill(t).fg, fontSize: FS.md - 1, fontWeight: '700', flexShrink: 1 }}>
                  {c.name}
                </Text>
                <X size={14} color={statusFill(t).fg} strokeWidth={2.6} />
              </Pressable>
            ))}
          </View>
        ) : null}
      </View>
      <Screen>
        {topic ? null : <View style={{ gap: 4 }}>
          <Head t={t}>{searching ? tr('chat.new.people') : tr('chat.new.frequent')}</Head>
          {!searching && !frequent.isLoading && frequent.data.length === 0 ? (
            <Text testID="dm-frequent-empty" style={{ color: t.muted, fontSize: FS.md, paddingVertical: 6 }}>
              {tr('chat.new.frequentEmpty')}
            </Text>
          ) : null}
          {people.map((m) => {
            const on = chosen.some((c) => c.id === m.id);
            const known = byId.get(m.id);
            return (
              <PickRow
                key={m.id}
                t={t}
                testID={`dm-person-${m.id}`}
                kind="checkbox"
                selected={on}
                // Blockierte Personen bleiben sichtbar, lassen sich aber nicht wählen (F-CHAT-06 AK3)
                disabled={m.blocked || (!on && full)}
                dim={!m.blocked && !on && full}
                onPress={() => toggle(m.id, m.display_name)}
                leading={<Avatar id={m.id} name={m.display_name} color={m.avatar_color} size={40} />}
                title={m.display_name}
                subtitle={contextLine(known, tr)}
                stamp={known?.lastAt ? fmtStamp(known.lastAt, dl) : undefined}
                trailing={m.blocked ? <Tag label={tr('chat.new.blocked')} tone="outline" /> : <CheckBox t={t} on={on} />}
              />
            );
          })}
        </View>}
        {groups.length ? (
          <View testID="dm-groups" style={{ gap: 4 }}>
            <Head t={t}>{searching || topic ? cap(g.other) : fmtTerms(tr('chat.new.topicsHead'), g, terms)}</Head>
            {groups.map((r) => {
              const on = rudel?.id === r.id;
              const color = tone(r.id, r.color) ?? t.primary;
              return (
                <PickRow
                  key={r.id}
                  t={t}
                  testID={`dm-rudel-${r.id}`}
                  kind="radio"
                  selected={on}
                  onPress={() => pickRudel(r)}
                  leading={<GroupAvatar id={r.id} name={r.name} color={color} size={40} />}
                  title={r.name}
                  subtitle={fmtTerms(tr('chat.new.memberCount', { count: r.member_count }), g, terms)}
                  trailing={<Radio t={t} on={on} />}
                />
              );
            })}
          </View>
        ) : null}
        {(topic ? !!q : searching && !found.isLoading && people.length === 0) && groups.length === 0 ? (
          <Text testID="dm-none-found" style={{ color: t.muted, fontSize: FS.md }}>
            {topic ? fmtTerms(tr('chat.new.noGroup'), g) : tr('chat.new.noneFound')}
          </Text>
        ) : null}
        {/* Bei großer Schrift nähme der Hinweis in der Fußleiste der Liste den Platz */}
        {stack ? hint : null}
      </Screen>
      {/* Über der Tastatur gehört der Platz den Personen: ohne Auswahl kein Fuß, mit Auswahl keiner mit Hinweis */}
      {tight && !tokens.length ? null : <View onLayout={reserve} style={[styles.footer, { borderTopColor: t.divider, backgroundColor: t.bg }]}>
        <View style={[styles.band, { paddingHorizontal: 0 }]}>
          {stack || tight ? null : hint}
          {field}
          <Button testID="dm-start" label={cta} disabled={disabled} onPress={() => void start()} style={{ minHeight: 52, alignSelf: 'stretch' }} />
        </View>
      </View>}
    </KeyboardSafe>
  );
}

function Head({ t, children }: { t: Theme; children: ReactNode }) {
  return (
    <Text accessibilityRole="header" style={{ marginTop: 8, marginBottom: 2, fontSize: FS.md - 1, fontWeight: '500', color: t.muted }}>
      {children}
    </Text>
  );
}

function SearchField({ t, label, placeholder, value, onChange }: { t: Theme; label: string; placeholder: string; value: string; onChange: (v: string) => void }) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={[styles.search, { backgroundColor: t.surface, borderColor: focused ? markInk(t) : t.border }, focused && { ...focusRing(t), outlineOffset: -1 }]}>
      <Search size={20} color={t.muted} strokeWidth={2} />
      <TextInput
        testID="dm-search"
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={t.faint}
        autoFocus
        autoCorrect={false}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        style={[{ flex: 1, minWidth: 0, minHeight: 48, color: t.text, fontSize: FS.lg }, Platform.OS === 'web' && ({ outlineStyle: 'none' } as object)]}
      />
    </View>
  );
}

function PickRow({
  t,
  testID,
  kind,
  selected,
  disabled,
  dim,
  onPress,
  leading,
  title,
  subtitle,
  stamp,
  trailing,
}: {
  t: Theme;
  testID: string;
  kind: 'checkbox' | 'radio';
  selected: boolean;
  disabled?: boolean;
  dim?: boolean;
  onPress: () => void;
  leading: ReactNode;
  title: string;
  subtitle?: string;
  /** Letzte Nachricht: heute die Uhrzeit, sonst der Tag */
  stamp?: string;
  trailing: ReactNode;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole={kind}
      accessibilityState={{ checked: selected, disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, ...st }) => [
        styles.row,
        { backgroundColor: selected ? t.surface2 : 'transparent' },
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.8 },
        dim && { opacity: 0.45 },
      ]}
    >
      {leading}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{title}</Text>
        {subtitle ? (
          <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
            {subtitle}
          </Text>
        ) : null}
      </View>
      {stamp ? <Text style={{ fontSize: FS.xs + 1, color: t.muted, fontVariant: ['tabular-nums'] }}>{stamp}</Text> : null}
      {trailing}
    </Pressable>
  );
}

function CheckBox({ t, on }: { t: Theme; on: boolean }) {
  return (
    <View style={[styles.box, on ? { backgroundColor: t.primary } : { borderWidth: 2, borderColor: t.faint }]}>
      {on ? <Check size={16} color={t.onPrimary} strokeWidth={3} /> : null}
    </View>
  );
}

function Radio({ t, on }: { t: Theme; on: boolean }) {
  return <View style={[styles.radio, on ? { borderWidth: 7, borderColor: t.dark ? t.accent : t.primary } : { borderWidth: 2, borderColor: t.faint }]} />;
}

const styles = StyleSheet.create({
  band: { width: '100%', maxWidth: 960, alignSelf: 'center', paddingHorizontal: 16, gap: 10 },
  search: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52, paddingHorizontal: 14, borderRadius: INPUT_RADIUS, borderWidth: 1 },
  tokens: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  token: { minHeight: 44, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 12, paddingRight: 10, borderRadius: RADIUS },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, paddingHorizontal: 10, marginHorizontal: -10, borderRadius: RADIUS },
  box: { width: 26, height: 26, borderRadius: RADIUS, alignItems: 'center', justifyContent: 'center' },
  radio: { width: 22, height: 22, borderRadius: 11 },
  footer: { borderTopWidth: 1, paddingTop: 12, paddingBottom: 16, paddingHorizontal: 16 },
});
