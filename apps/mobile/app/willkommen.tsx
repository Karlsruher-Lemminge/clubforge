/**
 * Onboarding beim ersten Login (SPEC.md F-AUTH-04, UMSETZUNG-B P10): Begrüßung mit Anzeigename, Rudel entdecken,
 * Benachrichtigungen erlauben, Verhaltensregeln bestätigen (nur wenn nötig), Mail-Zusammenfassung und Kalender-Abo.
 * Jeder Schritt ist überspringbar; „Fertig“ und „Überspringen“ merken es sich (`member_setting.onboarded_at`, auch
 * offline). Unter Profil lässt es sich erneut aufrufen. Ein Profilbild (AK2) gibt es noch nicht.
 */
import { acceptRules, finishOnboarding, joinRudel, type RudelVisibility, setDisplayName } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../src/club-config';
import { useTerms } from '../src/clubs/branding';
import { useRules } from '../src/data';
import { errorText } from '../src/online';
import { enablePush, notificationPermission, pushSupport } from '../src/push';
import { useMe, useSession } from '../src/session';
import { DigestChoice } from '../src/ui/digest';
import { FAMILY, FS } from '../src/ui/fonts';
import { Button, Card, Group, ListRow, Screen, StatusPill, Text, TextField } from '../src/ui/kit';
import { Markdown } from '../src/ui/markdown';
import { useTheme } from '../src/ui/theme';

/** Offene und „auf Anfrage“-Rudel, in denen ich nicht bin; die aus Abteilungen meiner Rudel zuerst (AK3). */
const Q_SUGGESTED_RUDEL = `
  SELECT r.id, r.name, r.description, r.visibility, d.name AS department_name,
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

type Step = 'hello' | 'rudel' | 'push' | 'rules' | 'mail';

export default function Welcome() {
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { needsAcceptance } = useRules();
  const steps: Step[] = ['hello', 'rudel', 'push', ...(needsAcceptance ? (['rules'] as Step[]) : []), 'mail'];
  const [i, setI] = useState(0);
  const step = steps[Math.min(i, steps.length - 1)];
  const last = i >= steps.length - 1;

  const done = async () => {
    await finishOnboarding(db, me);
    router.replace('/');
  };
  const next = () => (last ? void done() : setI(i + 1));

  return (
    <Screen testID="onboarding">
      <View style={{ maxWidth: 560, width: '100%', alignSelf: 'center', gap: 20 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Text testID="onboarding-progress" style={{ fontSize: FS.sm, color: t.muted }}>
            Schritt {Math.min(i, steps.length - 1) + 1} von {steps.length}
          </Text>
          <Button testID="onboarding-skip-all" kind="ghost" label="Überspringen" onPress={() => void done()} />
        </View>
        {step === 'hello' ? <Hello /> : null}
        {step === 'rudel' ? <RudelStep /> : null}
        {step === 'push' ? <PushStep /> : null}
        {step === 'rules' ? <RulesStep /> : null}
        {step === 'mail' ? <MailStep /> : null}
        <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
          {i > 0 ? <Button kind="secondary" label="Zurück" onPress={() => setI(i - 1)} /> : null}
          <Button testID="onboarding-next" label={last ? 'Fertig' : 'Weiter'} onPress={next} />
        </View>
      </View>
    </Screen>
  );
}

function Title({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, color: t.text }}>
      {children}
    </Text>
  );
}

/** AK1: Begrüßung mit Namen aus der Mitgliederverwaltung; Anzeigename änderbar. */
function Hello() {
  const t = useTheme();
  const E = useAllTerms().event;
  const db = usePowerSync();
  const me = useMe();
  const { data } = useQuery<{ display_name: string; first_name: string | null }>('SELECT display_name, first_name FROM member WHERE id = ?', [me]);
  const row = data[0];
  const [name, setName] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const value = name ?? row?.display_name ?? '';
  return (
    <View testID="onboarding-hello" style={{ gap: 12 }}>
      <Title>{`Willkommen, ${row?.first_name || row?.display_name || ''}!`}</Title>
      <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
        Hier findest du {E.other}, Nachrichten und Neuigkeiten des Vereins. In zwei Minuten ist alles eingerichtet; jeden Schritt kannst du überspringen.
      </Text>
      <TextField
        testID="onboarding-name"
        label="So sehen dich die anderen"
        help="Dein Anzeigename, z. B. ein Spitzname. Weitere Angaben und wer sie sieht: Profil › Profil bearbeiten."
        value={value}
        onChangeText={(v) => {
          setName(v);
          setSaved(false);
        }}
        maxLength={60}
      />
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
        <Button
          testID="onboarding-name-save"
          kind="secondary"
          label={saved ? 'Gespeichert' : 'Namen speichern'}
          disabled={!value.trim() || value.trim() === row?.display_name}
          onPress={() => void setDisplayName(db, me, value.trim()).then(() => setSaved(true))}
        />
        <Button kind="ghost" label="Profil bearbeiten" onPress={() => router.push('/profil/bearbeiten')} />
      </View>
    </View>
  );
}

/** AK3: Rudel passend zu meinen Abteilungen; offenen trete ich mit einem Tipp bei, sonst Anfrage. */
function RudelStep() {
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { data } = useQuery<{
    id: string;
    name: string;
    description: string | null;
    visibility: RudelVisibility;
    department_name: string | null;
    matches: number;
    request_status: string | null;
  }>(Q_SUGGESTED_RUDEL, [me]);
  const [joined, setJoined] = useState<string[]>([]);
  const g = useTerms();
  const terms = useAllTerms();
  const D = terms.department;
  const E = terms.event;
  return (
    <View testID="onboarding-rudel" style={{ gap: 12 }}>
      <Title>{`${g.other} entdecken`}</Title>
      <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
        {`In ${g.a.dat} schreibst du ${terms.channel.in}. Im Kalender siehst du ${E.other} des Vereins und deiner ${g.other}, ${E.other} weiterer ${g.other} erst nach dem Beitritt. Mit „Beitreten“ bist du sofort dabei, mit „Anfragen“ entscheiden die Admins.`}
      </Text>
      {data.length === 0 ? (
        <Text style={{ fontSize: FS.sm, color: t.muted }}>Gerade gibt es keine weiteren offenen {g.other}.</Text>
      ) : (
        <Group>
          {data.map((r) => {
            const pending = r.request_status === 'pending' || (joined.includes(r.id) && r.visibility === 'request');
            const member = joined.includes(r.id) && r.visibility === 'open';
            return (
              <ListRow
                key={r.id}
                testID={`onboarding-rudel-${r.id}`}
                chevron={false}
                title={r.name}
                subtitle={[r.matches ? `passt zu ${D.gender === 'f' ? 'deiner' : 'deinem'} ${D.one}` : r.department_name, r.description].filter(Boolean).join(' · ') || undefined}
                trailing={
                  member ? (
                    <StatusPill label="beigetreten" color={t.going} />
                  ) : pending ? (
                    <StatusPill label="angefragt" color={t.maybe} />
                  ) : (
                    <Button
                      testID={`onboarding-join-${r.id}`}
                      kind="secondary"
                      label={r.visibility === 'open' ? 'Beitreten' : 'Anfragen'}
                      onPress={() => void joinRudel(db, me, r.id, r.visibility).then(() => setJoined([...joined, r.id]))}
                    />
                  )
                }
              />
            );
          })}
        </Group>
      )}
    </View>
  );
}

/** AK4: Erlaubnis für Benachrichtigungen; auf iOS ohne Home-Bildschirm-App stattdessen die Anleitung. */
function PushStep() {
  const t = useTheme();
  const { auth } = useSession();
  const support = pushSupport();
  const [state, setState] = useState<'idle' | 'busy' | 'on' | 'error'>(notificationPermission() === 'granted' ? 'on' : 'idle');
  const [error, setError] = useState<string | null>(null);
  return (
    <View testID="onboarding-push" style={{ gap: 12 }}>
      <Title>Benachrichtigungen</Title>
      <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
        Damit du Absagen, Nachrücken von der Warteliste und Nachrichten mitbekommst. Was genau kommt, stellst du später unter Profil › Benachrichtigungen ein.
      </Text>
      {support === 'needs-install' ? (
        <Card testID="onboarding-push-install" style={{ gap: 6 }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>Zum Home-Bildschirm hinzufügen</Text>
          <Text style={{ fontSize: FS.sm, color: t.text, lineHeight: 20 }}>
            Auf dem iPhone und iPad gibt es Benachrichtigungen nur für Apps auf dem Home-Bildschirm: In Safari auf „Teilen“ tippen, dann „Zum Home-Bildschirm“. Danach
            die App von dort öffnen und Benachrichtigungen unter Profil › Geräte einschalten.
          </Text>
        </Card>
      ) : support === 'unsupported' ? (
        <Text testID="onboarding-push-unsupported" style={{ fontSize: FS.sm, color: t.muted }}>
          Auf diesem Gerät gibt es hier keine Push-Benachrichtigungen. Glocke und Mail funktionieren trotzdem.
        </Text>
      ) : state === 'on' ? (
        <StatusPill testID="onboarding-push-on" label="Benachrichtigungen sind an" color={t.going} />
      ) : (
        <Button
          testID="onboarding-push-enable"
          label="Benachrichtigungen erlauben"
          disabled={state === 'busy'}
          onPress={() => {
            setState('busy');
            enablePush(auth)
              .then(() => setState('on'))
              .catch((e: unknown) => {
                setState('error');
                setError(e instanceof Error && !('status' in e) ? e.message : errorText(e));
              });
          }}
        />
      )}
      {error ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
    </View>
  );
}

/** Verhaltensregeln (F-CHAT-08 AK10), nur wenn eine Bestätigung aussteht. */
function RulesStep() {
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { rules, needsAcceptance } = useRules();
  if (!rules) return null;
  return (
    <View testID="onboarding-rules" style={{ gap: 12 }}>
      <Title>Verhaltensregeln</Title>
      <Card>
        <Markdown source={rules.body} />
      </Card>
      {needsAcceptance ? (
        <Button testID="onboarding-rules-accept" label="Gelesen und einverstanden" onPress={() => void acceptRules(db, me, rules.version)} />
      ) : (
        <StatusPill testID="onboarding-rules-done" label="Bestätigt" color={t.going} />
      )}
      <Text style={{ fontSize: FS.sm, color: t.muted }}>Ohne Bestätigung kannst du alles lesen, aber nichts schreiben.</Text>
    </View>
  );
}

/** AK5: Mail-Zusammenfassung und Kalender-Abo kurz erklärt. */
function MailStep() {
  const t = useTheme();
  return (
    <View testID="onboarding-mail" style={{ gap: 12 }}>
      <Title>Mail und Kalender</Title>
      <DigestChoice title="Zusammenfassung per Mail" />
      <Text style={{ fontSize: FS.md, color: t.text, lineHeight: 22 }}>
        Deine Termine im eigenen Kalender (Apple, Google, Outlook): unter Profil › Kalender-Abo bekommst du einen persönlichen Link.
      </Text>
    </View>
  );
}
