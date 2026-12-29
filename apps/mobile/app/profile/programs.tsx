/**
 * Ich › Zugriff für Programme (Entwurf 0.9 § 4 und 6): eigene Keys anlegen und widerrufen, verbundene Assistenten trennen. Der Key erscheint genau einmal. Ist
 * die Anmeldung älter als zehn Minuten, geht dem Anlegen eine neue voraus; abgemeldet wird dabei niemand, die Daten auf
 * dem Gerät bleiben. Nur online.
 */
import { dateLocale, fmtDayLong, PERSONAL_RIGHTS, type PersonalRight } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms } from '../../src/club-config';
import { useErrorText, useI18n } from '../../src/i18n';
import { useSession } from '../../src/session';
import { useLeaveGuard } from '../../src/ui/back';
import { FS } from '../../src/ui/fonts';
import { KeyRound, Plug } from '../../src/ui/icons';
import { SecretBox, whenText } from '../../src/ui/integrations-admin';
import { Button, Chip, ConfirmButton, DetailScreen, Loading, Section, Text, TextField } from '../../src/ui/kit';
import { ChoiceGrid, IconTile, Panel } from '../../src/ui/profile-kit';
import { SignInAgain } from '../../src/ui/sign-in-again';
import { useTheme } from '../../src/ui/theme';

interface Key {
  id: string;
  name: string;
  rights: PersonalRight[];
  expires_at: string;
  last_used_at: string | null;
}
interface Connection {
  id: string;
  name: string;
  host: string;
  rights: PersonalRight[];
  last_used_at: string | null;
}
interface Listing {
  enabled: boolean;
  allowed: PersonalRight[];
  fresh: boolean;
  provider_stale: boolean;
  max: number;
  keys: Key[];
  mcp_url: string | null;
  connections: Connection[];
}

const BASE = '/api/v1/me/personal-keys';
const DAYS = [30, 90, 365] as const;

export default function Programs() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const showError = useErrorText();
  const { auth } = useSession();
  const [data, setData] = useState<Listing | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await auth.apiGet<Listing>(BASE));
    } catch (e) {
      setError(e);
    }
  }, [auth]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      return true;
    } catch (e) {
      setError(e);
      return false;
    } finally {
      await load();
      setBusy(false);
    }
  };
  const create = (name: string, rights: PersonalRight[], days: number) =>
    act(async () => setSecret((await auth.apiSend<{ key: string }>('POST', BASE, { name, rights, days })).key));

  const muted = { fontSize: FS.md - 1, color: t.muted, lineHeight: 21 };
  return (
    <DetailScreen testID="programs-page" title={tr('personal.title')} back="/profile">
      <View style={{ maxWidth: 800, width: '100%', gap: 18 }}>
        <Text style={muted}>{tr('personal.subtitle')}</Text>
        {error ? (
          <Text testID="programs-error" accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>
            {showError(error)}
          </Text>
        ) : null}
        {secret ? <SecretBox s={{ kind: 'token', value: secret }} body={tr('personal.shown')} onDone={() => setSecret(null)} /> : null}
        {!data ? (
          error ? null : <Loading />
        ) : (
          <>
            {!data.enabled || !data.allowed.length ? (
              <Panel testID="programs-unavailable" dashed>
                <Text style={muted}>{tr(data.enabled ? 'personal.notAllowed' : 'personal.off')}</Text>
              </Panel>
            ) : data.keys.length >= data.max ? (
              <Panel testID="programs-full" dashed>
                <Text style={muted}>{tr('personal.new.full', { max: data.max })}</Text>
              </Panel>
            ) : secret ? null : data.fresh ? (
              <NewKey allowed={data.allowed} busy={busy} onCreate={create} />
            ) : (
              <SignInAgain testID="key-sign-in" body={tr('personal.login.body')} providerStale={data.provider_stale} onDone={load} />
            )}
            <Section title={tr('personal.keys')} testID="programs-keys">
              {data.keys.length ? null : <Text style={muted}>{tr('personal.none')}</Text>}
              {data.keys.map((k) => (
                <Panel key={k.id} testID={`key-${k.id}`}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <IconTile icon={KeyRound} filled />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>{k.name}</Text>
                      <Text style={muted}>{k.rights.map((r) => tr(`personal.right.${r}`)).join(', ')}</Text>
                    </View>
                  </View>
                  <Text style={muted}>
                    {tr('personal.expires', { day: fmtDayLong(k.expires_at, dateLocale(locale), 'other') })}
                    {' · '}
                    {k.last_used_at ? tr('personal.lastUsed', { when: whenText(k.last_used_at, tr, locale) }) : tr('personal.neverUsed')}
                  </Text>
                  <View style={{ alignSelf: 'flex-start' }}>
                    <ConfirmButton
                      testID={`key-${k.id}-revoke`}
                      label={tr('personal.revoke')}
                      confirm={tr('personal.revokeConfirm')}
                      disabled={busy}
                      onPress={() => void act(() => auth.apiSend('DELETE', `${BASE}/${k.id}`))}
                    />
                  </View>
                </Panel>
              ))}
            </Section>
            <Section title={tr('personal.connections.title')} testID="programs-connections">
              {data.mcp_url && data.allowed.length ? (
                <Panel testID="programs-mcp-url" style={{ gap: 6 }}>
                  <Text style={muted}>{tr('personal.connections.how')}</Text>
                  <Text selectable style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>
                    {data.mcp_url}
                  </Text>
                </Panel>
              ) : null}
              {data.connections.length ? null : <Text style={muted}>{tr('personal.connections.none')}</Text>}
              {data.connections.map((c) => (
                <Panel key={c.id} testID={`connection-${c.id}`}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <IconTile icon={Plug} filled />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>{c.name}</Text>
                      <Text style={muted}>{c.rights.map((r) => tr(`personal.right.${r}`)).join(', ')}</Text>
                    </View>
                  </View>
                  <Text style={muted}>
                    {tr('personal.connections.from', { host: c.host })}
                    {' · '}
                    {c.last_used_at ? tr('personal.lastUsed', { when: whenText(c.last_used_at, tr, locale) }) : tr('personal.neverUsed')}
                  </Text>
                  <View style={{ alignSelf: 'flex-start' }}>
                    <ConfirmButton
                      testID={`connection-${c.id}-disconnect`}
                      label={tr('personal.connections.disconnect')}
                      confirm={tr('personal.connections.disconnectConfirm')}
                      disabled={busy}
                      onPress={() => void act(() => auth.apiSend('DELETE', `${BASE}/connections/${c.id}`))}
                    />
                  </View>
                </Panel>
              ))}
            </Section>
          </>
        )}
      </View>
    </DetailScreen>
  );
}

function NewKey({ allowed, busy, onCreate }: { allowed: PersonalRight[]; busy: boolean; onCreate: (name: string, rights: PersonalRight[], days: number) => Promise<boolean> }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const terms = useAllTerms();
  const [name, setName] = useState('');
  // ohne Vorauswahl: Wer einen Key anlegt, soll jedes Recht bewusst geben
  const [picked, setPicked] = useState<PersonalRight[]>([]);
  const [days, setDays] = useState<(typeof DAYS)[number]>(30);
  useLeaveGuard(!!name.trim() || picked.length > 0);
  // eine inzwischen entzogene Freigabe fällt aus der Auswahl
  const rights = picked.filter((r) => allowed.includes(r));
  const label = { fontSize: FS.sm + 1, color: t.muted };
  return (
    <Panel testID="key-new" style={{ gap: 14 }}>
      <Text accessibilityRole="header" style={{ fontSize: FS.lg, fontWeight: '700', color: t.text }}>
        {tr('personal.new.title')}
      </Text>
      <Text style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 21 }}>{tr('personal.warning')}</Text>
      <TextField testID="key-name" label={tr('personal.new.name')} placeholder={tr('personal.new.namePlaceholder')} value={name} onChangeText={setName} maxLength={60} style={{ backgroundColor: t.bg }} />
      <View style={{ gap: 8 }}>
        <Text style={label}>{tr('personal.new.rights')}</Text>
        {PERSONAL_RIGHTS.filter((r) => allowed.includes(r)).map((r) => (
          <View key={r} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 4 }}>
            <Chip testID={`key-right-${r}`} label={tr(`personal.right.${r}`)} selected={rights.includes(r)} onPress={() => setPicked(rights.includes(r) ? rights.filter((x) => x !== r) : [...rights, r])} />
            <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, fontSize: FS.sm, color: t.muted, lineHeight: 19 }}>{tr(`personal.rightHelp.${r}`, { events: terms.event.other, groups: terms.group.other })}</Text>
          </View>
        ))}
      </View>
      <View style={{ gap: 8 }}>
        <Text style={label}>{tr('personal.new.days')}</Text>
        <ChoiceGrid
          label={tr('personal.new.days')}
          value={String(days)}
          onChange={(k) => setDays(Number(k) as (typeof DAYS)[number])}
          options={DAYS.map((d) => ({ key: String(d), label: tr('personal.new.daysOption', { count: d }), testID: `key-days-${d}` }))}
        />
      </View>
      <Button testID="key-create" label={tr('personal.new.create')} disabled={busy || !name.trim() || !rights.length} onPress={() => void onCreate(name.trim(), rights, days).then((ok) => ok && (setName(''), setPicked([])))} />
    </Panel>
  );
}
