/** Profil einer Person (F-MEM-02): immer sichtbare Angaben, freigegebene Felder, Rudel und „Nachricht“. */
import { DISCIPLINES, FIELD_LABEL, formatBirthday, PROFILE_FIELDS, type ProfileField, type ProfileValues, startDirect } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect } from 'react';
import { Linking, View } from 'react-native';

import { useProfile } from '../../src/data';
import { useMe } from '../../src/session';
import { Avatar, Body, Button, Card, Empty, Loading, Muted, Pill, Row, Screen, Title } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

function fieldText(field: ProfileField, v: ProfileValues): string {
  switch (field) {
    case 'birthday':
      return v.birthday ? formatBirthday(v.birthday) : '';
    case 'disciplines':
      return (v.disciplines ?? []).map((d) => DISCIPLINES.find((x) => x.id === d)?.label ?? d).join(', ');
    case 'instagram':
      return v.instagram ? `@${v.instagram}` : '';
    default:
      return String(v[field] ?? '');
  }
}

/** Telefon, E-Mail, Strava und Instagram öffnen die passende App. */
function linkOf(field: ProfileField, v: ProfileValues): string | null {
  switch (field) {
    case 'phone':
      return v.phone ? `tel:${v.phone.replace(/[^\d+]/g, '')}` : null;
    case 'contact_email':
      return v.contact_email ? `mailto:${v.contact_email}` : null;
    case 'strava':
      return v.strava ?? null;
    case 'instagram':
      return v.instagram ? `https://www.instagram.com/${v.instagram}` : null;
    default:
      return null;
  }
}

export default function MemberProfile() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const db = usePowerSync();
  const me = useMe();
  const { row, isLoading, fields, rudel } = useProfile(id);
  const own = id === me;

  // Das eigene Profil bearbeitet man unter „Profil“
  useEffect(() => {
    if (own) router.replace('/profil/bearbeiten');
  }, [own]);

  if (own || isLoading) return <Loading />;
  if (!row) return <Empty>Dieses Profil gibt es nicht (mehr).</Empty>;

  const shown = PROFILE_FIELDS.filter((f) => fieldText(f, fields));
  const message = async () => {
    const chat = await startDirect(db, me, [id]);
    router.push(`/chats/${chat}`);
  };

  return (
    <Screen testID="member-profile">
      <Row>
        <Button kind="secondary" label="‹ Zurück" onPress={() => (router.canGoBack() ? router.back() : router.replace('/verzeichnis'))} />
      </Row>
      <Row style={{ gap: 14 }}>
        <Avatar id={row.id} name={row.display_name} color={row.avatar_color} size={72} />
        <View style={{ flex: 1 }}>
          <Title testID="profile-name">{row.display_name}</Title>
          <Muted testID="profile-fullname">{`${row.first_name} ${row.last_name}`}</Muted>
        </View>
      </Row>
      <Button testID="profile-message" label="Nachricht" onPress={() => void message()} />

      <Card testID="profile-club">
        {row.joined_year ? <Body testID="profile-since">{`Mitglied seit ${row.joined_year}`}</Body> : null}
        {row.departments ? <Body testID="profile-departments">{`Abteilungen: ${row.departments}`}</Body> : null}
        {row.roles ? (
          <Row style={{ flexWrap: 'wrap' }}>
            {row.roles.split(', ').map((r) => (
              <Pill key={r} testID="profile-role" label={r} color={t.primary} />
            ))}
          </Row>
        ) : null}
      </Card>

      {rudel.length > 0 ? (
        <View testID="profile-rudel" style={{ gap: 8 }}>
          <Body style={{ fontWeight: '700' }}>Rudel</Body>
          {rudel.map((r) => (
            <Card key={r.id} testID={`profile-rudel-${r.id}`} onPress={() => router.push(`/rudel/${r.id}`)}>
              <Row>
                <Avatar name={r.name} color={r.color} />
                <Body style={{ flex: 1 }}>{r.name}</Body>
                {r.role === 'admin' ? <Pill label="Admin" color="#095291" /> : null}
              </Row>
            </Card>
          ))}
        </View>
      ) : null}

      <View style={{ gap: 8 }}>
        <Body style={{ fontWeight: '700' }}>Weitere Angaben</Body>
        {shown.length === 0 ? <Muted testID="profile-no-fields">{`${row.display_name} hat keine weiteren Angaben für dich freigegeben.`}</Muted> : null}
        {shown.map((f) => {
          const link = linkOf(f, fields);
          return (
            <Card key={f} testID={`profile-field-${f}`} onPress={link ? () => void Linking.openURL(link) : undefined}>
              <Muted>{FIELD_LABEL[f]}</Muted>
              <Body testID={`profile-field-${f}-value`} style={link ? { color: t.primary } : undefined}>
                {fieldText(f, fields)}
              </Body>
            </Card>
          );
        })}
      </View>
    </Screen>
  );
}
