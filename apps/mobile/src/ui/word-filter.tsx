/** Verwaltung › Meldungen: Wortfilter an/aus, eigene Wörter, Wörter der Grundliste abschalten. Die Liste kommt über REST, nie über den Sync. */
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useI18n } from '../i18n';
import { useSession } from '../session';
import { useAdminAction } from './admin';
import { Topic, UnsavedBar, useDraft } from './admin-forms';
import { FS } from './fonts';
import { Button, Chip, Switch, Text, TextField } from './kit';
import { useTheme } from './theme';

interface WordFilter {
  enabled: boolean;
  base: string[];
  extra: string[];
  disabled: string[];
}

const wordsOf = (text: string) => text.split(/[\n,;]/).map((w) => w.trim()).filter(Boolean);

/** Eine Zeile unter „Regeln und Filter“: Der Schalter gilt sofort, die Wörter speichert die Leiste am unteren Rand. */
export function WordFilterTopic({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const a = useAdminAction();
  const { wrap } = a;
  const [filter, setFilter] = useState<WordFilter | null>(null);
  const draft = useDraft({ extra: (filter?.extra ?? []).join('\n'), disabled: filter?.disabled ?? [] });
  const { extra, disabled } = draft.value;
  // Zugeklappt: Niemand soll die Grundliste lesen müssen, um ein eigenes Wort zu ergänzen
  const [showBase, setShowBase] = useState(false);
  useEffect(() => {
    void wrap(() => auth.apiGet<WordFilter>('/api/v1/admin/word-filter')).then((f) => f && setFilter(f));
  }, [auth, wrap]);

  // Der Schalter nimmt offene Wörter nicht mit
  const send = async (next: WordFilter) => {
    const ok = await a.run('word_filter.set', { enabled: next.enabled, extra: next.extra, disabled: next.disabled }, tr('admin.saved'));
    if (ok) setFilter(next);
    return !!ok;
  };
  const base = filter ? filter.base.filter((w) => !filter.disabled.includes(w)).length : 0;
  const sub = filter
    ? [tr('admin.reports.filterBase', { count: base }), filter.extra.length ? tr('admin.reports.filterOwn', { count: filter.extra.length }) : tr('admin.reports.filterNoOwn')].join(', ')
    : undefined;
  return (
    <Topic
      testID="word-filter"
      title={tr('content.filter.title')}
      sub={draft.dirty && !open ? tr('admin.form.unsaved') : sub}
      open={open}
      onToggle={onToggle}
      action={tr('admin.reports.changeWords')}
      trailing={filter ? <Switch testID="filter-enabled" label={tr('content.filter.enabled')} value={filter.enabled} disabled={a.busy} onChange={(enabled) => void send({ ...filter, enabled })} /> : null}
    >
      <View style={{ gap: 12 }}>
        {filter ? (
          <>
            <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{`${tr('content.filter.enabled')}. ${tr('content.filter.help')}`}</Text>
            <TextField testID="filter-extra" label={tr('content.filter.extra')} help={tr('content.filter.extraHelp')} value={extra} onChangeText={(v) => draft.set((d) => ({ ...d, extra: v }))} multiline style={{ minHeight: 96 }} />
            <View style={{ alignSelf: 'flex-start' }}>
              <Button testID="filter-base-toggle" kind="ghost" label={showBase ? tr('content.filter.baseHide') : tr('content.filter.baseShow', { count: filter.base.length })} onPress={() => setShowBase(!showBase)} />
            </View>
            {showBase ? (
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('content.filter.baseHelp')}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {filter.base.map((w) => {
                    const off = disabled.includes(w);
                    return <Chip key={w} testID={`filter-base-${w}`} label={w} selected={!off} onPress={() => draft.set((d) => ({ ...d, disabled: off ? d.disabled.filter((x) => x !== w) : [...d.disabled, w] }))} />;
                  })}
                </View>
              </View>
            ) : null}
            <UnsavedBar testID="filter-save" dirty={draft.dirty} busy={a.busy} onDiscard={draft.reset} onSave={() => void send({ ...filter, extra: wordsOf(extra), disabled }).then((ok) => ok && draft.reset())} />
          </>
        ) : null}
        {a.error ? <Text testID="filter-error" style={{ fontSize: FS.sm, color: t.danger }}>{a.error}</Text> : null}
        {a.done ? <Text testID="filter-saved" accessibilityLiveRegion="polite" style={{ fontSize: FS.sm + 1, color: t.goingInk }}>{a.done}</Text> : null}
      </View>
    </Topic>
  );
}
