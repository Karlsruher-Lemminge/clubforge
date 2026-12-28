/** „…“ im Kopf der Terminseite: was nur Verantwortliche und selten brauchen (Bearbeiten, Anhängen, Änderungsverlauf). */
import { router } from 'expo-router';
import { useState } from 'react';
import { Platform } from 'react-native';

import { useAllTerms } from '../../club-config';
import type { OccurrenceRow } from '../../data';
import { useI18n } from '../../i18n';
import { History, MoreHorizontal, Paperclip, Pencil } from '../icons';
import { Group, IconButton, ListRow } from '../kit';
import type { OccurrenceFiles } from '../occurrence-attachments';
import { Sheet } from '../sheet';
import { useTheme } from '../theme';
import { HistoryEntries } from './history';

/** iOS zeigt die Dateiauswahl erst, wenn unser Blatt ganz weg ist */
const SHEET_GONE_MS = 400;

export function OccurrenceMenu({ o, files }: { o: OccurrenceRow; files: OccurrenceFiles }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const E = useAllTerms().event;
  const [view, setView] = useState<'main' | 'history' | null>(null);
  const close = () => setView(null);
  return (
    <>
      <IconButton testID="occ-menu" icon={MoreHorizontal} label={tr('calendar.detail.more')} onNavy onPress={() => setView('main')} />
      {view === 'main' ? (
        <Sheet testID="occ-menu-sheet" onClose={close} title={o.title} background={t.bg}>
          <Group>
            <ListRow
              testID="occ-edit"
              icon={Pencil}
              title={tr('calendar.editOne', { one: E.one })}
              onPress={() => {
                close();
                router.push(`/events/edit/${o.id}`);
              }}
            />
            {files.canAttach ? (
              <ListRow
                testID="occurrence-attach"
                icon={Paperclip}
                title={tr('attachments.attachOrRoute')}
                chevron={false}
                onPress={files.blocked ? undefined : () => {
                  close();
                  // Im Browser gleich: Die Dateiauswahl öffnet sich nur aus dem Tippen heraus
                  if (Platform.OS === 'web') files.attach();
                  else setTimeout(files.attach, SHEET_GONE_MS);
                }}
              />
            ) : null}
            <ListRow testID="occ-history" icon={History} title={tr('calendar.history.title')} onPress={() => setView('history')} />
          </Group>
        </Sheet>
      ) : null}
      {view === 'history' ? (
        <Sheet testID="occ-history-sheet" onClose={close} title={tr('calendar.history.title')}>
          <HistoryEntries occurrenceId={o.id} allDay={!!o.all_day} />
        </Sheet>
      ) : null}
    </>
  );
}
