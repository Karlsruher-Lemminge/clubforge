/**
 * Profil einer Person (F-MEM-02): immer sichtbare Angaben, freigegebene Felder, Gruppen und „Nachricht“.
 * Aufbau nach dem Entwurf „Startblock“ (A-Person): Kopf mit großem Avatar und Namen, darunter Chat, Gruppen, Angaben.
 */
import { cap, CLUB_ADMIN, dateLocale, DESKTOP_MIN, type DisciplineOption, disciplinesOf, fmtDateValue, formatAddress, formatBirthday, ownFieldsOf, ownKey, ownText, PROFILE_FIELDS, type ProfileField, type ProfileValues, startDirect, unblockMember } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Linking, View } from 'react-native';

import { useGroupTone } from '../../src/group-tones';
import { useAllTerms, useClubConfig, useModule } from '../../src/club-config';
import { useTerms } from '../../src/clubs/branding';
import { useMyBlocks, useMyRudel, useProfile, useProfileRoles, useReportedTargets } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { useMe } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { Contact, Flag, MessageCircle } from '../../src/ui/icons';
import { GroupAvatar } from '../../src/ui/group-icon';
import { Avatar, Button, EmptyState, Group, ListRow, Loading, NavyHeader, Screen, Tag, Text } from '../../src/ui/kit';
import { useDetailWidth } from '../../src/ui/split';
import { LAST_OPENED, useStored } from '../../src/ui/remember';
import { BlockDialog } from '../../src/ui/block';
import { ReportDialog } from '../../src/ui/report';
import { RoleChip, RoleSheet } from '../../src/ui/roles';
import { accentText, FONT, useTheme } from '../../src/ui/theme';

function fieldText(field: ProfileField, v: ProfileValues, dl: string, disciplines: DisciplineOption[] = []): string {
  switch (field) {
    case 'birthday':
      return v.birthday ? formatBirthday(v.birthday, dl) : '';
    case 'address':
      return formatAddress(v.address);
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

/** Leise Überschrift eines Abschnitts (Entwurf: „Rudel“, „Weitere Angaben“). */
function Label({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" style={{ fontSize: 15, fontWeight: '500', color: t.muted }}>
      {children}
    </Text>
  );
}

export default function MemberProfile() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const me = useMe();
  // Beim nächsten Öffnen der Mitglieder steht die Person am Rechner wieder rechts
  const [, setOpened] = useStored<string>(LAST_OPENED['/verzeichnis']);
  useEffect(() => {
    if (id !== me) setOpened(id);
  }, [id, me, setOpened]);
  return <ProfileView id={id} />;
}

/** Profil als Seite. `resting`: steht nur neben der Liste, weil nichts gewählt ist (ohne Zurück). */
export function ProfileView({ id, resting }: { id: string; resting?: boolean }) {
  const tone = useGroupTone();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const g = useTerms();
  const terms = useAllTerms();
  const db = usePowerSync();
  const me = useMe();
  const cfg = useClubConfig();
  const disciplines = disciplinesOf(cfg);
  const dm = useModule('direct_messages');
  const { row, isLoading, fields, rudel } = useProfile(id);
  const mine = useMyRudel();
  const own = id === me;
  // Am Rechner als ganze Seite zweispaltig; neben der Liste meist kein Platz
  const columns = useDetailWidth() >= DESKTOP_MIN;
  const [reporting, setReporting] = useState(false);
  const [blocking, setBlocking] = useState(false);
  const [roleOpen, setRoleOpen] = useState<string | null>(null);
  const allRoles = useProfileRoles().data;
  const blocked = useMyBlocks().data.some((b) => b.member_id === id);
  const reported = useReportedTargets('member_profile').has(id);

  // Das eigene Profil bearbeitet man unter „Profil“
  useEffect(() => {
    if (own) router.replace('/profil/bearbeiten');
  }, [own]);

  const back = resting ? undefined : () => (router.canGoBack() ? router.back() : router.replace('/verzeichnis'));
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
        <EmptyState icon={Contact} title={tr('directory.notFound')}>{tr('directory.notFoundHelp')}</EmptyState>
      </View>
    );

  const shown = PROFILE_FIELDS.filter((f) => fieldText(f, fields, dl, disciplines));
  const ownShown = ownFieldsOf(cfg)
    .map((f) => ({ key: ownKey(f), label: f.label, text: ownText(f, fields[ownKey(f)], (d) => fmtDateValue(d, dl)) }))
    .filter((f) => f.text);
  const roles = allRoles.filter((r) => row.role_ids?.includes(r.id));
  const myRudel = new Set(mine.data.map((r) => r.id));
  const accent = accentText(t);
  const message = async () => {
    const chat = await startDirect(db, me, [id]);
    router.push(`/chats/${chat}`);
  };

  return (
    <View testID="member-profile" style={{ flex: 1, backgroundColor: t.bg }}>
      <NavyHeader onBack={back} />
      <Screen>
        <View style={columns ? { flexDirection: 'row', alignItems: 'flex-start', gap: 32, maxWidth: 1080 } : { gap: 20 }}>
          <View style={columns ? { width: 320, gap: 20 } : { gap: 20 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
            <Avatar id={row.id} name={row.display_name} color={row.avatar_color} size={84} />
            <View testID="profile-club" style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text testID="profile-name" accessibilityRole="header" style={[FONT.title, { fontSize: FS.xxxl, lineHeight: 40, color: t.text }]}>
                {row.display_name}
              </Text>
              <Text testID="profile-fullname" style={{ fontSize: FS.md, color: t.muted }}>{`${row.first_name} ${row.last_name}`}</Text>
              {row.joined_year || row.departments ? (
                <Text style={{ fontSize: 15, color: t.muted }}>
                  {row.joined_year ? <Text testID="profile-since">{tr('directory.memberSince', { member: terms.member.one, year: row.joined_year })}</Text> : null}
                  {row.joined_year && row.departments ? ', ' : null}
                  {row.departments ? <Text testID="profile-departments">{row.departments}</Text> : null}
                </Text>
              ) : null}
            </View>
          </View>
          {roles.length || row.is_club_admin ? (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 6 }}>
              {row.is_club_admin ? <RoleChip testID="profile-club-admin" id={CLUB_ADMIN} name={tr('directory.contacts.clubAdmin')} onPress={() => setRoleOpen(CLUB_ADMIN)} /> : null}
              {roles.map((r) => (
                <RoleChip key={r.id} testID="profile-role" id={r.id} name={r.name} onPress={() => setRoleOpen(r.id)} />
              ))}
            </View>
          ) : null}

          {dm ? <Button testID="profile-message" icon={MessageCircle} label={tr('directory.chatWith', { name: row.display_name })} onPress={() => void message()} /> : null}

          </View>

          <View style={columns ? { flex: 1, minWidth: 0, gap: 20 } : { gap: 20 }}>
          {rudel.length > 0 ? (
            <View testID="profile-rudel" style={{ gap: 8 }}>
              <Label>{cap(g.other)}</Label>
              <Group>
                {rudel.map((r) => (
                  <ListRow
                    key={r.id}
                    testID={`profile-rudel-${r.id}`}
                    onPress={() => router.push(`/rudel/${r.id}`)}
                    chevron={false}
                    leading={<GroupAvatar id={r.id} name={r.name} color={tone(r.id, r.color)} size={36} />}
                    title={r.name}
                    titleStyle={{ fontWeight: '400' }}
                    trailing={
                      r.role === 'admin' ? (
                        <Tag label={tr('directory.admin')} />
                      ) : myRudel.has(r.id) ? (
                        <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('directory.alsoYours')}</Text>
                      ) : undefined
                    }
                  />
                ))}
              </Group>
            </View>
          ) : null}

          <View style={{ gap: 8 }}>
            <Label>{tr('directory.more')}</Label>
            {shown.length + ownShown.length === 0 ? (
              <Text testID="profile-no-fields" style={{ fontSize: FS.md, color: t.muted }}>{tr('directory.noFields', { name: row.display_name })}</Text>
            ) : (
              <Group>
                {shown.map((f) => {
                  const link = linkOf(f, fields);
                  const long = f === 'about';
                  return (
                    <ListRow
                      key={f}
                      testID={`profile-field-${f}`}
                      chevron={false}
                      onPress={link ? () => void Linking.openURL(link) : undefined}
                      title={<Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(`directory.field.${f}`)}</Text>}
                      subtitle={
                        <Text
                          testID={`profile-field-${f}-value`}
                          style={{ fontSize: long ? FS.md : 17, lineHeight: long ? 23 : undefined, fontWeight: long ? '400' : '700', color: link ? accent : t.text }}
                        >
                          {fieldText(f, fields, dl, disciplines)}
                        </Text>
                      }
                    />
                  );
                })}
                {ownShown.map((f) => (
                  <ListRow
                    key={f.key}
                    testID={`profile-field-${f.key}`}
                    chevron={false}
                    title={<Text style={{ fontSize: FS.sm, color: t.muted }}>{f.label}</Text>}
                    subtitle={<Text testID={`profile-field-${f.key}-value`} style={{ fontSize: 17, fontWeight: '700', color: t.text }}>{f.text}</Text>}
                  />
                ))}
              </Group>
            )}
            <Text style={{ fontSize: FS.sm, lineHeight: 20, color: t.muted }}>{tr('directory.fieldsHint', { name: row.display_name, members: terms.member.other })}</Text>
          </View>

          {/* F-CHAT-08 AK1: Profile lassen sich melden (Foto und freie Texte) */}
          <View style={{ alignItems: 'flex-start', gap: 4 }}>
            <Button
              testID="profile-block"
              kind="ghost"
              color={blocked ? t.muted : t.danger}
              label={blocked ? tr('chat.menu.unblock') : tr('content.block.person')}
              onPress={() => (blocked ? void unblockMember(db, me, id) : setBlocking(true))}
            />
            <Button
              testID="profile-report"
              kind="ghost"
              color={t.muted}
              icon={Flag}
              label={reported ? tr('directory.reported') : tr('directory.report')}
              disabled={reported}
              onPress={() => setReporting(true)}
            />
          </View>
          </View>
        </View>
      </Screen>
      {roleOpen ? <RoleSheet role={roleOpen} onClose={() => setRoleOpen(null)} /> : null}
      {blocking ? (
        <BlockDialog
          request={{ memberId: id, name: row.display_name, target: { type: 'member_profile', id, label: tr('directory.reportLabel', { name: row.display_name }) } }}
          onClose={() => setBlocking(false)}
        />
      ) : null}
      {reporting ? (
        <ReportDialog
          target={{ type: 'member_profile', id, authorId: id, authorName: row.display_name, label: tr('directory.reportLabel', { name: row.display_name }) }}
          onClose={() => setReporting(false)}
        />
      ) : null}
    </View>
  );
}
