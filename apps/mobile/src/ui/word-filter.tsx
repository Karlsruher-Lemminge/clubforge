/** Verwaltung › Meldungen: Wortfilter an/aus, eigene Wörter, Wörter der Grundliste abschalten. Die Liste kommt über REST, nie über den Sync. */
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useI18n } from '../i18n';
import { useSession } from '../session';
import { useAdminAction } from './admin';
import { FS } from './fonts';
import { Button, Chip, Section, SwitchRow, Text, TextField } from './kit';
import { accentText, useTheme } from './theme';

interface WordFilter {
  enabled: boolean;
  base: string[];
  extra: string[];
  disabled: string[];
}

export function WordFilterCard() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const a = useAdminAction();
  const { wrap } = a;
  const [filter, setFilter] = useState<WordFilter | null>(null);
  const [extra, setExtra] = useState('');
  // Zugeklappt: Niemand soll die Grundliste lesen müssen, um ein eigenes Wort zu ergänzen
  const [open, setOpen] = useState(false);
  useEffect(() => {
    void wrap(() => auth.apiGet<WordFilter>('/api/v1/admin/word-filter')).then((f) => {
      if (!f) return;
      setFilter(f);
      setExtra(f.extra.join('\n'));
    });
  }, [auth, wrap]);

  const save = async (next: WordFilter) => {
    const words = extra.split(/[\n,;]/).map((w) => w.trim()).filter(Boolean);
    const saved = await a.run('word_filter.set', { enabled: next.enabled, extra: words, disabled: next.disabled }, tr('admin.saved'));
    if (saved) setFilter({ ...next, extra: words });
  };
  return (
    <Section title={tr('content.filter.title')} testID="word-filter">
      <View style={{ gap: 12 }}>
        {filter ? (
          <>
            <SwitchRow testID="filter-enabled" label={tr('content.filter.enabled')} help={tr('content.filter.help')} value={filter.enabled} onChange={(enabled) => void save({ ...filter, enabled })} />
            <TextField testID="filter-extra" label={tr('content.filter.extra')} help={tr('content.filter.extraHelp')} value={extra} onChangeText={setExtra} multiline style={{ minHeight: 96 }} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              <Button testID="filter-save" label={tr('common.save')} disabled={a.busy} onPress={() => void save(filter)} />
              <Button testID="filter-base-toggle" kind="ghost" label={open ? tr('content.filter.baseHide') : tr('content.filter.baseShow', { count: filter.base.length })} onPress={() => setOpen(!open)} />
            </View>
            {open ? (
              <View style={{ gap: 8 }}>
                <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('content.filter.baseHelp')}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {filter.base.map((w) => {
                    const off = filter.disabled.includes(w);
                    return (
                      <Chip
                        key={w}
                        testID={`filter-base-${w}`}
                        label={w}
                        selected={!off}
                        onPress={() => setFilter({ ...filter, disabled: off ? filter.disabled.filter((x) => x !== w) : [...filter.disabled, w] })}
                      />
                    );
                  })}
                </View>
              </View>
            ) : null}
          </>
        ) : null}
        {a.error ? <Text testID="filter-error" style={{ fontSize: FS.sm, color: t.danger }}>{a.error}</Text> : null}
        {a.done ? <Text testID="filter-saved" accessibilityLiveRegion="polite" style={{ fontSize: FS.sm + 1, color: accentText(t) }}>{a.done}</Text> : null}
      </View>
    </Section>
  );
}
