/**
 * Anzeige-Bausteine aus Integrationen (SPEC-plattform § 4.4): Karten auf der Startseite, Abschnitte im Termin und
 * Menüeinträge im Profil. Die Daten kommen per Sync und stehen offline bereit; was nicht ins feste Schema passt, blendet
 * `@clubforge/core` aus. Ein Knopf geht als Command in die Queue (auch offline), der Server leitet ihn als Webhook weiter.
 *
 * Dazu, was ein Plugin im Manifest an Stellen setzt (`slots`): Seiten als Einträge, feste Karten mit einem Link auf eine
 * Seite. Sie kommen aus der gemerkten Antwort von `GET /plugins` (`plugins-off.ts`).
 */
import { type BlockSlot, blockOwner, dateLocale, type ExtBlock, extAction, extBlocks, extCardsNow, extMenus, type ExtRecordRow, type Locale, manifestText, markdownToPlain, type PluginBlocks, type PluginCard, type PluginEntry, type PluginIcon, pluginPagePath, Q_EXT_HOME_CARDS, Q_EXT_MENU, Q_EXT_SECTIONS, Q_PLUGIN_ENTRIES, Q_PLUGIN_OWNER, readPluginEntries } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { router } from 'expo-router';
import { useMemo, useState } from 'react';
import { Linking, Pressable, View } from 'react-native';

import { useI18n } from '../i18n';
import { PluginForm, PluginTable } from '../plugin-data';
import { useModule } from '../club-config';
import { useMyApps } from '../my-apps';
import { usePluginsOff } from '../plugins-off';
import { useMe } from '../session';
import { leave } from './back';
import { SidebarText } from './club-links';
import { FAMILY, FS } from './fonts';
import { AppWindow, CalendarDays, ChartColumn, ChevronDown, ChevronRight, ChevronUp, ClipboardList, Clock, FileText, Flag, type IconType, ImageIcon, Info, KeyRound, ListIcon, Mail, MapPin, MessageCircle, Plug, Receipt, Settings, Shield, Users, Wrench } from './icons';
import { Button, Card, Group, ListRow, Section, Text } from './kit';
import { Markdown } from './markdown';
import { focusRing, RADIUS, useTheme } from './theme';

type Shown = ExtBlock & {
  id: string;
  namespace: string;
  source: string;
  namesSender: boolean;
  /** Feste Karte aus einem Manifest: Text ohne Auszeichnung, der Link führt auf eine Seite in der App */
  fixed?: { page: string | null };
};

export const PLUGIN_ICON: Record<PluginIcon, IconType> = {
  calendar: CalendarDays, chart: ChartColumn, clipboard: ClipboardList, clock: Clock, file: FileText, flag: Flag, image: ImageIcon, info: Info, key: KeyRound,
  list: ListIcon, mail: Mail, map: MapPin, message: MessageCircle, receipt: Receipt, settings: Settings, shield: Shield, users: Users, wrench: Wrench,
};

export function usePluginEntries() {
  const { data, isLoading } = useQuery<{ id: string; body: string | null }>(Q_PLUGIN_ENTRIES);
  return useMemo(() => ({ ...readPluginEntries(data), isLoading }), [data, isLoading]);
}

const openEntry = (e: PluginEntry) => (e.url ? void Linking.openURL(e.url) : leave(() => router.push((e.submissions ? `/submissions/${e.slug}` : pluginPagePath(e.slug, e.page)) as never)));

/** `target`: Termin, an dem die Karte steht */
function fixedCard(c: PluginCard, locale: Locale, target?: string): Shown {
  const page = c.link?.page ?? null;
  return {
    v: 1, id: `${c.slug}-${c.block}`, namespace: c.slug, source: manifestText(c.name, locale), namesSender: false, order: 100, metrics: [], items: [],
    title: manifestText(c.title, locale),
    ...(c.text ? { text: manifestText(c.text, locale) } : {}),
    ...(c.link ? { link: { label: manifestText(c.link.label, locale), url: c.link.url ?? '' } } : {}),
    fixed: { page: page && pluginPagePath(c.slug, page, c.anonymous ? undefined : target) },
  };
}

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
      {b.text && b.fixed ? <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.text }}>{b.text}</Text> : b.text ? <Markdown source={b.text} external /> : null}
      {b.metrics.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
          {b.metrics.map((m, i) => (
            <View key={i} style={{ minWidth: 64 }}>
              <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: t.text, fontVariant: ['tabular-nums'] }}>{m.value}</Text>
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
          {b.link ? <Button testID={`${testID}-link`} kind="secondary" label={b.link.label} onPress={() => (b.fixed?.page ? router.push(b.fixed.page as never) : void Linking.openURL(b.link!.url))} /> : null}
        </View>
      ) : null}
      <Text style={{ fontSize: FS.xs, color: t.muted }}>{tr('profile.ext.source', { source: b.source })}</Text>
    </>
  );
}

/** Das Wichtigste eines Bausteins in einer Zeile: erste Zeile des Texts und die Kennzahlen. */
function blockSummary(b: Shown): string {
  const first = b.text ? (b.fixed ? b.text : markdownToPlain(b.text)).split('\n').find((l) => l.trim()) : '';
  return [first?.trim().replace(/[.:;]+$/, ''), ...b.metrics.map((m) => `${m.value} ${m.label}`)].filter(Boolean).join(', ');
}

/**
 * Baustein als Zeile mit Titel und dem Wichtigsten, ein Tipp klappt den ganzen Inhalt mit Knöpfen auf (unter „Verein“).
 */
function FoldedBlock({ b, testID }: { b: Shown; testID: string }) {
  const t = useTheme();
  const [open, setOpen] = useState(false);
  const summary = blockSummary(b);
  return (
    <View testID={testID} style={[{ paddingBottom: open ? 14 : 0, gap: 8 }, { paddingHorizontal: 14 }]}>
      <Pressable
        testID={`${testID}-toggle`}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }} aria-expanded={open}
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

/**
 * Karten am Verein, an meinen Rudeln und an mir: alle unter „Verein“ › Apps, auf „Heute“ (`now`) nur, was gerade gebraucht
 * wird (`extCardsNow`), und davon höchstens `limit`.
 */
export function ExtCards({ limit, title, now }: { limit?: number; title?: string; now?: boolean }) {
  const me = useMe();
  usePluginsOff();
  const { data } = useQuery<ExtRecordRow>(Q_EXT_HOME_CARDS, [me]);
  const { t: tr, locale } = useI18n();
  const plugins = usePluginEntries();
  const all = useMemo<Shown[]>(() => [...extBlocks(data, 'ui.card'), ...plugins.cards.filter((c) => c.slot === 'home.card').map((c) => fixedCard(c, locale))], [data, plugins, locale]);
  // Feste Karten aus einem Manifest bitten um nichts und stehen deshalb nur unter „Verein“
  const wanted = useMemo(() => (now ? extCardsNow(data) : all), [now, data, all]);
  const cards = limit ? wanted.slice(0, limit) : wanted;
  if (!cards.length) return null;
  const more =
    all.length > cards.length ? (
      <View style={{ flexDirection: 'row' }}>
        <Button testID="ext-cards-more" kind="ghost" label={tr('home.apps.more', { count: all.length })} onPress={() => router.push('/club')} />
      </View>
    ) : null;
  if (!now)
    return (
      <Section testID="ext-cards" title={title}>
        <Group>
          {cards.map((b) => (
            <FoldedBlock key={b.id} b={b} testID={`ext-card-${b.id}`} />
          ))}
        </Group>
        {more}
      </Section>
    );
  return (
    <Section testID="ext-cards" title={title}>
      <View style={{ gap: 12 }}>
        {cards.map((b) => (
          <Block key={b.id} b={b} testID={`ext-card-${b.id}`} />
        ))}
      </View>
      {more}
    </Section>
  );
}

/** Abschnitte eines Termins (am Vorkommen oder an der Serie). */
export function ExtSections({ occurrenceId, eventId }: { occurrenceId: string; eventId: string }) {
  usePluginsOff();
  const { data } = useQuery<ExtRecordRow>(Q_EXT_SECTIONS, [occurrenceId]);
  const sections = useMemo(() => extBlocks(data, 'ui.section'), [data]);
  const fixed = usePluginEntries().cards.filter((c) => EVENT_SLOTS.includes(c.slot));
  return (
    <>
      {sections.length ? (
        <Section testID="ext-sections">
          {sections.map((b) => (
            <Block key={b.id} b={b} testID={`ext-section-${b.id}`} />
          ))}
        </Section>
      ) : null}
      {fixed.map((c) => (
        <FixedSection key={`${c.slug}-${c.block}`} c={c} type="occurrence" id={occurrenceId} />
      ))}
      <SlotBlocks slots={EVENT_SLOTS} at={{ occurrence: occurrenceId, event: eventId }} />
    </>
  );
}

const EVENT_SLOTS: string[] = ['event.section', 'event.aside', 'event.form'] satisfies BlockSlot[];

/** Karten, Formulare und Tabellen der Plugins an einer Gruppe (`group.section`) */
export function GroupPlugins({ rudelId }: { rudelId: string }) {
  usePluginsOff();
  const fixed = usePluginEntries().cards.filter((c) => c.slot === 'group.section');
  return (
    <>
      {fixed.map((c) => (
        <FixedSection key={`${c.slug}-${c.block}`} c={c} type="rudel" id={rudelId} />
      ))}
      <SlotBlocks slots={['group.section']} at={{ rudel: rudelId }} />
    </>
  );
}

/** Dasselbe im eigenen Profil (`profile.section`); bei anderen steht dort nie etwas */
export function ProfilePlugins() {
  const { locale } = useI18n();
  usePluginsOff();
  const fixed = usePluginEntries().cards.filter((c) => c.slot === 'profile.section');
  return (
    <>
      {fixed.map((c) => (
        <Block key={`${c.slug}-${c.block}`} b={fixedCard(c, locale)} testID={`ext-section-${c.slug}-${c.block}`} />
      ))}
      <SlotBlocks slots={['profile.section']} at={{}} />
    </>
  );
}

type Place = Omit<Parameters<typeof blockOwner>[1], 'me'>;

/** Ein Formular oder eine Tabelle; `null`, wo es keinen passenden Besitzer gibt. Auf einer Seite zeigt eine Tabelle ohne Ziel alles. */
function PluginBlockAt({ p, block, at, page }: { p: PluginBlocks; block: string; at: Place; page?: boolean }) {
  const me = useMe();
  const b = p.blocks.find((x) => x.id === block);
  const collection = b && p.collections[b.collection];
  const owner = collection ? blockOwner(collection, { ...at, me }) : null;
  if (!b || !collection) return null;
  const props = { plugin: p.slug, collection, groupIds: p.groupIds };
  if (b.type === 'ui.form') return owner && <PluginForm {...props} owner={owner} block={b} name={p.name} />;
  const all = page && !at.target;
  return owner || all ? <PluginTable {...props} owner={all ? undefined : owner!} block={b} blocks={p.blocks} /> : null;
}

function SlotBlocks({ slots, at }: { slots: string[]; at: Place }) {
  const { plugins } = usePluginEntries();
  return (
    <>
      {plugins.flatMap((p) => p.slots.filter((s) => slots.includes(s.slot)).map((s) => <PluginBlockAt key={`${p.slug}-${s.slot}-${s.block}`} p={p} block={s.block} at={at} />))}
    </>
  );
}

/** Seite aus Blöcken (`kind: blocks`), aus der gemerkten Antwort und deshalb auch offline; `target` wie `?target=` */
export function PluginBlocksPage({ p, page, target }: { p: PluginBlocks; page: PluginBlocks['pages'][number]; target?: string }) {
  const { locale } = useI18n();
  return (
    <>
      {page.blocks.map((id) => {
        const c = page.cards.find((x) => x.block === id);
        return c ? <Block key={id} b={fixedCard(c, locale)} testID={`ext-section-${p.slug}-${id}`} /> : <PluginBlockAt key={id} p={p} block={id} at={target ? { target } : {}} page />;
      })}
    </>
  );
}

/** Feste Karte am Termin oder an der Gruppe: nie an etwas Privatem, und nur, wo der Admin das Plugin freigegeben hat (`Q_PLUGIN_OWNER`) */
function FixedSection({ c, type, id }: { c: PluginCard; type: 'occurrence' | 'rudel'; id: string }) {
  const me = useMe();
  const { locale } = useI18n();
  const { data } = useQuery<{ approved: number }>(Q_PLUGIN_OWNER, [type, id, c.groupIds && JSON.stringify(c.groupIds), me, 0, 0]);
  if (!data[0]?.approved) return null;
  const b = fixedCard(c, locale, id);
  return (
    <Section>
      <Block b={b} testID={`ext-section-${b.id}`} />
    </Section>
  );
}

/** Formulare und Tabellen unter „Verein“ › Apps; auf „Heute“ stehen sie nicht */
export const HomeBlocks = () => <SlotBlocks slots={['home.card']} at={{}} />;

/** Gibt es für die Person Karten, Einträge von Plugins oder Integrationen, oder Webseiten mit Vereinskonto? */
export function useHasApps(): boolean {
  const me = useMe();
  usePluginsOff();
  const plugins = usePluginEntries();
  const cards = useQuery<ExtRecordRow>(Q_EXT_HOME_CARDS, [me]).data;
  const menu = useQuery<ExtRecordRow>(Q_EXT_MENU, [me]).data;
  const integrations = useModule('integrations');
  if (useMyApps().names.length) return true;
  if (!integrations) return false;
  return extBlocks(cards, 'ui.card').length + extMenus(menu).length + plugins.entries.length + plugins.cards.filter((c) => c.slot === 'home.card').length + plugins.plugins.flatMap((p) => p.slots).filter((s) => s.slot === 'home.card').length > 0;
}

interface MenuItem {
  key: string;
  title: string;
  subtitle?: string;
  icon: IconType;
  open: () => void;
}

/**
 * Alle Apps in einer Liste, nach Namen: Seiten von Plugins, Links aus Integrationen und zuletzt der Weg zu Webseiten, bei denen
 * man sich mit dem Vereinskonto anmeldet. Den gibt es nur, wenn für die Person eine freigegeben ist.
 * `isLoading` für Seiten, die warten, bevor sie etwas zeigen: Kämen die Einträge nach, rutschte alles darunter.
 */
export function useMenuItems(): { items: MenuItem[]; isLoading: boolean } {
  const me = useMe();
  const { t: tr, locale } = useI18n();
  usePluginsOff();
  const { data, isLoading } = useQuery<ExtRecordRow>(Q_EXT_MENU, [me]);
  const { entries, isLoading: waiting } = usePluginEntries();
  const integrations = useModule('integrations');
  const accounts = useMyApps();
  const items = useMemo((): MenuItem[] => {
    const link = (source: string, url: string) => tr('profile.ext.menu', { source, host: hostOf(url) });
    const own: MenuItem[] = [
      ...entries.map((e) => {
        const name = manifestText(e.name, locale);
        const title = manifestText(e.title, locale);
        const roles = e.forRoles?.length ? tr('apps.forRoles', { roles: e.forRoles.map((r) => manifestText(r, locale)).join(', ') }) : '';
        // Heißt die Seite wie das Plugin, stünde sonst zweimal dasselbe da
        return { key: `${e.slug}-${e.submissions ? 'einsendungen' : e.page}`, title, subtitle: [e.hint ? manifestText(e.hint, locale) + (e.url ? ` (${hostOf(e.url)})` : '') : e.url ? link(name, e.url) : name === title ? '' : name, roles].filter(Boolean).join('\n') || undefined, icon: (e.icon && PLUGIN_ICON[e.icon]) || Plug, open: () => openEntry(e) };
      }),
      ...extMenus(data).map((m) => ({ key: m.id, title: m.title, subtitle: link(m.source, m.url), icon: Plug, open: () => void Linking.openURL(m.url) })),
    ].sort((a, b) => a.title.localeCompare(b.title, dateLocale(locale)));
    return [
      ...(integrations ? own : []),
      ...(accounts.names.length ? [{ key: 'accounts', title: tr('apps.accountTitle'), subtitle: accounts.names.join(', '), icon: AppWindow, open: () => leave(() => router.push('/profile/apps' as never)) }] : []),
    ];
  }, [entries, data, tr, locale, integrations, accounts.names]);
  return { items, isLoading: isLoading || waiting || accounts.isLoading };
}

/** Menüeinträge als „Apps“ in der Seitenleiste (Desktop). */
export function SidebarApps() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const { items } = useMenuItems();
  if (!items.length) return null;
  return (
    <View testID="nav-apps" style={{ gap: 2, paddingTop: 10 }}>
      <Text accessibilityRole="header" style={{ paddingHorizontal: 12, fontSize: FS.sm, fontWeight: '700', color: t.mutedOnNavy }}>
        {tr('nav.apps')}
      </Text>
      {items.map((m) => (
        <Pressable
          key={m.key}
          testID={`nav-app-${m.key}`}
          accessibilityRole="link"
          onPress={m.open}
          style={(s) => [
            { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, paddingVertical: 6, minHeight: 44, borderRadius: RADIUS },
            (s as { focused?: boolean }).focused && focusRing(t, true),
            s.pressed && { opacity: 0.7 },
          ]}
        >
          <m.icon size={20} color={t.mutedOnNavy} strokeWidth={1.8} />
          {/* Für wen die App da ist, steht unter „Ich“ und „Verein“ */}
          <SidebarText title={m.title} sub={m.subtitle?.split('\n')[0]} size={FS.md} />
        </Pressable>
      ))}
    </View>
  );
}

/** Menüeinträge unter „Verein“ › Apps */
export function ExtMenu() {
  return <MenuItems items={useMenuItems().items} />;
}

export function MenuItems({ items }: { items: MenuItem[] }) {
  const t = useTheme();
  if (!items.length) return null;
  return (
    <Group testID="ext-menu">
      {items.map((m) => (
        <ListRow
          key={m.key}
          testID={`ext-menu-${m.key}`}
          icon={m.icon}
          title={m.title}
          subtitle={m.subtitle}
          chevron={false}
          trailing={<ChevronRight size={18} color={t.muted} strokeWidth={1.8} />}
          onPress={m.open}
        />
      ))}
    </Group>
  );
}

const hostOf = (url: string) => url.replace(/^https:\/\//i, '').split(/[/?#]/)[0];
