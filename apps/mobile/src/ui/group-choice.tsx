/**
 * Gruppen für einen Termin wählen. Wenige stehen alle als Knöpfe da; ab elf nur die gewählten und die zuletzt
 * verwendeten, alle übrigen in einem Blatt mit Suche.
 */
import { cap, matchesWords } from '@clubforge/core';
import { useState } from 'react';
import { View } from 'react-native';

import { useTerms } from '../clubs/branding';
import { type RudelRow, useRecentRudel } from '../data';
import { useGroupTone } from '../group-tones';
import { useI18n } from '../i18n';
import { CheckRow } from './admin-forms';
import { FS } from './fonts';
import { GroupAvatar } from './group-icon';
import { Button, Group, Text } from './kit';
import { SearchField } from './search-field';
import { Sheet } from './sheet';
import { useTheme } from './theme';

/** So viele Gruppen stehen vollständig als Knöpfe da */
const ALL_AS_CHIPS = 10;
const RECENT_SHOWN = 4;

export function GroupChoice({ groups, value, onChange, chip }: {
  groups: RudelRow[];
  value: string[];
  onChange: (ids: string[]) => void;
  chip: (r: RudelRow, selected: boolean, onPress: () => void) => React.ReactNode;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const used = useRecentRudel();
  const [open, setOpen] = useState(false);
  const wrap = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 6, alignItems: 'center' as const };
  const flip = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  const chips = (list: RudelRow[]) => <View style={wrap}>{list.map((r) => chip(r, value.includes(r.id), () => flip(r.id)))}</View>;
  if (groups.length <= ALL_AS_CHIPS) return chips(groups);

  const byId = new Map(groups.map((r) => [r.id, r]));
  const pick = (ids: string[]) => ids.map((id) => byId.get(id)).filter((r): r is RudelRow => !!r);
  const chosen = pick(value);
  const recent = pick(used).slice(0, RECENT_SHOWN);
  const offered = recent.filter((r) => !value.includes(r.id));
  return (
    <View style={{ gap: 8 }}>
      {chosen.length ? chips(chosen) : null}
      {offered.length ? (
        <>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.form.recentGroups')}</Text>
          {chips(offered)}
        </>
      ) : null}
      <View style={{ alignSelf: 'flex-start' }}>
        <Button testID="ev-rudel-all" kind="secondary" label={tr('calendar.form.allGroups', { count: groups.length, other: g.other })} onPress={() => setOpen(true)} />
      </View>
      {open ? (
        <GroupSheet
          groups={groups}
          recent={recent}
          value={value}
          onClose={() => setOpen(false)}
          onDone={(ids) => {
            onChange(ids);
            setOpen(false);
          }}
        />
      ) : null}
    </View>
  );
}

/** Ankreuzen gilt erst mit „Übernehmen“; Schließen lässt die Wahl, wie sie war. */
function GroupSheet({ groups, recent, value, onClose, onDone }: { groups: RudelRow[]; recent: RudelRow[]; value: string[]; onClose: () => void; onDone: (ids: string[]) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const tone = useGroupTone();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState(value);
  const flip = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const sorted = [...groups].sort((a, b) => a.name.localeCompare(b.name));
  const hits = sorted.filter((r) => matchesWords(`${r.name} ${r.department_name ?? ''}`, q));
  const rows = (list: RudelRow[], testID: string) => (
    <Group>
      {list.map((r) => (
        <CheckRow
          key={r.id}
          testID={`${testID}-${r.id}`}
          label={r.name}
          leading={<GroupAvatar id={r.id} name={r.name} color={tone(r.id, r.color)} size={36} />}
          checked={picked.includes(r.id)}
          onChange={() => flip(r.id)}
        />
      ))}
    </Group>
  );
  const head = (text: string) => <Text accessibilityRole="header" style={{ fontSize: FS.sm, color: t.muted }}>{text}</Text>;
  return (
    <Sheet
      testID="ev-rudel-sheet"
      title={tr('calendar.form.pickGroups', { other: g.other })}
      onClose={onClose}
      background={t.bg}
      footer={<Button testID="ev-rudel-done" label={tr('calendar.form.takeGroups', { count: picked.length })} onPress={() => onDone(picked)} />}
    >
      <SearchField testID="ev-rudel-search" value={q} onChange={setQ} label={tr('admin.form.searchGroups', { groups: cap(g.other) })} placeholder={tr('admin.form.searchPlaceholder')} />
      {recent.length && !q.trim() ? (
        <>
          {head(tr('calendar.form.recentGroups'))}
          {rows(recent, 'ev-rudel-recent')}
          {head(tr('calendar.form.everyGroup', { other: g.other }))}
        </>
      ) : null}
      {hits.length ? rows(hits, 'ev-rudel-row') : <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('admin.form.noHits')}</Text>}
    </Sheet>
  );
}
