/** Verwaltung: wer einen zweiten Schritt beim Anmelden braucht (Anmeldung) und Zurücksetzen bei verlorenem Gerät (Mitglieder). */
import { secondStepRules } from '@clubforge/core';
import { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';

import { ApiError } from '../auth/types';
import { useClubConfig } from '../club-config';
import { useErrorText, useI18n } from '../i18n';
import { useSession } from '../session';
import { type AdminAction, Hint } from './admin';
import { FS } from './fonts';
import { Button, Group, Section, SwitchRow, Text } from './kit';
import { SignInAgain } from './sign-in-again';
import { CARD_RADIUS, useTheme } from './theme';

interface Count {
  total: number;
  ready: number;
}
interface Overview {
  admins: Count;
  all: Count;
  roles: (Count & { id: string; name: string })[];
  grace_days: number;
}

export function SecondStepRules({ action }: { action: AdminAction }) {
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const rules = secondStepRules(useClubConfig());
  const [data, setData] = useState<Overview | null>(null);
  const load = useCallback(async () => {
    setData(await auth.apiGet<Overview>('/api/v1/admin/second-factor').catch(() => null));
  }, [auth]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!data) return null;
  const save = (next: { all?: boolean; roles?: string[] }) => {
    const v = { ...rules, ...next };
    void action.save('sign_in', { second_factor_all: v.all, second_factor_roles: v.roles.filter((id) => data.roles.some((r) => r.id === id)) });
  };
  const count = (c: Count) => tr('admin.second.count', { ready: c.ready, total: c.total });
  return (
    <Section title={tr('auth.second.title')} testID="second-rules">
      <View style={{ gap: 10 }}>
        <Hint>{tr('admin.second.intro')}</Hint>
        <Group>
          <SwitchRow testID="second-rule-admins" label={tr('admin.second.admins')} help={`${tr('admin.second.always')} ${count(data.admins)}`} value disabled onChange={() => undefined} />
          {data.roles.map((r) => (
            <SwitchRow
              key={r.id}
              testID={`second-rule-${r.id}`}
              label={r.name}
              help={count(r)}
              value={rules.all || rules.roles.includes(r.id)}
              disabled={rules.all || action.busy}
              onChange={(on) => save({ roles: on ? [...rules.roles, r.id] : rules.roles.filter((x) => x !== r.id) })}
            />
          ))}
          <SwitchRow testID="second-rule-all" label={tr('admin.second.all')} help={count(data.all)} value={rules.all} disabled={action.busy} onChange={(on) => save({ all: on })} />
        </Group>
        <Hint>{tr('admin.second.grace', { count: data.grace_days })}</Hint>
      </View>
    </Section>
  );
}

export interface SecondStepMember {
  id: string;
  display_name: string;
  /** Arten des zweiten Schritts; fehlt bei älteren Servern */
  second_factor?: string[];
  second_factor_required?: boolean;
}

export function SecondStepOfMember({ m, own, onDone }: { m: SecondStepMember; own: boolean; onDone: () => void }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const errorText = useErrorText();
  const [asking, setAsking] = useState(false);
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!m.second_factor) return null;
  const has = m.second_factor.length > 0;
  const kinds = m.second_factor.map((k) => tr(k === 'passkey' ? 'auth.second.passkey' : 'auth.second.totp')).join(', ');
  const reset = async () => {
    setBusy(true);
    setError(null);
    try {
      await auth.apiSend('POST', `/api/v1/admin/second-factor/${m.id}/reset`);
      setAsking(false);
      setStale(false);
      onDone();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'login_required') setStale(true);
      else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <View testID="member-second" style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <Text style={{ fontSize: FS.sm, color: t.muted }}>
          {tr('admin.second.member', { state: has ? kinds : tr(m.second_factor_required ? 'admin.second.missing' : 'admin.second.none') })}
        </Text>
        {has && !own && !asking ? <Button testID="member-second-reset" kind="ghost" color={t.danger} label={tr('admin.second.reset')} onPress={() => setAsking(true)} /> : null}
      </View>
      {asking ? (
        <View testID="member-second-confirm" style={{ gap: 8, padding: 12, borderRadius: CARD_RADIUS, borderWidth: 1, borderColor: t.border, backgroundColor: t.surface }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('admin.second.resetTitle')}</Text>
          <Text style={{ fontSize: FS.sm, lineHeight: 20, color: t.muted }}>{tr('admin.second.resetBody', { name: m.display_name })}</Text>
          {error ? <Text accessibilityRole="alert" style={{ fontSize: FS.sm, color: t.danger }}>{error}</Text> : null}
          {stale ? (
            <SignInAgain testID="member-second-sign-in" body={tr('admin.second.signIn')} onDone={async () => setStale(false)} />
          ) : null}
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {stale ? null : <Button testID="member-second-yes" kind="danger" label={tr('admin.second.reset')} disabled={busy} onPress={() => void reset()} />}
            <Button testID="member-second-no" kind="ghost" label={tr('common.cancel')} disabled={busy} onPress={() => { setAsking(false); setStale(false); }} />
          </View>
        </View>
      ) : null}
    </View>
  );
}
