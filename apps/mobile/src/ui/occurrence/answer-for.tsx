/**
 * Für andere zu- oder absagen (F-RSVP-01): Verantwortliche wählen eine Person und tippen ihre Antwort, etwa nach einem Anruf.
 * Der Server prüft Recht und Zielgruppe; Anmeldefrist und Zusagebeginn gelten für sie nicht. Die Person bekommt Bescheid.
 */
import { answerState, type CommitmentStatus, setCommitment, statusLabel } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useState } from 'react';
import { View } from 'react-native';

import { type OccurrenceRow, useAnswerFor } from '../../data';
import { useI18n } from '../../i18n';
import { useMe } from '../../session';
import { FS } from '../fonts';
import { ChevronLeft } from '../icons';
import { AnswerBar, Avatar, Button, Group, IconButton, ListRow, Text, TextField } from '../kit';
import { Sheet } from '../sheet';
import { useTheme } from '../theme';

/** Frist und Zusagebeginn liegen damit nie in der Vergangenheit bzw. Zukunft: Für Verantwortliche zählen beide nicht. */
const NO_LIMITS = new Date(0).toISOString();

export function AnswerFor({ o }: { o: OccurrenceRow }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<{ id: string; name: string } | null>(null);
  const { data: people, isLoading } = useAnswerFor(o.id, picked ? picked.name : q.trim());
  const person = picked && people.find((p) => p.id === picked.id);
  const close = () => {
    setOpen(false);
    setPicked(null);
    setQ('');
  };
  const answer = (p: { status: string | null; waitlist_pos: number | null } | null | undefined) =>
    !p?.status ? tr('calendar.answerFor.noReply') : p.status === 'waitlist' ? tr('calendar.waitlistPlace', { pos: p.waitlist_pos ?? '' }) : statusLabel(p.status, locale);
  const state = answerState({ ...o, my_status: (person?.status ?? null) as OccurrenceRow['my_status'], rsvp_opens_at: null }, NO_LIMITS);
  return (
    <>
      <Button testID="answer-for" kind="secondary" label={tr('calendar.answerFor.open')} onPress={() => setOpen(true)} />
      {open ? (
        <Sheet
          testID="answer-for-sheet"
          title={picked ? picked.name : tr('calendar.answerFor.open')}
          onClose={close}
          background={t.bg}
          leading={picked ? <IconButton testID="answer-for-back" icon={ChevronLeft} label={tr('common.back')} onPress={() => setPicked(null)} /> : undefined}
        >
          <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>{tr('calendar.answerFor.help')}</Text>
          {picked ? (
            <View style={{ gap: 10 }}>
              <Text testID="answer-for-status" accessibilityLiveRegion="polite" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
                {answer(person)}
              </Text>
              <AnswerBar
                size="large"
                testIDPrefix="answer-for"
                label={tr('calendar.answerFor.answerOf', { name: picked.name })}
                options={state.options}
                value={person?.status}
                full={state.waitlist}
                note={state.reason === 'full' ? tr('home.answers.full') : undefined}
                isDisabled={(s) => !state.enabled.has(s as CommitmentStatus)}
                onSelect={(s) => void setCommitment(db, me, o.id, s as CommitmentStatus, picked.id)}
              />
            </View>
          ) : (
            <>
              <TextField testID="answer-for-search" label={tr('calendar.answerFor.search')} placeholder={tr('calendar.answerFor.placeholder')} value={q} onChangeText={setQ} autoCorrect={false} />
              {people.length ? (
                <Group>
                  {people.map((p) => (
                    <ListRow
                      key={p.id}
                      testID={`answer-for-${p.id}`}
                      leading={<Avatar id={p.id} name={p.display_name} color={p.avatar_color} size={36} />}
                      title={p.display_name}
                      subtitle={answer(p)}
                      onPress={() => setPicked({ id: p.id, name: p.display_name })}
                    />
                  ))}
                </Group>
              ) : isLoading ? null : (
                <Text style={{ fontSize: FS.md, color: t.muted }}>{tr(q.trim() ? 'calendar.answerFor.none' : 'calendar.answerFor.startSearch')}</Text>
              )}
            </>
          )}
        </Sheet>
      ) : null}
    </>
  );
}
