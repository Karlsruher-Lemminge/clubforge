/**
 * Ansprechpersonen (F-MEM-06): wer im Verein wofür da ist. Rollen in der Reihenfolge der Verwaltung, darunter „Hilfe zur
 * App“, damit ein Problem mit der Anmeldung nicht beim Vorstand landet.
 */
import { appHelpers, contactSections } from '@clubforge/core';
import { type ReactNode } from 'react';
import { View } from 'react-native';

import { useI18n } from '../src/i18n';
import { FS } from '../src/ui/fonts';
import { Users } from '../src/ui/icons';
import { DetailScreen, EmptyState, Group, Section, Skeleton, Text } from '../src/ui/kit';
import { PeopleCount, PersonRow, useContacts } from '../src/ui/roles';
import { useTheme } from '../src/ui/theme';

export default function Contacts() {
  const { t: tr } = useI18n();
  const { roles, people, isLoading } = useContacts();
  const sections = contactSections(roles, people);
  const help = appHelpers(people);
  return (
    <DetailScreen testID="contacts" title={tr('directory.contacts.title')} back="/verein">
      {isLoading ? (
        <Skeleton />
      ) : !sections.length && !help.length ? (
        <EmptyState icon={Users} title={tr('directory.contacts.none')} />
      ) : (
        <View style={{ gap: 24, maxWidth: 720, width: '100%' }}>
          {sections.map(({ role, count, people: list }) => (
            <Block key={role.id} testID={`contact-role-${role.id}`} title={role.name} text={role.description}>
              {list.length ? list.map((p) => <PersonRow key={p.id} testID={`contact-${p.id}`} person={p} />) : <PeopleCount testID={`contact-count-${role.id}`} role={role.id} count={count} />}
            </Block>
          ))}
          {help.length ? (
            <Block testID="contact-help" title={tr('directory.contacts.help')} text={tr('directory.contacts.helpText')}>
              {help.map((p) => <PersonRow key={p.id} testID={`contact-help-${p.id}`} person={p} subtitle={tr('directory.contacts.clubAdmin')} />)}
            </Block>
          ) : null}
        </View>
      )}
    </DetailScreen>
  );
}

function Block({ title, text, testID, children }: { title: string; text: string | null; testID: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <Section title={title} testID={testID}>
      {text ? <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.muted, marginTop: -4 }}>{text}</Text> : null}
      <Group>{children}</Group>
    </Section>
  );
}
