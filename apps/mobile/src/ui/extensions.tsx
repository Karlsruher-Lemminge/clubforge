/**
 * Anzeige-Bausteine aus Integrationen (SPEC-plattform § 4.4): Karten auf der Startseite, Abschnitte im Termin und
 * Menüeinträge im Profil. Die Daten kommen per Sync und stehen offline bereit; was nicht ins feste Schema passt, blendet
 * `@clubforge/core` aus. Ein Knopf geht als Command in die Queue (auch offline), der Server leitet ihn als Webhook weiter.
 */
import { type ExtBlock, extAction, extBlocks, extMenus, type ExtRecordRow, markdownToPlain, Q_EXT_HOME_CARDS, Q_EXT_MENU, Q_EXT_SECTIONS } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { useMemo, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';

import { useCalm } from '../display';
import { useI18n } from '../i18n';
import { usePluginsOff } from '../plugins-off';
import { useMe } from '../session';
import { FAMILY, FS } from './fonts';
import { ChevronDown, ChevronRight, ChevronUp } from './icons';
import { Button, Card, Group, ListRow, Section, Text } from './kit';
import { Markdown } from './markdown';
import { accentText, focusRing, useTheme } from './theme';

type Shown = ExtBlock & { id: string; namespace: string; source: string; namesSender: boolean };

function Block({ b, testID }: { b: Shown; testID: string }) {
  const t = useTheme();
  return (
    <Card testID={testID} style={{ gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}>{b.title}</Text>
      <BlockBody b={b} testID={testID} />
    </Card>
  );
}

/** Inhalt eines Bausteins ohne Titel: Text, Kennzahlen, Liste, Knopf und Link, Quelle. */
function BlockBody({ b, testID }: { b: Shown; testID: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const [sent, setSent] = useState(false);
  return (
    <>
      {b.text ? <Markdown source={b.text} external /> : null}
      {b.metrics.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
          {b.metrics.map((m, i) => (
            <View key={i} style={{ minWidth: 64 }}>
              <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: accentText(t), fontVariant: ['tabular-nums'] }}>{m.value}</Text>
              <Text style={{ fontSize: FS.xs, color: t.muted }}>{m.label}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {b.items.length ? (
        <View style={{ gap: 4 }}>
          {b.items.map((it, i) => (
            <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
              <Text style={{ flex: 1, fontSize: FS.sm, color: t.text }}>{it.label}</Text>
              {it.value ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{it.value}</Text> : null}
            </View>
          ))}
        </View>
      ) : null}
      {b.button && b.namesSender ? (
        <Text testID={`${testID}-names-sender`} style={{ fontSize: FS.xs, color: t.muted }}>
          {tr('pluginBlocks.button', { name: b.source })}
        </Text>
      ) : null}
      {b.link || b.button ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {b.button ? (
            <Button
              testID={`${testID}-button`}
              label={sent ? tr('profile.ext.sent') : b.button.label}
              disabled={sent}
              onPress={() => {
                setSent(true);
                void extAction(db, b.id, b.button!.action);
              }}
            />
          ) : null}
          {b.link ? <Button testID={`${testID}-link`} kind="secondary" label={b.link.label} onPress={() => void Linking.openURL(b.link!.url)} /> : null}
        </View>
      ) : null}
      <Text style={{ fontSize: FS.xs, color: t.muted }}>{tr('profile.ext.source', { source: b.source })}</Text>
    </>
  );
}

/** Das Wichtigste eines Bausteins in einer Zeile: erste Zeile des Texts und die Kennzahlen. */
function blockSummary(b: Shown): string {
  const first = b.text ? markdownToPlain(b.text).split('\n').find((l) => l.trim()) : '';
  return [first?.trim().replace(/[.:;]+$/, ''), ...b.metrics.map((m) => `${m.value} ${m.label}`)].filter(Boolean).join(', ');
}

/**
 * Baustein in der Ansicht „Minimalistisch“ (SPEC-darstellung F-DAR-04 AK9): eine Zeile mit Titel und dem Wichtigsten, ein Tipp
 * klappt den ganzen Inhalt mit Knöpfen auf.
 */
function CalmBlock({ b, testID }: { b: Shown; testID: string }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const summary = blockSummary(b);
  return (
    <View testID={testID} style={{ borderBottomWidth: 1, borderColor: t.divider, paddingBottom: open ? 14 : 0, gap: 8 }}>
      <Pressable
        testID={`${testID}-toggle`}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((o) => !o)}
        style={(s) => [{ minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8 }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.8 }]}
      >
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{b.title}</Text>
          {summary && !open ? (
            <Text numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
              {summary}
            </Text>
          ) : null}
        </View>
        {open ? <ChevronUp size={18} color={t.muted} strokeWidth={2} /> : <ChevronDown size={18} color={t.muted} strokeWidth={2} />}
      </Pressable>
      {open ? <BlockBody b={b} testID={testID} /> : null}
    </View>
  );
}

/** Karten auf der Startseite (am Verein, an meinen Rudeln, an mir). */
export function ExtCards() {
  const me = useMe();
  usePluginsOff();
  const { data } = useQuery<ExtRecordRow>(Q_EXT_HOME_CARDS, [me]);
  const cards = useMemo(() => extBlocks(data, 'ui.card'), [data]);
  const calm = useCalm();
  const t = useTheme();
  const { t: tr } = useI18n();
  if (!cards.length) return null;
  if (calm)
    return (
      <View testID="ext-cards" style={{ gap: 6, maxWidth: 720, marginTop: 8 }}>
        <Text accessibilityRole="header" style={{ fontSize: FS.md, fontWeight: '900', color: t.text }}>
          {tr('calendar.calm.fromClub')}
        </Text>
        <View style={{ borderTopWidth: 1, borderColor: t.divider }}>
          {cards.map((b) => (
            <CalmBlock key={b.id} b={b} testID={`ext-card-${b.id}`} />
          ))}
        </View>
      </View>
    );
  return (
    <View testID="ext-cards" style={{ gap: 12, maxWidth: 720 }}>
      {cards.map((b) => (
        <Block key={b.id} b={b} testID={`ext-card-${b.id}`} />
      ))}
    </View>
  );
}

/** Abschnitte eines Termins (am Vorkommen oder an der Serie). */
export function ExtSections({ occurrenceId }: { occurrenceId: string }) {
  usePluginsOff();
  const { data } = useQuery<ExtRecordRow>(Q_EXT_SECTIONS, [occurrenceId]);
  const sections = useMemo(() => extBlocks(data, 'ui.section'), [data]);
  if (!sections.length) return null;
  return (
    <Section testID="ext-sections">
      {sections.map((b) => (
        <Block key={b.id} b={b} testID={`ext-section-${b.id}`} />
      ))}
    </Section>
  );
}

/** Menüeinträge im Profil; öffnen den Link im System-Browser. */
export function ExtMenu() {
  const me = useMe();
  const t = useTheme();
  const { t: tr } = useI18n();
  usePluginsOff();
  const { data } = useQuery<ExtRecordRow>(Q_EXT_MENU, [me]);
  const items = useMemo(() => extMenus(data), [data]);
  if (!items.length) return null;
  return (
    <Group testID="ext-menu">
      {items.map((m) => (
        <ListRow
          key={m.id}
          testID={`ext-menu-${m.id}`}
          title={m.title}
          subtitle={tr('profile.ext.menu', { source: m.source, host: hostOf(m.url) })}
          chevron={false}
          trailing={<ChevronRight size={18} color={t.muted} strokeWidth={1.8} />}
          onPress={() => void Linking.openURL(m.url)}
        />
      ))}
    </Group>
  );
}

const hostOf = (url: string) => url.replace(/^https:\/\//i, '').split(/[/?#]/)[0];
