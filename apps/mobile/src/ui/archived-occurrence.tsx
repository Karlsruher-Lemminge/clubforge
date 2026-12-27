/**
 * Termin, der nicht auf dem Gerät liegt (älter als das Sync-Fenster, Suchtreffer, Link): online vom Server gelesen
 * (archive.ts) und nur zum Nachlesen gezeigt, ohne Zusage, Chat und Anhänge. Gibt es ihn nicht oder darf ich ihn nicht
 * sehen, bleibt es bei der allgemeinen Erklärung (`NotVisibleEvent`).
 */
import { dateLocale, fmtDay, fmtDayLong, fmtTime, localDate, placeLabel, statusLabel } from '@clubforge/core';
import { View } from 'react-native';

import { type ArchivedOccurrence, useArchivedOccurrence } from '../archive';
import { useAllTerms } from '../club-config';
import { eventGroups } from '../data';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { NotVisibleEvent } from './calendar-groups';
import { FS } from './fonts';
import { History, MapPin, Users, WifiOff } from './icons';
import { PersonRow } from './guests';
import { Avatar, Body, CONTROL_TEXT_MAX, EmptyState, Group, GroupChips, Loading, NavyHeader, Screen, StatusPill, Tag, Text } from './kit';
import { CardRow } from './occurrence/rows';
import { useTheme } from './theme';

/** Der ganze Bildschirm samt Kopf: Titel und Zeit stehen dort wie bei jedem Termin. */
export function ArchivedOccurrenceView({ id, onBack }: { id: string; onBack: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const E = useAllTerms().event;
  const { occurrence: o, state } = useArchivedOccurrence(id, true);
  if (!o)
    return (
      <>
        <NavyHeader onBack={onBack} backLabel={tr('common.back')} />
        {state === 'loading' ? (
          <Loading label={tr('common.loading')} />
        ) : state === 'missing' ? (
          <NotVisibleEvent />
        ) : (
          <EmptyState testID={`archive-detail-${state}`} icon={state === 'offline' ? WifiOff : History} title={tr(state === 'offline' ? 'calendar.archive.offlineTitle' : 'calendar.archive.errorTitle')}>
            {tr(state === 'offline' ? 'calendar.archive.detailOffline' : 'calendar.archive.error', { events: E.other })}
          </EmptyState>
        )}
      </>
    );
  const sameDay = localDate(o.start_at) === localDate(o.end_at);
  const until = sameDay ? tr('calendar.detail.until', { time: fmtTime(o.end_at, dl) }) : tr('calendar.detail.untilDay', { day: fmtDay(o.end_at, dl), time: fmtTime(o.end_at, dl) });
  const groups = eventGroups({ groups: JSON.stringify(o.groups ?? []) });
  const count = o.going + o.guests;
  const place = placeLabel(o, tr('calendar.video.name'));
  const struck = o.cancelled_at ? 'line-through' : 'none';
  return (
    <View testID="archived-occurrence" style={{ flex: 1 }}>
      <NavyHeader
        onBack={onBack}
        backLabel={tr('common.back')}
        title={o.title}
        titleStyle={{ textDecorationLine: struck }}
        subtitle={
          <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.md - 1, color: t.mutedOnNavy, fontVariant: ['tabular-nums'], textDecorationLine: struck }}>
            {/* Im Archiv immer mit Jahr */}
            {`${fmtDayLong(o.start_at, dl, 'always')}, ${fmtTime(o.start_at, dl)} ${until}`}
          </Text>
        }
      />
      <Screen>
        <View style={{ gap: 14 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <History size={15} color={t.muted} strokeWidth={2} />
            <Text testID="archived-note" style={{ flexShrink: 1, fontSize: FS.sm, color: t.muted }}>
              {tr('calendar.archive.note')}
            </Text>
          </View>
          {o.cancelled_at ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <StatusPill label={o.cancel_reason ? tr('calendar.cancelledReason', { reason: o.cancel_reason }) : tr('calendar.cancelled')} color={t.danger} />
            </View>
          ) : null}
          <GroupChips testID="occ-groups" groups={groups} />
          {place || (!o.cancelled_at && (count || o.my_status)) ? (
            <Group>
              {place ? <CardRow icon={MapPin} title={place} /> : null}
              {!o.cancelled_at && (count || o.my_status) ? (
                <CardRow
                  icon={Users}
                  title={tr('calendar.goingCount', { count })}
                  subtitle={o.attendance ? <Text testID="archived-attendance" style={{ fontSize: FS.sm, color: t.muted }}>{tr('attendance.archived', o.attendance)}</Text> : undefined}
                  trailing={o.my_status ? <Tag testID={`archived-status-${o.my_status}`} tone={o.my_status === 'going' ? 'chip' : 'outline'} label={statusLabel(o.my_status, locale)} /> : null}
                />
              ) : null}
            </Group>
          ) : null}
          {o.description ? <Body>{o.description}</Body> : null}
          {o.cancelled_at ? null : <ArchivedParticipants o={o} />}
        </View>
      </Screen>
    </View>
  );
}

const tone = (s: string) => (s === 'going' ? 'chip' : s === 'maybe' ? 'muted' : s === 'waitlist' ? 'dashed' : 'outline');

/** Teilnehmende wie im Termin auf dem Gerät, ohne Einklappen und Export; verborgen bei „nur für Verantwortliche“. */
function ArchivedParticipants({ o }: { o: ArchivedOccurrence }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const me = useMe();
  const people = o.participants ?? [];
  const guests = o.guest_list ?? [];
  if (!o.participants_hidden && !people.length) return null;
  return (
    <View style={{ gap: 4, marginTop: 8 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text, minHeight: 32 }}>
        {o.participants_hidden ? tr('calendar.participants') : tr('calendar.participantsCount', { count: people.length })}
      </Text>
      {o.participants_hidden ? (
        <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('calendar.listHidden')}</Text>
      ) : (
        <View testID="archived-participants">
          {people.map((p) => {
            const name = p.display_name ?? tr('calendar.formerMember');
            return (
              <PersonRow
                key={p.member_id}
                avatar={<Avatar id={p.member_id} name={p.display_name} color={p.avatar_color} size={36} />}
                name={p.member_id === me ? tr('calendar.detail.you', { name }) : name}
                note={p.comment}
                trailing={<Tag tone={tone(p.status)} label={p.status === 'waitlist' ? tr('calendar.waitlistPos', { pos: p.waitlist_pos ?? '' }) : statusLabel(p.status, locale)} />}
              />
            );
          })}
          {guests.map((g) => (
            <PersonRow
              key={g.id}
              avatar={<Avatar name={g.name} size={36} />}
              name={g.name}
              note={`${tr('guests.of', { host: g.host_name ?? tr('guests.formerMember') })}${g.host_status === 'waitlist' ? `, ${statusLabel('waitlist', locale)}` : ''}${g.note ? `, ${g.note}` : ''}`}
              trailing={<Tag tone="outline" label={tr('guests.tag')} />}
            />
          ))}
        </View>
      )}
    </View>
  );
}
