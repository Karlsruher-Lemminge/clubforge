/**
 * Verwaltung › Suche (F-ADM-08): Synonyme des Vereins (eine Gruppe je Zeile, Wörter mit Komma) und Neuindizierung.
 * Synonyme erweitern die Suchanfrage auf dem Server: „rad“ findet mit „rad, fahrrad, radsport“ auch „Fahrrad“.
 */
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useClubConfig } from '../../src/club-config';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Section, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

const WORD = /^[\wäöüß-]{2,40}$/;

function parse(text: string): { groups: string[][]; bad: string | null } {
  const groups: string[][] = [];
  for (const line of text.split('\n')) {
    const words = [...new Set(line.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean))];
    if (!words.length) continue;
    const wrong = words.find((w) => !WORD.test(w));
    if (wrong) return { groups, bad: `„${wrong}“: nur ein Wort aus Buchstaben, Ziffern oder Bindestrich` };
    if (words.length < 2 || words.length > 10) return { groups, bad: `„${line.trim()}“: 2 bis 10 Wörter je Zeile` };
    groups.push(words);
  }
  return { groups, bad: groups.length > 200 ? 'Höchstens 200 Zeilen' : null };
}

export default function AdminSearch() {
  const t = useTheme();
  const cfg = useClubConfig();
  const a = useAdminAction();
  const [text, setText] = useState('');
  useEffect(() => setText((cfg.search?.synonyms ?? []).map((g) => g.join(', ')).join('\n')), [cfg.search]);
  const { groups, bad } = parse(text);
  return (
    <AdminPage testID="admin-search" title="Suche" subtitle="Synonyme und Neuindizierung" action={a}>
      <Section title="Synonyme" testID="synonyms">
        <TextField testID="synonyms-text" label="Eine Gruppe je Zeile, Wörter mit Komma getrennt" value={text} onChangeText={setText} multiline placeholder={'rad, fahrrad, radsport\nschwimmen, bahnen'} autoCapitalize="none" />
        {bad ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{bad}</Text> : null}
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="synonyms-save" label="Speichern" disabled={!!bad || a.busy} onPress={() => void a.save('search', { synonyms: groups }, 'Synonyme gespeichert.')} />
        </View>
      </Section>
      <Section title="Neuindizierung" testID="reindex">
        <Hint>Baut die Suchindizes für Termine, Nachrichten und Neuigkeiten neu auf. Nur nötig, wenn Treffer fehlen; dauert bei großen Vereinen einige Sekunden.</Hint>
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="reindex-run" kind="secondary" label="Jetzt neu indizieren" disabled={a.busy} onPress={() => void a.run('search.reindex', {}, 'Suchindizes neu aufgebaut.')} />
        </View>
      </Section>
    </AdminPage>
  );
}
