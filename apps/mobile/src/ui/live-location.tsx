/** Live-Standort im Chat: Streifen mit „Beenden“, Karte (ohne Kacheln eine Liste) und das Blatt „Wie lange teilen?“. */
import { avatarColor, contrast, dateLocale, fmtDistance, fmtDuration, fmtTime, haversine, type Locale, type LivePerson, liveBounds, livePoint, minutesLeft, pointAge } from '@clubforge/core';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, Pressable, ScrollView, useWindowDimensions, View } from 'react-native';

import { useErrorText, useI18n } from '../i18n';
import type { Live } from '../live-location';
import { useMaps } from '../maps';
import { requestPosition, willAsk } from '../position';
import { FS } from './fonts';
import { ChevronDown, ChevronRight, X } from './icons';
import { Button, IconButton, Text, useTextScale } from './kit';
import { MapCanvas } from './map-canvas';
import { Attribution, planRoute } from './route-map';
import { Sheet } from './sheet';
import { accentText, CARD_RADIUS, focusRing, useTheme } from './theme';

type Tr = ReturnType<typeof useI18n>['t'];

/** „noch 42 Min., vor 7 Min. aktualisiert, 1,2 km entfernt“ */
function personText(p: LivePerson, own: LivePerson | null, now: number, tr: Tr, locale: Locale): string {
  const age = pointAge(p.at, now);
  const [here, there] = [own && livePoint(own), livePoint(p)];
  return [
    tr('chat.live.left', { time: fmtDuration(minutesLeft(p.expires_at, now), locale) }),
    age === null ? tr('chat.live.noPoint') : age === 0 ? tr('chat.live.fresh') : tr('chat.live.age', { time: fmtDuration(age, locale) }),
    here && there && p.id !== own?.id ? tr('chat.live.distance', { distance: fmtDistance(haversine(here, there), locale) }) : '',
    p.accuracy && p.accuracy >= 200 ? tr('chat.live.rough', { distance: fmtDistance(p.accuracy, locale) }) : '',
  ]
    .filter(Boolean)
    .join(', ');
}

function cardTitle(people: LivePerson[], mine: LivePerson | null, tr: Tr): string {
  const others = people.filter((p) => p !== mine);
  if (!people.length) return tr('chat.live.over');
  if (!others.length) return tr('chat.live.you');
  if (others.length === 1) return tr(mine ? 'chat.live.oneAndYou' : 'chat.live.one', { name: others[0]!.name });
  return tr(mine ? 'chat.live.manyAndYou' : 'chat.live.many', { count: others.length });
}

/** Kürzel im Punkt auf der Karte: die ersten zwei Buchstaben, bei mir „Du“ */
const mark = (p: LivePerson, own: boolean, tr: Tr) => (own ? tr('chat.live.me') : [...p.name].slice(0, 2).join('').toUpperCase());

/** Oben im Chat; nichts, solange niemand teilt. */
export function LiveArea({ live, onShare }: { live: Live; onShare: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const maps = useMaps();
  const { height } = useWindowDimensions();
  const scale = useTextScale();
  // Auf kleinen Geräten und bei großer Schrift bliebe neben der offenen Karte kaum Verlauf übrig
  const roomy = height / scale >= 700;
  const [wanted, setWanted] = useState(roomy);
  // Über der offenen Tastatur verdeckte die Karte den Verlauf: beim Schreiben nur der Titel
  const [typing, setTyping] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const subs = [Keyboard.addListener('keyboardDidShow', () => setTyping(true)), Keyboard.addListener('keyboardDidHide', () => setTyping(false))];
    return () => subs.forEach((s) => s.remove());
  }, []);
  const open = wanted && !typing;
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const seen = useRef(false);
  const [ended, setEnded] = useState(false);
  const { people, mine, now } = live;
  const any = people.length > 0;
  useEffect(() => {
    if (any) seen.current = true;
    setEnded(!any && seen.current);
  }, [any]);

  const points = useMemo(
    () =>
      people.flatMap((p) => {
        const at = livePoint(p);
        const color = p === mine ? t.primary : avatarColor(p.id);
        return at ? [{ at, color, label: mark(p, p === mine, tr), labelColor: contrast('#ffffff', color) >= 4.5 ? '#ffffff' : '#111111' }] : [];
      }),
    [people, mine, t.primary, tr],
  );
  const bounds = liveBounds(points.map((p) => p.at));
  const stop = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await live.stop();
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  if (!any && !ended) return null;
  const title = cardTitle(people, mine, tr);
  const map = maps && !failed && bounds;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <View testID="live-area">
      {mine ? (
        <View testID="live-bar" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4, paddingLeft: 16, paddingRight: 8, paddingVertical: 4, backgroundColor: t.surface2, borderBottomWidth: 1, borderBottomColor: t.divider }}>
          <Text accessibilityLiveRegion="polite" style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180, fontSize: FS.md, fontWeight: '700', color: t.text }}>
            {tr('chat.live.bar', { time: fmtDuration(minutesLeft(mine.expires_at, now), locale) })}
          </Text>
          <Button testID="live-stop" kind="secondary" label={tr('chat.live.stop')} disabled={busy} onPress={() => void stop()} />
          {problem || live.error || (!live.here && !busy) ? (
            <Text testID="live-note" style={{ width: '100%', paddingBottom: 4, fontSize: FS.sm, color: problem || live.error ? t.danger : t.muted }}>
              {problem ?? tr(live.error ? `chat.live.error.${live.error}` : 'chat.live.elsewhere')}
            </Text>
          ) : null}
        </View>
      ) : null}
      {/* Höchsthöhe, damit das Eingabefeld des Chats nie aus dem Bild rutscht */}
      <ScrollView testID="live-card" style={{ flexGrow: 0, maxHeight: Math.round(height * (roomy ? 0.4 : 0.3)), marginHorizontal: 12, marginTop: 8, borderWidth: 1, borderColor: t.border, borderRadius: CARD_RADIUS, backgroundColor: t.surface }}>
        {open && map ? (
          <View>
            <MapCanvas
              maps={maps}
              dark={t.dark}
              view={{ bounds }}
              // Neuer Ausschnitt nur, wenn jemand dazukommt oder geht: Sonst spränge die Karte beim Verschieben zurück
              fitKey={people.filter((p) => p.at).map((p) => p.id).join()}
              points={points}
              lineColor={t.primary}
              halo={t.surface}
              interactive
              height={Math.round(Math.min(190, height * (roomy ? 0.22 : 0.16)))}
              label={title}
              onFail={() => setFailed(true)}
            />
            <Attribution text={maps.attribution} url={maps.attribution_url} />
          </View>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Pressable
            testID="live-toggle"
            accessibilityRole="button"
            aria-expanded={open}
            accessibilityState={{ expanded: open }}
            disabled={!any}
            onPress={() => {
              if (typing) Keyboard.dismiss();
              setWanted(!open);
            }}
            style={({ pressed, ...st }) => [{ flex: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8 }, (st as { focused?: boolean }).focused && focusRing(t), pressed && { opacity: 0.8 }]}
          >
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text testID="live-title" style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{title}</Text>
              {any ? null : <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('chat.live.gone')}</Text>}
            </View>
            {any ? <Chevron size={18} color={t.muted} strokeWidth={2.2} /> : null}
          </Pressable>
          {any ? null : (
            <IconButton
              testID="live-dismiss"
              icon={X}
              size={18}
              label={tr('common.close')}
              onPress={() => {
                seen.current = false;
                setEnded(false);
              }}
            />
          )}
        </View>
        {any && open ? (
          <View style={{ paddingHorizontal: 12, paddingBottom: 8, gap: 4 }}>
            {people.map((p) => {
              const at = livePoint(p);
              return (
                <View key={p.id} testID="live-person" style={{ gap: 2 }}>
                  <Text style={{ fontSize: FS.sm, lineHeight: 19, color: t.muted }}>
                    <Text style={{ fontSize: FS.sm, fontWeight: '700', color: t.text }}>{p === mine ? tr('chat.live.me') : p.name}</Text> {personText(p, mine, now, tr, locale)}
                  </Text>
                  {!map && at && p !== mine ? (
                    <Pressable testID="live-route" accessibilityRole="link" onPress={() => planRoute(p.name, at[1], at[0])} style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}>
                      <Text style={{ fontSize: FS.sm, color: accentText(t), textDecorationLine: 'underline' }}>{tr('chat.live.openMap')}</Text>
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}
        {any && !mine && open ? (
          <View style={{ paddingHorizontal: 12, paddingBottom: 12 }}>
            <Button testID="live-share-mine" label={tr('chat.live.shareMine')} onPress={onShare} />
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

/** „Wie lange teilen?“ Erst die Erlaubnis des Geräts, dann der Server: Ohne Ort steht niemand als „teilt“ da. */
export function ShareLocationSheet({ live, onClose }: { live: Live; onClose: () => void }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const [asks, setAsks] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    void willAsk().then((v) => on && setAsks(v)).catch(() => undefined);
    return () => {
      on = false;
    };
  }, []);
  const begin = async (choice: Parameters<Live['start']>[0]) => {
    setBusy(true);
    setProblem(null);
    try {
      const denied = await requestPosition();
      if (denied) return setProblem(tr(`chat.live.error.${denied}`));
      await live.start(choice);
      onClose();
    } catch (e) {
      setProblem(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet testID="live-sheet" onClose={onClose} title={tr('chat.live.howLong')} background={t.bg}>
      <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>{tr('chat.live.who')}</Text>
      <Text style={{ fontSize: FS.md - 1, lineHeight: 21, color: t.muted }}>{tr(asks ? 'chat.live.asks' : 'chat.live.kept')}</Text>
      {problem ? <Text testID="live-problem" accessibilityLiveRegion="polite" style={{ fontSize: FS.md, lineHeight: 22, color: t.danger }}>{problem}</Text> : null}
      <Button testID="live-15" kind="secondary" label={tr('chat.live.min15')} disabled={busy} onPress={() => void begin({ minutes: 15 })} />
      <Button testID="live-60" kind="secondary" label={tr('chat.live.hour1')} disabled={busy} onPress={() => void begin({ minutes: 60 })} />
      <Button testID="live-480" kind="secondary" label={tr('chat.live.hours8')} disabled={busy} onPress={() => void begin({ minutes: 480 })} />
      <Button testID="live-1440" kind="secondary" label={tr('chat.live.day1')} disabled={busy} onPress={() => void begin({ minutes: 1440 })} />
      {live.eventEnd ? (
        <Button testID="live-end" kind="secondary" label={tr('chat.live.untilEnd', { time: fmtTime(live.eventEnd, dateLocale(locale)) })} disabled={busy} onPress={() => void begin({ until_end: true })} />
      ) : null}
      <Button testID="live-cancel" kind="ghost" label={busy ? tr('chat.live.waiting') : tr('common.cancel')} onPress={onClose} />
    </Sheet>
  );
}
