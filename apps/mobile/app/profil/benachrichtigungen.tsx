/** Profil › Benachrichtigungen (F-NOT-02 AK1, F-NOT-04): Ruhezeit, Mail-Zusammenfassung und Matrix pro Ereignistyp. */
import {
  effectiveChannel,
  fmtTerms,
  HM,
  isCustom,
  type MatrixGroup,
  type MatrixRow,
  type ModuleKey,
  matrixWithDefaults,
  type NotificationChannel,
  NOTIFICATION_MATRIX,
  type PrefRow,
  resetNotificationPref,
  setQuietHours,
  toggleNotificationChannel,
} from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useEffect, useState } from 'react';
import { Pressable, View, type ViewStyle } from 'react-native';

import { useAllTerms, useClubConfig, useModules } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useNotificationPrefs, useQuietHours } from '../../src/data';
import { useCalm } from '../../src/display';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { TimeField } from '../../src/ui/date-field';
import { DigestChoice } from '../../src/ui/digest';
import { FS } from '../../src/ui/fonts';
import { Check } from '../../src/ui/icons';
import { Button, DetailScreen, HScroll, Tag, Text } from '../../src/ui/kit';
import { Panel } from '../../src/ui/profile-kit';
import { accentText, focusRing, RADIUS, useChoiceLook, useTheme } from '../../src/ui/theme';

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
  borderRadius: RADIUS,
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

/** Ruhezeit als Karte: Schalter oben, darunter die Zeiten, wenn sie an ist. */
function QuietHours({ me }: { me: string }) {
  const db = usePowerSync();
  const t = useTheme();
  const calm = useCalm();
  const { t: tr } = useI18n();
  const q = useQuietHours();
  const [start, setStart] = useState(q.start);
  const [end, setEnd] = useState(q.end);
  useEffect(() => {
    setStart(q.start);
    setEnd(q.end);
  }, [q.start, q.end]);
  const valid = HM.test(start) && HM.test(end);
  const overnight = HM.test(start) && HM.test(end) && end <= start;
  const title = tr('notify.screen.quietTitle');
  return (
    <Panel testID="quiet-hours" style={{ padding: 14, gap: 10 }}>
      <Pressable
        testID="quiet-toggle"
        onPress={() => void setQuietHours(db, me, !q.enabled, q.start, q.end)}
        accessibilityRole="switch"
        accessibilityLabel={q.enabled ? tr('notify.screen.quietOn') : tr('notify.screen.quietOff')}
        accessibilityState={{ checked: q.enabled }}
        style={(s) => {
          const st = s as PressState;
          return [{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }, st.focused ? focusRing(t) : null, { opacity: st.pressed ? 0.8 : 1 }];
        }}
      >
        <View style={{ flex: 1 }}>
          <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
            {title}
          </Text>
          <Text style={{ fontSize: FS.md - 1, fontWeight: '700', color: q.enabled ? (calm ? t.text : accentText(t)) : t.muted }}>
            {q.enabled ? tr('notify.screen.quietLine', { from: q.start, until: q.end }) : tr('notify.screen.quietOffLine')}
          </Text>
        </View>
        {/* „Minimalistisch“: Schalter an in Textfarbe statt in der Vereinsfarbe */}
        <View style={{ width: 48, height: 28, borderRadius: 14, backgroundColor: q.enabled ? (calm ? t.text : t.primary) : t.border, justifyContent: 'center' }}>
          <View style={{ position: 'absolute', left: q.enabled ? 23 : 3, width: 22, height: 22, borderRadius: 11, backgroundColor: q.enabled ? (calm ? t.bg : t.onPrimary) : t.text }} />
        </View>
      </Pressable>
      {q.enabled ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'flex-start' }}>
          <View style={{ flexGrow: 1, flexBasis: 0, minWidth: 130 }}>
            <TimeField testID="quiet-start" label={tr('notify.screen.from')} value={start} onChange={setStart} />
          </View>
          <View style={{ flexGrow: 1, flexBasis: 0, minWidth: 130 }}>
            <TimeField testID="quiet-end" label={tr('notify.screen.until')} value={end} onChange={setEnd} help={overnight ? tr('notify.screen.nextMorning') : undefined} />
          </View>
        </View>
      ) : null}
      {q.enabled ? (
        <View style={{ alignSelf: 'flex-start' }}>
          <Button testID="quiet-save" kind="secondary" label={tr('common.save')} disabled={!valid || (start === q.start && end === q.end)} onPress={() => void setQuietHours(db, me, true, start, end)} />
        </View>
      ) : null}
      {!valid ? (
        <Text testID="quiet-error" style={{ fontSize: FS.sm, color: t.danger }}>
          {tr('notify.screen.quietInvalid')}
        </Text>
      ) : null}
      <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr('notify.screen.quietBody')}</Text>
    </Panel>
  );
}

const GROUP_MODULE: Partial<Record<MatrixGroup, ModuleKey>> = { rides: 'rides', polls: 'polls', news: 'news' };
const RULE_MODULE: Record<string, ModuleKey> = { integration_notice: 'integrations', plugin_message: 'integrations' };

export default function NotificationSettings() {
  const me = useMe();
  const t = useTheme();
  const calm = useCalm();
  const { t: tr } = useI18n();
  const { data: prefs } = useNotificationPrefs();
  const byType = new Map(prefs.map((p) => [p.event_type, p]));
  const g = useTerms();
  const terms = useAllTerms();
  const cfg = useClubConfig();
  const modules = useModules();
  // Standardkanäle des Vereins; Regeln ausgeschalteter Module entfallen
  const matrix = matrixWithDefaults(NOTIFICATION_MATRIX, cfg).filter((r) => {
    const m = RULE_MODULE[r.key] ?? GROUP_MODULE[r.group];
    return !m || modules[m];
  });
  const groups = [...new Set(matrix.map((r) => r.group))];
  // Ein Bereich zur Zeit (Entwurf: Reiter); der erste ist „Termine“
  const [picked, setPicked] = useState<MatrixGroup | null>(null);
  const grp = picked && groups.includes(picked) ? picked : groups[0];
  const changed = matrix.filter((r) => CHANNELS.some((id) => isCustom(byType.get(r.key), id))).length;
  return (
    <DetailScreen testID="notification-settings-page" title={tr('nav.notifications')} back="/profil">
      <View style={{ maxWidth: 720, width: '100%', gap: 20 }}>
        <QuietHours me={me} />
        <DigestChoice />

        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
            <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
              {tr('notify.screen.matrixTitle')}
            </Text>
            <Text testID="pref-changed-count" style={{ fontSize: FS.sm, color: t.muted }}>
              {changed ? tr('notify.screen.changedCount', { count: changed }) : tr('notify.screen.allDefault')}
            </Text>
          </View>
          {/* „Minimalistisch“: Reiter mit Unterstrich wie `Segmented` */}
          <View accessibilityRole="tablist" accessibilityLabel={tr('notify.screen.areas')} style={calm ? { borderBottomWidth: 1, borderColor: t.divider } : null}>
            <HScroll contentStyle={calm ? { gap: 18 } : undefined}>
              {groups.map((key) => {
                const on = key === grp;
                return (
                  <Pressable
                    key={key}
                    testID={`pref-tab-${key}`}
                    onPress={() => setPicked(key)}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: on }}
                    style={(s) => {
                      const st = s as PressState;
                      return [
                        calm
                          ? { minHeight: 44, paddingHorizontal: 2, borderBottomWidth: 3, borderBottomColor: on ? t.text : 'transparent', justifyContent: 'center' }
                          : [{ minHeight: 44, paddingHorizontal: 12, borderRadius: RADIUS, borderWidth: 1, justifyContent: 'center' }, on ? { backgroundColor: t.text, borderColor: t.text } : { borderColor: t.border }],
                        st.focused ? focusRing(t) : null,
                        { opacity: st.pressed ? 0.8 : 1 },
                      ];
                    }}
                  >
                    <Text numberOfLines={1} style={calm ? { fontSize: FS.md - 1, fontWeight: on ? '900' : '400', color: on ? t.text : t.muted } : { fontSize: FS.md - 1, fontWeight: '700', color: on ? t.bg : t.text }}>
                      {fmtTerms(tr(`notify.group.${key}`), g, terms)}
                    </Text>
                  </Pressable>
                );
              })}
            </HScroll>
          </View>
          <Text style={{ fontSize: FS.sm - 1, color: t.muted }}>{tr(calm ? 'notify.screen.legendCalm' : 'notify.screen.legend')}</Text>
          {grp ? (
            <View testID={`pref-group-${grp}`}>
              {matrix.filter((r) => r.group === grp).map((r) => (
                <MatrixLine key={r.key} rule={r} pref={byType.get(r.key)} me={me} />
              ))}
            </View>
          ) : null}
          <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr('notify.screen.perChat')}</Text>
        </View>
      </View>
    </DetailScreen>
  );
}
