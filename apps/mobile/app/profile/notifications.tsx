/**
 * Profil › Benachrichtigungen (F-NOT-02 AK1, F-NOT-04): drei Stufen über der Regel-Matrix, dazu Ruhezeit und
 * Mail-Überblick. Die Matrix selbst steht unter „Einzeln anpassen“.
 */
import {
  availableLevels,
  dateLocale,
  type DigestFrequency,
  detectLevel,
  effectiveChannel,
  fmtTerms,
  fmtWall,
  hasClubDefaults,
  HM,
  isCustom,
  type MatrixGroup,
  type MatrixRow,
  type NotificationChannel,
  type NotificationLevel,
  type PrefRow,
  resetNotificationPref,
  setDigest,
  setNotificationLevel,
  setQuietHours,
  toggleNotificationChannel,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, Pressable, View, type ViewStyle } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useNotificationPrefs, useQuietHours } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useNotificationMatrix } from '../../src/notification-summary';
import { usePushHere } from '../../src/push-here';
import { useMe } from '../../src/session';
import { TimeField } from '../../src/ui/date-field';
import { useMySetting } from '../../src/ui/digest';
import { FS } from '../../src/ui/fonts';
import { Check, ChevronDown, ChevronUp } from '../../src/ui/icons';
import { Button, DetailScreen, Group, Section, Segmented, SwitchRow, Tag, Text } from '../../src/ui/kit';
import { ChoiceGrid } from '../../src/ui/profile-kit';
import { CARD_RADIUS, focusRing, useChoiceLook, useTheme } from '../../src/ui/theme';

const CHANNELS: NotificationChannel[] = ['push', 'mail', 'bell'];
type PressState = { pressed: boolean; focused?: boolean };
const CHANNEL_BOX: ViewStyle = {
  flexGrow: 1,
  flexBasis: 0,
  minWidth: 90,
  minHeight: 44,
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  paddingHorizontal: 6,
  borderRadius: CARD_RADIUS,
  borderWidth: 1,
};

/** Eine Zeile der Matrix: drei Schalter; abweichend vom Standard ist am Zusatz „geändert“ erkennbar. */
function MatrixLine({ rule, pref, me }: { rule: MatrixRow; pref: PrefRow | undefined; me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const choice = useChoiceLook();
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const custom = CHANNELS.some((id) => isCustom(pref, id));
  const toggle = (channel: NotificationChannel) => void toggleNotificationChannel(db, me, rule, channel);
  const label = fmtTerms(tr(`notify.${rule.key}`), g, terms);
  return (
    <View testID={`pref-${rule.key}`} style={{ gap: 8, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: t.divider }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text, lineHeight: 20 }}>{label}</Text>
          {rule.hint ? <Text style={{ fontSize: FS.sm - 1, color: t.muted, lineHeight: 17 }}>{fmtTerms(tr(`notify.hint.${rule.key}`), g, terms)}</Text> : null}
          {custom ? (
            <View style={{ marginTop: 4 }}>
              <Tag testID={`pref-${rule.key}-changed`} tone="outline" label={tr('notify.screen.changed')} />
            </View>
          ) : null}
        </View>
        {custom ? (
          <Button
            testID={`pref-${rule.key}-reset`}
            kind="secondary"
            style={{ minHeight: 44, paddingVertical: 2, paddingHorizontal: 8 }}
            label={tr('notify.screen.reset')}
            onPress={() => void resetNotificationPref(db, me, rule.key)}
          />
        ) : null}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {CHANNELS.map((id) => {
          const channel = tr(`notify.channel.${id}`);
          if (rule.forced === id) {
            // Nicht abschaltbar (Neuigkeit „Wichtig“): gefüllt als Hinweis statt als Schalter
            return (
              <View
                key={id}
                testID={`pref-${rule.key}-${id}-forced`}
                accessibilityLabel={tr('notify.alwaysLine', { label: channel })}
                style={[CHANNEL_BOX, { backgroundColor: t.surface2, borderColor: t.border, borderStyle: 'dashed' }]}
              >
                <Text numberOfLines={1} style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>
                  {tr('notify.alwaysChip', { label: channel })}
                </Text>
              </View>
            );
          }
          const on = effectiveChannel(rule, pref, id);
          const look = choice(on, t.muted);
          return (
            <Pressable
              key={id}
              testID={`pref-${rule.key}-${id}`}
              onPress={() => toggle(id)}
              accessibilityRole="switch"
              accessibilityLabel={`${channel}: ${label}`}
              accessibilityState={{ checked: on, selected: on }}
              style={(s) => {
                const st = s as PressState;
                return [
                  CHANNEL_BOX,
                  look.box,
                  st.focused ? focusRing(t) : null,
                  { opacity: st.pressed ? 0.8 : 1 },
                ];
              }}
            >
              {/* gewählt = Haken, aus ohne Symbol */}
              {on ? <Check size={15} color={look.ink} strokeWidth={3} /> : null}
              <Text numberOfLines={1} style={{ fontSize: FS.sm, fontWeight: look.weight, color: look.ink }}>
                {channel}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Leertaste für Rollen, bei denen react-native-web nur die Eingabetaste kennt. */
const onSpace = (run: () => void) =>
  (Platform.OS === 'web' ? { onKeyDown: (e: { key: string; preventDefault: () => void }) => e.key === ' ' && (e.preventDefault(), run()) } : {}) as object;

/**
 * Drei Stufen. `matrix` bestimmt die angezeigte Stufe (nur Regeln eingeschalteter Module), `all` wird geschrieben: Schaltet
 * der Verein ein Modul wieder ein, passt es zur gewählten Stufe. Eigenes wird erst nach einem Hinweis ersetzt.
 */
function Levels({ me, matrix, all, prefs, ready }: { me: string; matrix: MatrixRow[]; all: MatrixRow[]; prefs: PrefRow[]; ready: boolean }) {
  const db = usePowerSync();
  const t = useTheme();
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const [asked, setAsked] = useState<NotificationLevel | null>(null);
  const current = ready ? detectLevel(matrix, prefs) : null;
  const custom = ready && current === null;
  const apply = (level: NotificationLevel) => {
    setAsked(null);
    void setNotificationLevel(db, me, all, level);
  };
  const pick = (level: NotificationLevel) => {
    if (!ready || level === current) return setAsked(null);
    if (detectLevel(all, prefs) === null) setAsked(level);
    else apply(level);
  };
  const line = (key: string, title: string, body: string, on: boolean, onPress?: () => void) => (
    <Pressable
      key={key}
      testID={`level-${key}`}
      role="radio"
      aria-checked={on}
      aria-label={`${title}. ${body}`}
      disabled={!onPress}
      onPress={onPress}
      {...(onPress ? onSpace(onPress) : {})}
      style={(s) => {
        const st = s as PressState;
        return [{ flexDirection: 'row', gap: 12, paddingHorizontal: 14, paddingVertical: 12, minHeight: 44 }, st.focused ? { ...focusRing(t), outlineOffset: -2 } : null, { opacity: st.pressed ? 0.8 : 1 }];
      }}
    >
      <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: on ? 7 : 2, borderColor: on ? t.text : t.muted, flexShrink: 0 }} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{title}</Text>
        <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{body}</Text>
      </View>
    </Pressable>
  );
  return (
    <Section title={tr('notify.level.title')}>
      <View testID="notification-levels" role="radiogroup" aria-label={tr('notify.level.title')}>
        <Group>
          {availableLevels(all).map((level) => {
            const body = level === 'default' && hasClubDefaults(all) ? tr('notify.level.clubBody') : fmtTerms(tr(`notify.level.${level}.body`), g, terms);
            return line(level, tr(`notify.level.${level}.title`), body, current === level, () => pick(level));
          })}
          {custom ? line('custom', tr('notify.level.custom'), tr('notify.level.customBody'), true) : null}
        </Group>
      </View>
      {asked ? (
        <View testID="level-confirm" role="alert" style={{ gap: 10, padding: 14, borderRadius: CARD_RADIUS, backgroundColor: t.surface2 }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('notify.level.replaceTitle')}</Text>
          <Text style={{ fontSize: FS.md - 1, color: t.text }}>{tr('notify.level.replaceBody', { level: tr(`notify.level.${asked}.title`) })}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button testID="level-replace" label={tr('notify.level.replace')} onPress={() => apply(asked)} />
            <Button testID="level-cancel" kind="ghost" label={tr('common.cancel')} onPress={() => setAsked(null)} />
          </View>
        </View>
      ) : null}
    </Section>
  );
}

/** Ruhezeit: Schalter, darunter die Zeiten, wenn sie an ist. */
function QuietHours({ me }: { me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const q = useQuietHours();
  const [start, setStart] = useState(q.start);
  const [end, setEnd] = useState(q.end);
  useEffect(() => {
    setStart(q.start);
    setEnd(q.end);
  }, [q.start, q.end]);
  const valid = HM.test(start) && HM.test(end);
  const overnight = valid && end <= start;
  return (
    <View testID="quiet-hours">
      <SwitchRow
        testID="quiet-toggle"
        label={tr('notify.screen.quietTitle')}
        help={q.enabled ? tr('notify.level.quietHelp', { from: fmtWall(q.start, dateLocale(locale)), until: fmtWall(q.end, dateLocale(locale)) }) : tr('notify.screen.quietOffLine')}
        value={q.enabled}
        onChange={(on) => void setQuietHours(db, me, on, q.start, q.end)}
      />
      {q.enabled ? (
        <View style={{ gap: 10, paddingHorizontal: 14, paddingBottom: 14 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-start' }}>
            <View style={{ flexGrow: 1, flexBasis: 0, minWidth: 130 }}>
              <TimeField testID="quiet-start" label={tr('notify.screen.from')} value={start} onChange={setStart} />
            </View>
            <View style={{ flexGrow: 1, flexBasis: 0, minWidth: 130 }}>
              <TimeField testID="quiet-end" label={tr('notify.screen.until')} value={end} onChange={setEnd} help={overnight ? tr('notify.screen.nextMorning') : undefined} />
            </View>
          </View>
          {!valid ? (
            <Text testID="quiet-error" style={{ fontSize: FS.sm, color: t.danger }}>
              {tr('notify.screen.quietInvalid')}
            </Text>
          ) : null}
          <View style={{ alignSelf: 'flex-start' }}>
            <Button testID="quiet-save" kind="secondary" label={tr('common.save')} disabled={!valid || (start === q.start && end === q.end)} onPress={() => void setQuietHours(db, me, true, start, end)} />
          </View>
          <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr('notify.screen.quietBody')}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** Mail-Überblick: an oder aus; täglich oder wöchentlich erst, wenn er an ist. */
function Digest({ me }: { me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const { digest } = useMySetting();
  return (
    <View testID="digest">
      <SwitchRow testID="digest-toggle" label={tr('notify.level.digest')} help={tr(`profile.digest.note.${digest}`)} value={digest !== 'off'} onChange={(on) => void setDigest(db, me, on ? 'weekly' : 'off')} />
      {digest !== 'off' ? (
        <View style={{ gap: 10, paddingHorizontal: 14, paddingBottom: 14 }}>
          <ChoiceGrid<DigestFrequency>
            label={tr('notify.level.digest')}
            value={digest}
            onChange={(k) => void setDigest(db, me, k)}
            options={(['daily', 'weekly'] as const).map((k) => ({ key: k, label: tr(`profile.digest.${k}`), testID: `digest-${k}` }))}
          />
          <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{fmtTerms(tr('profile.digest.body'), terms.group, terms)}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** Oben auf der Seite: Die Schalter für Push gelten für das Konto, ankommen kann er nur auf eingeschalteten Geräten. */
function PushHereNote() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const here = usePushHere();
  if (here === null || here === 'on') return null;
  return (
    <View testID="push-here" style={{ gap: 10, padding: 14, borderRadius: CARD_RADIUS, backgroundColor: t.surface2 }}>
      <View style={{ gap: 2 }}>
        <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr(`notify.pushHere.${here}`)}</Text>
        <Text style={{ fontSize: FS.md - 1, lineHeight: 20, color: t.text }}>{tr('notify.pushHere.offBody')}</Text>
      </View>
      <View style={{ alignSelf: 'flex-start' }}>
        <Button testID="push-here-open" kind="secondary" label={tr(here === 'off' ? 'notify.pushHere.open' : 'notify.pushHere.openDevices')} onPress={() => router.push('/profile/devices')} />
      </View>
    </View>
  );
}

export default function NotificationSettings() {
  const me = useMe();
  const t = useTheme();
  const { t: tr } = useI18n();
  const { data: prefs, isLoading } = useNotificationPrefs();
  const byType = new Map(prefs.map((p) => [p.event_type, p]));
  const g = useTerms();
  const terms = useAllTerms();
  const { all, matrix } = useNotificationMatrix();
  const groups = [...new Set(matrix.map((r) => r.group))];
  const [open, setOpen] = useState(false);
  // Ein Bereich zur Zeit; der erste ist „Termine“
  const [picked, setPicked] = useState<MatrixGroup | null>(null);
  const grp = picked && groups.includes(picked) ? picked : groups[0];
  const changed = matrix.filter((r) => CHANNELS.some((id) => isCustom(byType.get(r.key), id))).length;
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <DetailScreen testID="notification-settings-page" title={tr('nav.notifications')} back="/profile">
      <View style={{ maxWidth: 800, width: '100%', gap: 20 }}>
        <PushHereNote />
        <Levels me={me} matrix={matrix} all={all} prefs={prefs} ready={!isLoading} />
        <Section title={tr('notify.level.more')}>
          <Group>
            <QuietHours me={me} />
            <Digest me={me} />
          </Group>
        </Section>

        <Group>
          <Pressable
            testID="pref-single-toggle"
            accessibilityRole="button"
            aria-expanded={open}
            onPress={() => setOpen((o) => !o)}
            style={(s) => {
              const st = s as PressState;
              return [{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, minHeight: 44 }, st.focused ? { ...focusRing(t), outlineOffset: -2 } : null, { opacity: st.pressed ? 0.8 : 1 }];
            }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('notify.level.single')}</Text>
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('notify.level.singleBody')}</Text>
            </View>
            <Chevron size={18} color={t.muted} strokeWidth={2.2} />
          </Pressable>
        </Group>
        {open && grp ? (
          <View testID="pref-single" style={{ gap: 10 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
              <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
                {tr('notify.screen.matrixTitle')}
              </Text>
              <Text testID="pref-changed-count" style={{ fontSize: FS.sm, color: t.muted }}>
                {changed ? tr('notify.screen.changedCount', { count: changed }) : tr('notify.screen.allDefault')}
              </Text>
            </View>
            <Segmented<MatrixGroup>
              label={tr('notify.screen.areas')}
              value={grp}
              onChange={setPicked}
              options={groups.map((key) => ({ key, label: fmtTerms(tr(`notify.group.${key}`), g, terms), testID: `pref-tab-${key}` }))}
            />
            <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{tr('notify.screen.legendCalm')}</Text>
            <View testID={`pref-group-${grp}`}>
              {matrix.filter((r) => r.group === grp).map((r) => (
                <MatrixLine key={r.key} rule={r} pref={byType.get(r.key)} me={me} />
              ))}
            </View>
            <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr('notify.screen.perChat')}</Text>
          </View>
        ) : null}
      </View>
    </DetailScreen>
  );
}
