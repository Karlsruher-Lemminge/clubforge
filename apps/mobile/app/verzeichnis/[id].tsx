/** Profil einer Person (F-MEM-02): immer sichtbare Angaben, freigegebene Felder, Rudel und „Nachricht“. */
import { type DisciplineOption, disciplinesOf, formatBirthday, PROFILE_FIELDS, type ProfileField, type ProfileValues, startDirect } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';

import { useAllTerms, useClubConfig, useModule } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useProfile, useReportedTargets } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { FAMILY, FS } from '../../src/ui/fonts';
import { Avatar, Button, EmptyState, Group, ListRow, Loading, NavyHeader, Screen, Section, StatusPill, Text } from '../../src/ui/kit';
import { ReportDialog } from '../../src/ui/report';
import { useTheme } from '../../src/ui/theme';

function fieldText(field: ProfileField, v: ProfileValues, disciplines: DisciplineOption[] = []): string {
  switch (field) {
    case 'birthday':
      return v.birthday ? formatBirthday(v.birthday) : '';
    case 'disciplines':
      return (v.disciplines ?? []).map((d) => disciplines.find((x) => x.id === d)?.label ?? d).join(', ');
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
  const { t: tr } = useI18n();
  const g = useTerms();
  const terms = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const disciplines = disciplinesOf(useClubConfig());
  const dm = useModule('direct_messages');
  const { row, isLoading, fields, rudel } = useProfile(id);
  const own = id === me;
  const [reporting, setReporting] = useState(false);
  const reported = useReportedTargets('member_profile').has(id);

  // Das eigene Profil bearbeitet man unter „Profil“
  useEffect(() => {
    if (own) router.replace('/profil/bearbeiten');
  }, [own]);

  const back = () => (router.canGoBack() ? router.back() : router.replace('/verzeichnis'));
  if (own || isLoading)
    return (
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        <NavyHeader onBack={back} />
        <Loading />
      </View>
    );
  if (!row)
    return (
      <View style={{ flex: 1, backgroundColor: t.bg }}>
        <NavyHeader onBack={back} />
        <EmptyState>{tr('directory.notFound')}</EmptyState>
      </View>
    );

  const shown = PROFILE_FIELDS.filter((f) => fieldText(f, fields, disciplines));
  const message = async () => {
    const chat = await startDirect(db, me, [id]);
    router.push(`/chats/${chat}`);
  };

  return (
    <View testID="member-profile" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader onBack={back}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <Avatar id={row.id} name={row.display_name} color={row.avatar_color} size={72} />
          <View style={{ flex: 1 }}>
            <Text testID="profile-name" accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 33, color: t.onNavy }}>
              {row.display_name}
            </Text>
            <Text testID="profile-fullname" style={{ fontSize: FS.md, color: t.mutedOnNavy }}>{`${row.first_name} ${row.last_name}`}</Text>
          </View>
        </View>
      </NavyHeader>
      <Screen>
        <View style={{ maxWidth: 720, gap: 20 }}>
          {dm ? <Button testID="profile-message" label={tr('directory.sendMessage')} onPress={() => void message()} /> : null}

          {row.joined_year || row.departments || row.roles ? (
            <Group testID="profile-club">
              {row.joined_year ? <ListRow testID="profile-since" title={tr('directory.memberSince', { member: terms.member.one, year: row.joined_year })} /> : null}
              {row.departments ? <ListRow testID="profile-departments" title={`${terms.department.other}: ${row.departments}`} /> : null}
              {row.roles ? (
                <View style={[{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 14 }]}>
                  {row.roles.split(', ').map((r) => (
                    <StatusPill key={r} testID="profile-role" label={r} color={t.primary} />
                  ))}
                </View>
              ) : null}
            </Group>
          ) : null}

          {rudel.length > 0 ? (
            <Section title={g.other} testID="profile-rudel">
              <Group>
                {rudel.map((r) => (
                  <ListRow
                    key={r.id}
                    testID={`profile-rudel-${r.id}`}
                    onPress={() => router.push(`/rudel/${r.id}`)}
                    leading={<Avatar name={r.name} color={r.color} />}
                    title={r.name}
                    trailing={r.role === 'admin' ? <StatusPill label={tr('directory.admin')} color={t.primary} /> : undefined}
                  />
                ))}
              </Group>
            </Section>
          ) : null}

          <Section title={tr('directory.more')}>
            {shown.length === 0 ? (
              <Text testID="profile-no-fields" style={{ fontSize: FS.md, color: t.muted }}>{tr('directory.noFields', { name: row.display_name })}</Text>
            ) : (
              <Group>
                {shown.map((f) => {
                  const link = linkOf(f, fields);
                  return (
                    <ListRow
                      key={f}
                      testID={`profile-field-${f}`}
                      chevron={false}
                      onPress={link ? () => void Linking.openURL(link) : undefined}
                      title={
                        <Text testID={`profile-field-${f}-value`} style={{ fontSize: FS.md, fontWeight: '700', color: link ? t.primary : t.text }}>
                          {fieldText(f, fields, disciplines)}
                        </Text>
                      }
                      subtitle={tr(`directory.field.${f}`)}
                    />
                  );
                })}
              </Group>
            )}
          </Section>
          {/* F-CHAT-08 AK1: Profile lassen sich melden (Foto und freie Texte) */}
          <Button
            testID="profile-report"
            kind="ghost"
            label={reported ? tr('directory.reported') : tr('directory.report')}
            disabled={reported}
            onPress={() => setReporting(true)}
          />
        </View>
      </Screen>
      {reporting ? (
        <ReportDialog
          target={{ type: 'member_profile', id, authorId: id, authorName: row.display_name, label: tr('directory.reportLabel', { name: row.display_name }) }}
          onClose={() => setReporting(false)}
        />
      ) : null}
    </View>
  );
}
