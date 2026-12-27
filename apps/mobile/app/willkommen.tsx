/**
 * Onboarding beim ersten Login (SPEC.md F-AUTH-04, UMSETZUNG-B P10): Begrüßung mit Anzeigename, Profilbild (nur mit
 * Anhängen), Rudel entdecken, Benachrichtigungen erlauben, Verhaltensregeln bestätigen (nur wenn nötig),
 * Mail-Zusammenfassung und Kalender-Abo. Jeder Schritt ist überspringbar; „Fertig“ und „Überspringen“ merken es sich
 * (`member_setting.onboarded_at`, auch offline). Unter Profil lässt es sich erneut aufrufen.
 */
import { acceptRules, cap, finishOnboarding, fmtTerms, joinRudel, type RudelVisibility, setDisplayName } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useGroupTone } from '../src/group-tones';
import { useAttachmentsEnabled } from '../src/attachment-context';
import { useAllTerms } from '../src/club-config';
import { useTerms } from '../src/clubs/branding';
import { SAME_ORIGIN } from '../src/config';
import { useRules } from '../src/data';
import { canPickFiles } from '../src/files';
import { useErrorText, useI18n } from '../src/i18n';
import { enablePush, notificationPermission, pushSupport } from '../src/push';
import { useMe, useSession } from '../src/session';
import { DigestChoice } from '../src/ui/digest';
import { FAMILY, FS } from '../src/ui/fonts';
import { LogoTile } from '../src/ui/brand';
import { Check } from '../src/ui/icons';
import { GroupAvatar } from '../src/ui/group-icon';
import { Button, Screen, Tag, Text, TextField } from '../src/ui/kit';
import { Markdown } from '../src/ui/markdown';
import { ProfilePhoto } from '../src/ui/profile-photo';
import { accentText, CARD_RADIUS, focusRing, useTheme } from '../src/ui/theme';

/** Offene und „auf Anfrage“-Rudel, in denen ich nicht bin; die aus Abteilungen meiner Rudel zuerst (AK3). */
const Q_SUGGESTED_RUDEL = `
  SELECT r.id, r.name, r.description, r.visibility, r.color, d.name AS department_name,
         r.department_id IN (SELECT r2.department_id FROM rudel r2 JOIN rudel_membership m2 ON m2.rudel_id = r2.id
                             WHERE m2.member_id = ?1 AND r2.department_id IS NOT NULL) AS matches,
         q.status AS request_status
  FROM rudel r
  LEFT JOIN department d ON d.id = r.department_id
  LEFT JOIN rudel_join_request q ON q.rudel_id = r.id AND q.member_id = ?1 AND q.status = 'pending'
  WHERE r.visibility IN ('open', 'request') AND r.kind = 'normal' AND r.archived_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM rudel_membership rm WHERE rm.rudel_id = r.id AND rm.member_id = ?1)
  ORDER BY matches DESC, d.sort IS NULL, d.sort, r.name
  LIMIT 12`;

type Step = 'hello' | 'photo' | 'rudel' | 'push' | 'rules' | 'mail';

/** Sätze, die `push` als `Error` wirft; der Katalog hält das Deutsche wortgleich. */
const PUSH_ERROR: Record<string, string> = {
  'Dieser Browser kann keine Push-Benachrichtigungen empfangen.': 'profile.devices.unsupported',
  'Benachrichtigungen sind für diese Seite nicht erlaubt. Das lässt sich in den Browser-Einstellungen ändern.': 'profile.devices.notAllowed',
  'Der Service Worker konnte nicht gestartet werden.': 'profile.devices.worker',
  'Push ist in der App noch nicht verfügbar.': 'profile.devices.nativeUnavailable',
};

function shownFailure(tr: ReturnType<typeof useI18n>['t'], showError: (e: unknown) => string, e: unknown): string {
  if (e instanceof Error && !('status' in e)) {
    const key = PUSH_ERROR[e.message];
    return key ? tr(key) : e.message;
  }
  return showError(e);
}

export default function Welcome() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { needsAcceptance } = useRules();
  // Profilbild (AK2) nur, wo es Anhänge gibt und das Gerät Bilder wählen kann (wie ProfilePhoto selbst)
  const photo = useAttachmentsEnabled() && canPickFiles;
  // Eine App ohne Push bekommt keinen Schritt, der nur das Fehlen erklärt; im Browser hilft der Hinweis weiter
  const push = SAME_ORIGIN || pushSupport() !== 'unsupported';
  const steps: Step[] = ['hello', ...(photo ? (['photo'] as Step[]) : []), 'rudel', ...(push ? (['push'] as Step[]) : []), ...(needsAcceptance ? (['rules'] as Step[]) : []), 'mail'];
  const [i, setI] = useState(0);
  const step = steps[Math.min(i, steps.length - 1)];
  const last = i >= steps.length - 1;

  // Eingetippter, noch nicht gespeicherter Name: jeder Weg aus dem ersten Schritt sichert ihn
  const typed = useRef<string | null>(null);
  const keepName = async () => {
    const name = typed.current;
    typed.current = null;
    if (name) await setDisplayName(db, me, name);
  };
  const go = (k: number) => {
    void keepName();
    setI(k);
  };
  const done = async () => {
    await keepName();
    await finishOnboarding(db, me);
    router.replace('/');
  };
  const next = () => (last ? void done() : go(i + 1));

  const g = useTerms();
  const names: Record<Step, string> = {
    hello: tr('onboarding.stepName'),
    photo: tr('onboarding.photo.step'),
    rudel: cap(g.other),
    push: tr('nav.notifications'),
    rules: tr('profile.rules.heading'),
    mail: tr('onboarding.mail.title'),
  };
  const current = Math.min(i, steps.length - 1);

  return (
    <View style={{ flex: 1, backgroundColor: t.bg }}>
      <Screen testID="onboarding">
        <View style={{ maxWidth: 560, width: '100%', alignSelf: 'center', gap: 16 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <LogoTile size={40} />
            <Text testID="onboarding-progress" style={{ flex: 1, fontSize: FS.md - 1, color: t.muted }}>
              {tr('onboarding.progress', { step: current + 1, total: steps.length })}
            </Text>
            <Button testID="onboarding-skip-all" kind="ghost" label={tr('onboarding.later')} onPress={() => void done()} />
          </View>
          <View accessibilityRole="tablist" style={styles.steps}>
            {steps.map((s, k) => {
              const cur = k === current;
              const past = k < current;
              const color = cur ? accentText(t) : past ? t.text : t.faint;
              return (
                <Pressable
                  key={s}
                  testID={`onboarding-step-${s}`}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: cur }}
                  accessibilityLabel={tr('onboarding.stepLabel', { step: k + 1, name: names[s] })}
                  onPress={() => go(k)}
                  style={(st) => [styles.step, (st as { focused?: boolean }).focused && focusRing(t)]}
                >
                  <View style={[styles.bar, { backgroundColor: cur ? accentText(t) : past ? t.text : t.divider }]} />
                  <Text style={{ fontFamily: FAMILY.display, fontSize: FS.md, color }}>{k + 1}</Text>
                </Pressable>
              );
            })}
          </View>
          {step === 'hello' ? <Hello onTyped={(name) => (typed.current = name)} /> : null}
          {step === 'photo' ? <PhotoStep /> : null}
          {step === 'rudel' ? <RudelStep /> : null}
          {step === 'push' ? <PushStep /> : null}
          {step === 'rules' ? <RulesStep /> : null}
          {step === 'mail' ? <MailStep /> : null}
        </View>
      </Screen>
      <View style={[styles.footer, { backgroundColor: t.surface, borderTopColor: t.divider }]}>
        <View style={styles.footerInner}>
          {i > 0 ? <Button kind="secondary" label={tr('common.back')} onPress={() => go(i - 1)} style={{ minHeight: 52, paddingHorizontal: 18 }} /> : null}
          <Button testID="onboarding-next" label={last ? tr('common.done') : tr('common.next')} onPress={next} style={{ flex: 1, minHeight: 52 }} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  steps: { flexDirection: 'row', gap: 5 },
  step: { flex: 1, minHeight: 44, justifyContent: 'center', gap: 6 },
  bar: { height: 4, borderRadius: 1 },
  footer: { borderTopWidth: 1, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 16 },
  footerInner: { flexDirection: 'row', gap: 8, width: '100%', maxWidth: 560, alignSelf: 'center' },
  card: { borderRadius: CARD_RADIUS, padding: 14, gap: 8 },
  rudel: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 12, borderRadius: CARD_RADIUS },
  on: { minHeight: 52, borderRadius: CARD_RADIUS, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 12 },
});

function Title({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxxl + 2, lineHeight: 40, color: t.text }}>
      {children}
    </Text>
  );
}

/** AK1: Begrüßung mit Namen aus der Mitgliederverwaltung; Anzeigename änderbar. */
function Hello({ onTyped }: { onTyped: (name: string | null) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const { data } = useQuery<{ display_name: string; first_name: string | null }>('SELECT display_name, first_name FROM member WHERE id = ?', [me]);
  const row = data[0];
  const [name, setName] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const value = name ?? row?.display_name ?? '';
  return (
    <View testID="onboarding-hello" style={{ gap: 12 }}>
      <Title>{tr('onboarding.hello.title', { name: row?.first_name || row?.display_name || '' })}</Title>
      <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{fmtTerms(tr('onboarding.hello.body'), terms.group, terms)}</Text>
      <TextField
        testID="onboarding-name"
        label={tr('onboarding.hello.nameLabel')}
        help={tr('onboarding.hello.nameHelp')}
        value={value}
        onChangeText={(v) => {
          setName(v);
          setSaved(false);
          onTyped(v.trim() && v.trim() !== row?.display_name ? v.trim() : null);
        }}
        maxLength={60}
      />
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <Button
          testID="onboarding-name-save"
          kind="secondary"
          label={saved ? tr('profile.saved') : tr('onboarding.saveName')}
          disabled={!value.trim() || value.trim() === row?.display_name}
          onPress={() => {
            onTyped(null);
            void setDisplayName(db, me, value.trim()).then(() => setSaved(true));
          }}
        />
        <Button kind="ghost" label={tr('profile.editOpen')} onPress={() => router.push('/profil/bearbeiten')} />
      </View>
    </View>
  );
}

/** AK2: optionales Profilbild; ohne Bild zeigen die anderen die Initialen. Hochladen braucht eine Verbindung. */
function PhotoStep() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const me = useMe();
  const { data } = useQuery<{ display_name: string; avatar_color: string | null }>('SELECT display_name, avatar_color FROM member WHERE id = ?', [me]);
  return (
    <View testID="onboarding-photo" style={{ gap: 12 }}>
      <Title>{tr('onboarding.photo.title')}</Title>
      <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{tr('onboarding.photo.body')}</Text>
      <ProfilePhoto name={data[0]?.display_name} color={data[0]?.avatar_color} />
    </View>
  );
}

/** AK3: Rudel passend zu meinen Abteilungen; offenen trete ich mit einem Tipp bei, sonst Anfrage. */
function RudelStep() {
  const tone = useGroupTone();
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { data } = useQuery<{
    id: string;
    name: string;
    description: string | null;
    visibility: RudelVisibility;
    color: string | null;
    department_name: string | null;
    matches: number;
    request_status: string | null;
  }>(Q_SUGGESTED_RUDEL, [me]);
  const [joined, setJoined] = useState<string[]>([]);
  const g = useTerms();
  const terms = useAllTerms();
  const D = terms.department;
  return (
    <View testID="onboarding-rudel" style={{ gap: 12 }}>
      <Title>{fmtTerms(tr('onboarding.rudel.title'), g)}</Title>
      <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{fmtTerms(tr('onboarding.rudel.body'), g, terms)}</Text>
      {data.length === 0 ? (
        <Text style={{ fontSize: FS.sm, color: t.muted }}>{fmtTerms(tr('onboarding.rudel.empty'), g)}</Text>
      ) : (
        <View style={{ gap: 8 }}>
          {data.map((r) => {
            const pending = r.request_status === 'pending' || (joined.includes(r.id) && r.visibility === 'request');
            const member = joined.includes(r.id) && r.visibility === 'open';
            const poss = D.gender === 'f' ? tr('onboarding.rudel.possFem') : tr('onboarding.rudel.possOther');
            const match = fmtTerms(tr('onboarding.rudel.match', { poss }), g, terms);
            const sub = [r.matches ? match : r.department_name, r.description].filter(Boolean).join(' · ');
            return (
              <View key={r.id} testID={`onboarding-rudel-${r.id}`} style={[styles.rudel, { backgroundColor: t.surface }]}>
                <GroupAvatar id={r.id} name={r.name} color={tone(r.id, r.color)} size={44} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{r.name}</Text>
                  {sub ? (
                    <Text numberOfLines={2} style={{ fontSize: FS.sm, color: r.matches ? t.text : t.muted }}>
                      {sub}
                    </Text>
                  ) : null}
                </View>
                {member ? (
                  <Tag label={tr('onboarding.rudel.joined')} tone="chip" />
                ) : pending ? (
                  <Tag label={tr('onboarding.rudel.requested')} tone="chip" />
                ) : (
                  <Button
                    testID={`onboarding-join-${r.id}`}
                    kind="secondary"
                    label={r.visibility === 'open' ? tr('onboarding.rudel.join') : tr('onboarding.rudel.request')}
                    onPress={() => void joinRudel(db, me, r.id, r.visibility).then(() => setJoined([...joined, r.id]))}
                  />
                )}
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

/** AK4: Erlaubnis für Benachrichtigungen; auf iOS ohne Home-Bildschirm-App stattdessen die Anleitung. */
function PushStep() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const showError = useErrorText();
  const { auth } = useSession();
  const support = pushSupport();
  const [state, setState] = useState<'idle' | 'busy' | 'on' | 'error'>(notificationPermission() === 'granted' ? 'on' : 'idle');
  const [error, setError] = useState<unknown>(null);
  return (
    <View testID="onboarding-push" style={{ gap: 12 }}>
      <Title>{tr('nav.notifications')}</Title>
      <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>{tr('onboarding.push.body')}</Text>
      {support === 'needs-install' ? (
        <View testID="onboarding-push-install" style={[styles.card, { backgroundColor: t.surface }]}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('onboarding.push.installTitle')}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{tr('onboarding.push.installBody')}</Text>
        </View>
      ) : support === 'unsupported' ? (
        <Text testID="onboarding-push-unsupported" style={{ fontSize: FS.sm, color: t.muted }}>
          {tr('onboarding.push.unsupported')}
        </Text>
      ) : state === 'on' ? (
        <View testID="onboarding-push-on" style={[styles.on, { backgroundColor: t.chip }]}>
          <Check size={20} color={t.onChip} strokeWidth={2.5} />
          <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.onChip }}>{tr('onboarding.push.on')}</Text>
        </View>
      ) : (
        <Button
          testID="onboarding-push-enable"
          style={{ minHeight: 52 }}
          label={tr('onboarding.push.allow')}
          disabled={state === 'busy'}
          onPress={() => {
            setState('busy');
            enablePush(auth)
              .then(() => setState('on'))
              .catch((e: unknown) => {
                setState('error');
                setError(e);
              });
          }}
        />
      )}
      {error != null ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{shownFailure(tr, showError, error)}</Text> : null}
    </View>
  );
}

/** Verhaltensregeln (F-CHAT-08 AK10), nur wenn eine Bestätigung aussteht. */
function RulesStep() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { rules, needsAcceptance } = useRules();
  if (!rules) return null;
  return (
    <View testID="onboarding-rules" style={{ gap: 12 }}>
      <Title>{tr('profile.rules.heading')}</Title>
      <View style={[styles.card, { backgroundColor: t.surface }]}>
        <Markdown source={rules.body} />
      </View>
      {needsAcceptance ? (
        <Button testID="onboarding-rules-accept" style={{ minHeight: 52 }} label={tr('profile.rules.accept')} onPress={() => void acceptRules(db, me, rules.version)} />
      ) : (
        <View testID="onboarding-rules-done" style={[styles.on, { backgroundColor: t.chip }]}>
          <Check size={20} color={t.onChip} strokeWidth={2.5} />
          <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.onChip }}>{tr('profile.rules.done')}</Text>
        </View>
      )}
      {needsAcceptance ? <Text style={{ fontSize: FS.sm, color: t.signal }}>{tr('onboarding.rules.need')}</Text> : null}
    </View>
  );
}

/** AK5: Mail-Zusammenfassung und Kalender-Abo kurz erklärt. */
function MailStep() {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <View testID="onboarding-mail" style={{ gap: 12 }}>
      <Title>{tr('onboarding.mail.title')}</Title>
      <DigestChoice title={tr('onboarding.mail.digestTitle')} />
      <View style={[styles.card, { backgroundColor: t.surface }]}>
        <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 22 }}>{tr('onboarding.mail.calendar')}</Text>
      </View>
    </View>
  );
}
