/**
 * Einführung nach der ersten Anmeldung (SPEC.md F-AUTH-04, UMSETZUNG-B P10), ohne Navigation der App (`Shell`): Name und
 * Bild, Gruppen, Benachrichtigungen, Verhaltensregeln (nur wenn nötig), Kalender und Mail. Jede Seite hat einen großen Knopf
 * für das, worum es geht, und einen leisen zum Weitergehen. Das Ende und „Später“ merken es sich
 * (`member_setting.onboarded_at`, auch offline); nach „Später“ erinnert „Heute“ an das, was fehlt (`SetupHint`). Unter Ich
 * lässt sich die Einführung erneut öffnen.
 */
import { acceptRules, type DigestFrequency, dismissBanner, dismissHint, finishOnboarding, fmtTerms, joinRudel, leaveRudel, nameIsFixed, type RudelVisibility, setDigest, setDisplayName, SETUP_HINT } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { useAllTerms, useClubConfig } from '../src/club-config';
import { useTerms } from '../src/clubs/branding';
import { SAME_ORIGIN } from '../src/config';
import { useRules } from '../src/data';
import { useGroupTone } from '../src/group-tones';
import { useErrorText, useI18n } from '../src/i18n';
import { enablePush, notificationPermission, pushSupport } from '../src/push';
import { useMe, useSession } from '../src/session';
import { useBackTarget } from '../src/ui/back';
import { LogoTile } from '../src/ui/brand';
import { useMySetting } from '../src/ui/digest';
import { FAMILY, FS } from '../src/ui/fonts';
import { GroupAvatar } from '../src/ui/group-icon';
import { IcalCard } from '../src/ui/ical-card';
import { ChevronLeft, CalendarDays, Camera, Check, Lock } from '../src/ui/icons';
import { Avatar, Button, CONTROL_TEXT_MAX, FormScroll, Group, IconButton, ListRow, Tag, Text, TextField } from '../src/ui/kit';
import { Markdown } from '../src/ui/markdown';
import { OfficeText } from '../src/ui/office-text';
import { ProfilePhotoStatus, useProfilePhoto } from '../src/ui/profile-photo';
import { RadioRow } from '../src/ui/radio-row';
import { Sheet } from '../src/ui/sheet';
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
  ORDER BY matches DESC, d.sort IS NULL, d.sort, r.name`;

type Step = 'hello' | 'rudel' | 'push' | 'rules' | 'mail';
/** Ab dieser Fensterbreite steht die Einführung als Karte in der Mitte. */
const CARD_MIN = 720;
/** So viele weitere Gruppen stehen da, bevor jemand alle aufklappt. */
const GROUPS_SHOWN = 4;

interface Action {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}
/** Was jede Seite vom Rahmen braucht. */
interface PageProps {
  next: () => void;
  last: boolean;
  frame: (body: ReactNode, main: Action, aside?: Action) => ReactNode;
}

export default function Welcome() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { needsAcceptance } = useRules();
  // Einmal nötig, bleibt die Seite bis zum Ende dabei: Mit der Zustimmung verrutschten sonst die Schritte
  const rules = useRef(false);
  if (needsAcceptance) rules.current = true;
  // Eine App ohne Push bekommt keinen Schritt, der nur das Fehlen erklärt; im Browser hilft der Hinweis weiter
  const push = SAME_ORIGIN || pushSupport() !== 'unsupported';
  const steps: Step[] = ['hello', 'rudel', ...(push ? (['push'] as Step[]) : []), ...(rules.current ? (['rules'] as Step[]) : []), 'mail'];
  const [i, setI] = useState(0);
  const at = Math.min(i, steps.length - 1);
  const step = steps[at];
  const last = at === steps.length - 1;
  const card = useWindowDimensions().width >= CARD_MIN;

  // Eingetippter Name: jeder Weg aus dem ersten Schritt sichert ihn. Gibt es Regeln, nimmt der Server ihn erst nach der
  // Zustimmung an; bis dahin wartet er hier
  const typed = useRef<string | null>(null);
  const keepName = async () => {
    const name = typed.current;
    typed.current = null;
    if (name) await setDisplayName(db, me, name);
  };
  useEffect(() => {
    if (step !== 'hello' && !needsAcceptance) void keepName();
  }, [step, needsAcceptance]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = setI;
  const leave = async (finished: boolean) => {
    await keepName();
    await finishOnboarding(db, me);
    // Wer alles gesehen hat, wird auf „Heute“ nicht noch einmal gefragt
    if (finished) await dismissBanner(db, SETUP_HINT).then(() => dismissHint(db, me, SETUP_HINT));
    router.replace('/');
  };
  const next = () => (last ? void leave(true) : go(at + 1));
  const back = at > 0 ? () => go(at - 1) : undefined;
  useBackTarget(back);

  const frame: PageProps['frame'] = (body, main, aside) => (
    <>
      {/* Neue Seite beginnt oben, auch wenn die vorige gescrollt war */}
      <FormScroll key={step} testID="onboarding" style={card ? { flexGrow: 0, flexShrink: 1 } : { flex: 1 }} contentContainerStyle={{ padding: 16, paddingTop: 8, gap: 14 }}>
        {body}
      </FormScroll>
      <View style={styles.footer}>
        <Button testID="onboarding-next" label={main.label} disabled={main.disabled} onPress={main.onPress} style={{ minHeight: 52 }} />
        {aside ? <Button testID="onboarding-aside" kind="ghost" color={t.text} label={aside.label} onPress={aside.onPress} style={{ minHeight: 48 }} /> : null}
      </View>
    </>
  );
  const page: PageProps = { next, last, frame };

  const inner = (
    <>
      <View style={styles.head}>
        {back ? <IconButton testID="onboarding-back" icon={ChevronLeft} label={tr('common.back')} onPress={back} /> : null}
        <View
          testID="onboarding-progress"
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={tr('onboarding.progress', { step: at + 1, total: steps.length })}
          aria-valuemin={1}
          aria-valuemax={steps.length}
          aria-valuenow={at + 1}
          style={styles.progress}
        >
          {steps.map((s, k) => (
            <View key={s} style={[styles.bar, { backgroundColor: k <= at ? accentText(t) : t.divider }]} />
          ))}
        </View>
        <Button testID="onboarding-skip-all" kind="ghost" color={t.muted} label={tr('onboarding.later')} onPress={() => void leave(false)} />
      </View>
      {step === 'hello' ? <Hello {...page} typed={typed.current} onTyped={(name) => (typed.current = name)} /> : null}
      {step === 'rudel' ? <RudelStep {...page} /> : null}
      {step === 'push' ? <PushStep {...page} /> : null}
      {step === 'rules' ? <RulesStep {...page} /> : null}
      {step === 'mail' ? <MailStep {...page} /> : null}
    </>
  );
  if (!card) return <View style={{ flex: 1, backgroundColor: t.bg }}>{inner}</View>;
  return (
    <View style={{ flex: 1, backgroundColor: t.bg, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
      <View testID="onboarding-card" style={[styles.sheet, { backgroundColor: t.surface, borderColor: t.divider }]}>{inner}</View>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingLeft: 16, paddingRight: 6, paddingTop: 6 },
  progress: { flex: 1, flexDirection: 'row', gap: 5 },
  bar: { flex: 1, height: 5, borderRadius: 3 },
  footer: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 14, gap: 2 },
  sheet: { width: '100%', maxWidth: 560, maxHeight: '100%', borderWidth: 1, borderRadius: CARD_RADIUS, paddingHorizontal: 8, paddingVertical: 6 },
  sample: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1 },
  pick: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingVertical: 8, paddingHorizontal: 12 },
  dot: { width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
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

function Lead({ children }: { children: string }) {
  const t = useTheme();
  return <Text style={{ fontSize: FS.md, color: t.muted, lineHeight: 22 }}>{children}</Text>;
}

function Head({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text, marginTop: 4 }}>
      {children}
    </Text>
  );
}

/** AK1, AK2: wie mich die anderen sehen. Mit Klarnamen steht der Name fest; das Bild ist freiwillig. */
function Hello({ next, frame, typed, onTyped }: PageProps & { typed: string | null; onTyped: (name: string | null) => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const me = useMe();
  const cfg = useClubConfig();
  const { data } = useQuery<{ display_name: string; first_name: string | null; last_name: string | null; avatar_color: string | null }>(
    'SELECT display_name, first_name, last_name, avatar_color FROM member WHERE id = ?',
    [me],
  );
  const row = data[0];
  const photo = useProfilePhoto();
  const [name, setName] = useState(typed);
  const value = name ?? row?.display_name ?? '';
  const fixed = nameIsFixed(cfg, row);
  const short = value.trim().length < 2;
  return frame(
    <View testID="onboarding-hello" style={{ gap: 14 }}>
      <Title>{tr('onboarding.hello.title', { name: row?.first_name || row?.display_name || '' })}</Title>
      <Lead>{tr('onboarding.hello.body')}</Lead>
      <View style={{ alignItems: 'center', gap: 14, paddingVertical: 8 }}>
        <Avatar id={me} name={value} color={row?.avatar_color} size={128} />
        {photo.available ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 }}>
            {photo.take ? <Button testID="profile-photo-take" kind="secondary" icon={Camera} label={tr('onboarding.hello.take')} disabled={photo.busy} onPress={photo.take} /> : null}
            <Button testID="profile-photo-upload" kind="secondary" label={tr('onboarding.hello.choose')} disabled={photo.busy} onPress={photo.choose} />
            {photo.has ? <Button testID="profile-photo-remove" kind={photo.armed ? 'danger' : 'ghost'} label={photo.armed ? tr('profile.photo.confirm') : tr('profile.photo.remove')} onPress={photo.remove} /> : null}
          </View>
        ) : null}
        <ProfilePhotoStatus photo={photo} name={value} />
      </View>
      {fixed ? (
        <Group testID="onboarding-name-fixed">
          <ListRow title={value} subtitle={<OfficeText style={{ fontSize: FS.sm, color: t.muted }}>{tr('onboarding.hello.nameFixed')}</OfficeText>} trailing={<Lock size={16} color={t.muted} />} />
        </Group>
      ) : (
        <TextField
          testID="onboarding-name"
          label={tr('onboarding.hello.nameLabel')}
          value={value}
          onChangeText={(v) => {
            setName(v);
            const n = v.trim();
            onTyped(n.length >= 2 && n !== row?.display_name ? n : null);
          }}
          maxLength={40}
        />
      )}
      {photo.available && !photo.has ? <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr('onboarding.hello.optional')}</Text> : null}
    </View>,
    { label: tr('common.next'), onPress: next, disabled: !fixed && !!row && short },
  );
}

/** Gruppen, in denen ich schon bin, etwa vom Verein eingetragen. Austreten geht nicht überall (wie `rudel_leave`). */
const Q_JOINED_RUDEL = `
  SELECT r.id, r.name, r.description, r.visibility, r.color, d.name AS department_name, 0 AS matches, NULL AS request_status,
         r.kind = 'normal' AND rm.role = 'member' AND rm.source NOT IN ('auto', 'google') AS may_leave,
         rm.source IN ('auto', 'google') AS from_club
  FROM rudel r JOIN rudel_membership rm ON rm.rudel_id = r.id AND rm.member_id = ?1
  LEFT JOIN department d ON d.id = r.department_id
  WHERE r.kind <> 'all_members' AND r.archived_at IS NULL
  ORDER BY d.sort IS NULL, d.sort, r.name`;

interface Suggested {
  id: string;
  name: string;
  description: string | null;
  visibility: RudelVisibility;
  color: string | null;
  department_name: string | null;
  matches: number;
  request_status: string | null;
  /** nur bei Gruppen, in denen ich schon bin */
  may_leave?: number;
  from_club?: number;
}

/**
 * AK3: Gruppen antippen und allen gewählten auf einmal beitreten; wo Admins zustimmen, geht eine Anfrage raus. Oben steht,
 * wo man schon dabei ist; dort abgewählt heißt austreten.
 */
function RudelStep({ next, frame }: PageProps) {
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const g = useTerms();
  const terms = useAllTerms();
  const { data } = useQuery<Suggested>(Q_SUGGESTED_RUDEL, [me]);
  const { data: joined } = useQuery<Suggested>(Q_JOINED_RUDEL, [me]);
  const [picked, setPicked] = useState<string[]>([]);
  const [dropped, setDropped] = useState<string[]>([]);
  const leaving = joined.filter((r) => r.may_leave && dropped.includes(r.id));
  const [busy, setBusy] = useState(false);
  const fits = data.filter((r) => r.matches);
  const others = data.filter((r) => !r.matches);
  const chosen = data.filter((r) => picked.includes(r.id) && r.request_status !== 'pending');
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const join = async () => {
    setBusy(true);
    for (const r of chosen) await joinRudel(db, me, r.id, r.visibility);
    for (const r of leaving) await leaveRudel(db, me, r.id);
    next();
  };
  const poss = terms.department.gender === 'f' ? tr('onboarding.rudel.possFem') : tr('onboarding.rudel.possOther');
  const label = leaving.length
    ? tr('onboarding.rudel.save')
    : !chosen.length
    ? tr('common.next')
    : chosen.every((r) => r.visibility === 'request')
      ? tr('onboarding.rudel.ask')
      : chosen.length === 1
        ? tr('onboarding.rudel.joinOne')
        : tr('onboarding.rudel.joinMany', { count: chosen.length, groups: g.other });
  return frame(
    <View testID="onboarding-rudel" style={{ gap: 12 }}>
      <Title>{fmtTerms(tr('onboarding.rudel.title'), g)}</Title>
      {data.length ? <Lead>{fmtTerms(tr('onboarding.rudel.body'), g, terms)}</Lead> : <Lead>{fmtTerms(tr('onboarding.rudel.empty'), g)}</Lead>}
      {joined.length ? (
        <View testID="onboarding-joined" style={{ gap: 12 }}>
          <Head>{tr('onboarding.rudel.joined')}</Head>
          <PickList id="joined" list={joined} picked={joined.filter((r) => !leaving.includes(r)).map((r) => r.id)} onToggle={(id) => setDropped((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))} collapse={false} />
        </View>
      ) : null}
      {fits.length ? (
        <>
          <Head>{fmtTerms(tr('onboarding.rudel.match', { poss }), g, terms)}</Head>
          <PickList id="match" list={fits} picked={picked} onToggle={toggle} />
        </>
      ) : null}
      {others.length ? (
        <>
          {fits.length || joined.length ? <Head>{fmtTerms(tr('onboarding.rudel.others'), g)}</Head> : null}
          <PickList id="rudel" list={others} picked={picked} onToggle={toggle} />
        </>
      ) : null}
    </View>,
    { label, onPress: chosen.length || leaving.length ? () => void join() : next, disabled: busy },
    chosen.length && !leaving.length ? { label: tr('onboarding.rudel.none'), onPress: next } : undefined,
  );
}

/** Lange Listen zeigen erst ein paar Gruppen, der Rest kommt auf Tipp; Angetipptes bleibt sichtbar. */
function PickList({ id, list, picked, onToggle, collapse = true }: { id: string; list: Suggested[]; picked: string[]; onToggle: (id: string) => void; collapse?: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const [all, setAll] = useState(false);
  const shown = all || !collapse || list.length <= GROUPS_SHOWN + 1 ? list : list.filter((r, i) => i < GROUPS_SHOWN || picked.includes(r.id));
  return (
    <Group>
      {shown.map((r) => <PickRow key={r.id} r={r} on={picked.includes(r.id)} onPress={() => onToggle(r.id)} />)}
      {shown.length < list.length ? <Button testID={`onboarding-${id}-all`} kind="ghost" color={t.text} label={tr('onboarding.rudel.all', { count: list.length })} onPress={() => setAll(true)} style={{ minHeight: 48 }} /> : null}
    </Group>
  );
}

function PickRow({ r, on, onPress }: { r: Suggested; on: boolean; onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const tone = useGroupTone();
  const pending = r.request_status === 'pending';
  const fixed = r.may_leave === 0;
  const sub = [r.from_club ? tr('onboarding.rudel.fixed') : r.may_leave === undefined && r.visibility === 'request' ? tr('onboarding.rudel.request') : null, r.description || (r.matches ? null : r.department_name)].filter(Boolean).join('. ');
  const checked = on && !pending;
  return (
    <Pressable
      testID={`onboarding-pick-${r.id}`}
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled: pending || fixed }}
      aria-checked={checked}
      disabled={pending || fixed}
      onPress={onPress}
      style={(s) => [styles.pick, checked && { backgroundColor: t.surface2 }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
    >
      <GroupAvatar id={r.id} name={r.name} color={tone(r.id, r.color)} size={40} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>{r.name}</Text>
        {sub ? <Text numberOfLines={2} maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ fontSize: FS.sm, color: t.muted }}>{sub}</Text> : null}
      </View>
      {pending ? (
        <Tag label={tr('onboarding.rudel.requested')} tone="chip" />
      ) : (
        <View style={[styles.dot, checked ? { backgroundColor: t.text } : { borderWidth: 2, borderColor: t.faint }]}>{checked ? <Check size={18} color={t.bg} strokeWidth={3} /> : null}</View>
      )}
    </Pressable>
  );
}

/** AK4: Erlaubnis für Benachrichtigungen; auf iOS ohne Home-Bildschirm-App stattdessen die Anleitung. */
function PushStep({ next, frame }: PageProps) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const showError = useErrorText();
  const { auth } = useSession();
  const support = pushSupport();
  const [state, setState] = useState<'idle' | 'busy' | 'on'>(notificationPermission() === 'granted' ? 'on' : 'idle');
  const [error, setError] = useState<unknown>(null);
  // Einmal abgelehnt fragt der Browser nicht noch einmal: dann geht es nur weiter
  const denied = support === 'ok' && notificationPermission() === 'denied';
  const ask = support === 'ok' && state !== 'on' && !denied;
  const allow = () => {
    setState('busy');
    setError(null);
    enablePush(auth).then(
      () => {
        setState('on');
        next();
      },
      (e: unknown) => {
        setState('idle');
        setError(e);
      },
    );
  };
  return frame(
    <View testID="onboarding-push" style={{ gap: 12 }}>
      <Title>{tr('onboarding.push.title')}</Title>
      <Lead>{tr('onboarding.push.body')}</Lead>
      {(['cancel', 'wait', 'chat'] as const).map((k) => (
        <View key={k} style={[styles.sample, { backgroundColor: t.surface, borderColor: t.divider }]}>
          <LogoTile size={36} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr(`onboarding.push.samples.${k}Title`)}</Text>
            <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(`onboarding.push.samples.${k}Text`)}</Text>
          </View>
        </View>
      ))}
      <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr('onboarding.push.note')}</Text>
      {support === 'needs-install' ? (
        <View testID="onboarding-push-install" style={[styles.sample, { backgroundColor: t.surface, borderColor: t.divider, flexDirection: 'column', alignItems: 'stretch', gap: 6 }]}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('onboarding.push.installTitle')}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{tr('onboarding.push.installBody')}</Text>
        </View>
      ) : support === 'unsupported' ? (
        <Text testID="onboarding-push-unsupported" style={{ fontSize: FS.sm, color: t.muted }}>
          {tr('onboarding.push.unsupported')}
        </Text>
      ) : state === 'on' ? (
        <Done testID="onboarding-push-on" label={tr('onboarding.push.on')} />
      ) : null}
      {denied ? <Text testID="onboarding-push-denied" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.muted, lineHeight: 20 }}>{tr('profile.devices.notAllowed')}</Text> : null}
      {error != null && !denied ? <Text accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>{showError(error)}</Text> : null}
    </View>,
    ask ? { label: tr('onboarding.push.allow'), onPress: allow, disabled: state === 'busy' } : { label: tr('common.next'), onPress: next },
    ask ? { label: tr('onboarding.push.notNow'), onPress: next } : undefined,
  );
}

function Done({ label, testID }: { label: string; testID: string }) {
  const t = useTheme();
  return (
    <View testID={testID} style={[styles.on, { backgroundColor: t.chip }]}>
      <Check size={20} color={t.onChip} strokeWidth={2.5} />
      <Text style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.onChip }}>{label}</Text>
    </View>
  );
}

/** Verhaltensregeln (F-CHAT-08 AK10), nur wenn eine Bestätigung aussteht. */
function RulesStep({ next, frame }: PageProps) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const { rules, needsAcceptance } = useRules();
  const ask = !!rules && needsAcceptance;
  return frame(
    <View testID="onboarding-rules" style={{ gap: 12 }}>
      <Title>{tr('onboarding.rules.title')}</Title>
      {rules ? (
        <Group style={{ padding: 14 }}>
          <Markdown source={rules.body} />
        </Group>
      ) : null}
      {ask ? <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr('onboarding.rules.need')}</Text> : <Done testID="onboarding-rules-done" label={tr('profile.rules.done')} />}
    </View>,
    ask ? { label: tr('onboarding.rules.accept'), onPress: () => void acceptRules(db, me, rules.version).then(next) } : { label: tr('common.next'), onPress: next },
    ask ? { label: tr('onboarding.rules.later'), onPress: next } : undefined,
  );
}

/** AK5: Kalender verbinden und Übersicht per Mail wählen. */
function MailStep({ next, last, frame }: PageProps) {
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const g = useTerms();
  const terms = useAllTerms();
  const { digest } = useMySetting();
  const [ical, setIcal] = useState(false);
  return frame(
    <View testID="onboarding-mail" style={{ gap: 12 }}>
      <Title>{fmtTerms(tr('onboarding.mail.title'), g, terms)}</Title>
      <Head>{tr('onboarding.mail.calendar')}</Head>
      <Group>
        <ListRow testID="onboarding-ical" icon={CalendarDays} title={tr('onboarding.mail.connect')} subtitle={tr('onboarding.mail.connectHelp')} onPress={() => setIcal(true)} />
      </Group>
      <Head>{tr('onboarding.mail.digestTitle')}</Head>
      <View testID="digest" accessibilityRole="radiogroup" accessibilityLabel={tr('onboarding.mail.digestTitle')}>
        <Group>
          {(['daily', 'weekly', 'off'] as const satisfies readonly DigestFrequency[]).map((k) => (
            <RadioRow key={k} testID={`digest-${k}`} label={tr(`onboarding.mail.${k}`)} help={tr(`onboarding.mail.${k}Help`)} on={digest === k} onPress={() => void setDigest(db, me, k)} />
          ))}
        </Group>
      </View>
      {ical ? (
        <Sheet testID="onboarding-ical-sheet" title={tr('onboarding.mail.connect')} onClose={() => setIcal(false)}>
          <IcalCard />
        </Sheet>
      ) : null}
    </View>,
    { label: tr(last ? 'common.done' : 'common.next'), onPress: next },
  );
}
