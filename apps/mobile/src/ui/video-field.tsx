/**
 * Videotreffen im Termin-Formular (F-EVT-19): Google Meet erstellen, Link oder Einladung einfügen, danach eine Karte statt
 * des rohen Links. Der Stand des Erstellens liegt im Formular (`useMeet`): Klappt die Zeile „Wo“ währenddessen zu, läuft es
 * weiter, und „Anlegen“ wartet auf den Link; sonst entstünde der Termin ohne ihn.
 */
import { meetingService, meetingText, readInvitation } from '@clubforge/core';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, ActivityIndicator, Platform, View } from 'react-native';

import { copyToClipboard } from '../clipboard';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { FS } from './fonts';
import { Check, VideoIcon } from './icons';
import { Button, Text, TextField } from './kit';
import { markInk, RADIUS, useTheme } from './theme';

/** Ab hier sagt die Karte, dass Google länger braucht */
const SLOW_MS = 5000;
/** So viele Zeichen auf einmal sind eingefügt, nicht getippt */
const PASTED = 8;

export interface Meet {
  available: boolean;
  creating: boolean;
  error: string | null;
  /** Link des zuletzt hier erstellten Treffens */
  created: string | null;
  create: () => void;
}

export function useMeet(enabled: boolean, onUrl: (url: string) => void): Meet {
  const { auth } = useSession();
  const showError = useErrorText();
  const [available, setAvailable] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<string | null>(null);
  const running = useRef(false);
  const done = useRef(onUrl);
  done.current = onUrl;
  // Ohne Netz oder bei älteren Servern fehlt nur der Knopf; einen Link einfügen geht immer
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    auth.apiGet<{ available: boolean }>('/api/v1/meet').then((r) => live && setAvailable(r.available)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [auth, enabled]);
  const create = useCallback(() => {
    if (running.current) return; // jeder Aufruf legt bei Google ein Treffen an
    running.current = true;
    setCreating(true);
    setError(null);
    auth
      .apiSend<{ url: string }>('POST', '/api/v1/meet', {})
      .then(({ url }) => {
        setCreated(url);
        done.current(url);
      })
      .catch((e: unknown) => setError(showError(e)))
      .finally(() => {
        running.current = false;
        setCreating(false);
      });
  }, [auth, showError]);
  return { available, creating, error, created, create };
}

function Box({ testID, children }: { testID: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View testID={testID} accessibilityLiveRegion="polite" style={{ gap: 10, padding: 14, borderRadius: RADIUS, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
      {children}
    </View>
  );
}

const say = (text: string) => {
  if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(text); // iOS kennt keine Live-Region
};

function Creating({ testID }: { testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [slow, setSlow] = useState(false);
  const title = tr('calendar.video.creating');
  useEffect(() => {
    say(title);
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, [title]);
  return (
    <Box testID={testID}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <ActivityIndicator color={markInk(t)} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{title}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(slow ? 'calendar.video.creatingSlow' : 'calendar.video.creatingHelp')}</Text>
        </View>
      </View>
    </Box>
  );
}

export function VideoField(props: { value: string; onChange: (v: string) => void; meet: Meet; testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('calendar.video.name')}</Text>
      <VideoContent {...props} />
    </View>
  );
}

function VideoContent({ value, onChange, meet, testID }: { value: string; onChange: (v: string) => void; meet: Meet; testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const found = value.trim() ? readInvitation(value) : null;
  const [editing, setEditing] = useState(!found);
  const [copy, setCopy] = useState<'copied' | 'copyFailed' | null>(null);
  const isNew = !!found && found.url === meet.created;
  useEffect(() => {
    if (!isNew) return;
    setEditing(false);
    say(tr('calendar.video.created'));
  }, [isNew, tr]);

  if (meet.creating) return <Creating testID={`${testID}-creating`} />;

  if (found && !editing) {
    const service = meetingService(found.url);
    const extra = [found.phone, found.id ? tr('calendar.video.id', { id: found.id }) : null, found.pin ? tr(found.phone ? 'calendar.video.pin' : 'calendar.video.code', { pin: found.pin }) : null].filter(Boolean).join(', ');
    return (
      <Box testID={`${testID}-card`}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <VideoIcon size={22} color={t.text} strokeWidth={1.8} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{service ?? tr('calendar.video.name')}</Text>
            <Text testID={`${testID}-url`} selectable numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>{found.url.replace(/^https:\/\//, '')}</Text>
            {extra ? <Text selectable style={{ fontSize: FS.sm, color: t.muted }}>{extra}</Text> : null}
          </View>
        </View>
        {isNew ? (
          <View testID={`${testID}-created`} style={{ flexDirection: 'row', gap: 8 }}>
            <Check size={18} color={t.text} strokeWidth={2.5} />
            <Text style={{ flex: 1, fontSize: FS.sm, color: t.text }}>{tr('calendar.video.created')}</Text>
          </View>
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button testID={`${testID}-copy`} kind="secondary" label={tr(copy ? `calendar.video.${copy}` : 'calendar.video.copy')} onPress={() => void copyToClipboard(found.url).then(() => setCopy('copied'), () => setCopy('copyFailed'))} />
          <Button testID={`${testID}-edit`} kind="ghost" label={tr('calendar.video.edit')} onPress={() => setEditing(true)} />
          <Button
            testID={`${testID}-remove`}
            kind="ghost"
            label={tr('calendar.video.remove')}
            onPress={() => {
              setEditing(true);
              setCopy(null);
              onChange('');
            }}
          />
        </View>
      </Box>
    );
  }

  const parts = found ? [meetingService(found.url) ?? tr('calendar.video.name'), found.phone ? tr('calendar.video.withPhone') : null, found.pin ? tr('calendar.video.withPin') : null].filter(Boolean).join(', ') : '';
  const offer = meet.available && !value.trim();
  return (
    <View style={{ gap: 10 }}>
      {offer ? (
        <View style={{ gap: 6 }}>
          <Button testID={`${testID}-create`} kind="secondary" icon={VideoIcon} label={tr(meet.error ? 'calendar.video.retry' : 'calendar.video.create')} onPress={meet.create} style={{ minHeight: 48, alignSelf: 'flex-start' }} />
          {meet.error ? (
            <Text testID={`${testID}-error`} accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>{meet.error}</Text>
          ) : (
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('calendar.video.createHelp')}</Text>
          )}
        </View>
      ) : null}
      <TextField
        testID={testID}
        label={tr(offer ? 'calendar.video.orPaste' : 'calendar.video.paste')}
        value={value}
        onChangeText={(x) => {
          const m = x.length - value.length >= PASTED ? readInvitation(x) : null;
          // Eingefügt und erkannt: gleich die Karte. Getipptes bleibt im Feld, sonst verschwände es unter den Fingern
          onChange(m ? meetingText(m) : x);
          setCopy(null);
          setEditing(!m);
        }}
        onBlur={() => found && onChange(meetingText(found))}
        multiline
        style={{ minHeight: value.trim() ? 96 : 52 }}
        autoCapitalize="none"
        autoCorrect={false}
        help={found ? tr('calendar.video.found', { parts }) : tr('calendar.video.help')}
        error={value.trim() && !found ? tr('calendar.video.noLink') : undefined}
      />
    </View>
  );
}
