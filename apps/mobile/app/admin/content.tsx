/**
 * Verwaltung › Info-Seiten und Links (SPEC-plattform § 4.2): Seiten in Markdown (fett, kursiv, Links, Listen,
 * Überschriften) und Links mit https-Adresse. Beides erscheint im Profil und in der Seitenleiste.
 */
import { type InfoPage, isHttpsUrl, LINK_ICONS, type MenuLink, slugify } from '@clubforge/core';
import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useClubConfig } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { UnsavedBar, useDraft } from '../../src/ui/admin-forms';
import { FS } from '../../src/ui/fonts';
import { FileText, Plus, X } from '../../src/ui/icons';
import { Button, Chip, EmptyState, IconButton, Section, Text, TextField } from '../../src/ui/kit';
import { Markdown } from '../../src/ui/markdown';
import { MarkdownField } from '../../src/ui/markdown-field';
import { CARD_RADIUS, choiceLook, focusRing, FONT, useTheme } from '../../src/ui/theme';

export default function AdminContent() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const cfg = useClubConfig();
  const a = useAdminAction();
  const pageDraft = useDraft<InfoPage[]>(cfg.info_pages?.pages ?? []);
  const linkDraft = useDraft<MenuLink[]>(cfg.menu_links?.links ?? []);
  const { value: pages, set: setPages } = pageDraft;
  const { value: links, set: setLinks } = linkDraft;

  // Am Desktop links die Liste, daneben die gewählte Seite mit Vorschau (Entwurf „Startblock“)
  const [sel, setSel] = useState(0);
  const cur = Math.min(sel, Math.max(0, pages.length - 1));
  const page = pages[cur];

  const patchPage = (i: number, p: Partial<InfoPage>) => setPages((all) => all.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const addPage = () => {
    const taken = new Set(pages.map((p) => p.id));
    let id = 'seite';
    for (let n = 2; taken.has(id); n++) id = `seite-${n}`;
    setPages([...pages, { id, title: '', body: '' }]);
    setSel(pages.length);
  };
  const removePage = (i: number) => {
    setPages(pages.filter((_, j) => j !== i));
    setSel(Math.max(0, i - 1));
  };
  const pagesValid = pages.every((p) => p.title.trim()) && new Set(pages.map((p) => p.id)).size === pages.length;
  const savePages = () => {
    // Neue Seiten bekommen ihre ID aus dem Titel; vorhandene behalten sie (Links in Nachrichten bleiben gültig)
    const known = new Set((cfg.info_pages?.pages ?? []).map((p) => p.id));
    const used = new Set<string>();
    const clean = pages.map((p) => {
      let id = known.has(p.id) ? p.id : slugify(p.title);
      for (let n = 2; used.has(id); n++) id = `${slugify(p.title)}-${n}`;
      used.add(id);
      return { id, title: p.title.trim(), ...(p.hint?.trim() ? { hint: p.hint.trim() } : {}), body: p.body };
    });
    return a.save('info_pages', { pages: clean }, tr('admin.content.savedPages'));
  };

  const patchLink = (i: number, l: Partial<MenuLink>) => setLinks((all) => all.map((x, j) => (j === i ? { ...x, ...l } : x)));
  const linksValid = links.every((l) => l.title.trim() && isHttpsUrl(l.url));
  // Eine Leiste für Seiten und Links: gespeichert wird, was sich geändert hat
  const save = async () => {
    if (pageDraft.dirty) {
      if (!(await savePages())) return;
      pageDraft.reset();
    }
    if (linkDraft.dirty && (await a.save('menu_links', { links: links.map((l) => ({ title: l.title.trim(), url: l.url.trim(), ...(l.hint?.trim() ? { hint: l.hint.trim() } : {}), ...(l.icon ? { icon: l.icon } : {}) })) }, tr('admin.content.savedLinks')))) linkDraft.reset();
  };
  const words = (b: string) => b.split(/\s+/).filter(Boolean).length;

  return (
    <AdminPage testID="admin-content" title={tr('admin.home.content')} subtitle={tr('admin.content.subtitle')} action={a}>
      <Section
        title={tr('admin.content.pages')}
        testID="info-pages"
        action={<Button testID="info-add" kind="secondary" icon={Plus} label={tr('admin.content.addPage')} disabled={pages.length >= 20} onPress={addPage} />}
      >
        <View style={{ gap: 12 }}>
          {pages.length >= 20 ? <Hint>{tr('admin.content.pageCount', { count: pages.length, max: 20 })}</Hint> : null}
          {pages.length === 0 ? (
            <EmptyState icon={FileText} title={tr('admin.content.noPages')}>{tr('admin.content.noPagesHelp')}</EmptyState>
          ) : (
            <View style={styles.split}>
              <View accessibilityRole="tablist" style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, gap: 4 }}>
                {pages.map((p, i) => {
                  const on = i === cur;
                  const look = choiceLook(t, on);
                  return (
                    <Pressable
                      key={`${p.id}-${i}`}
                      testID={`info-pick-${i}`}
                      onPress={() => setSel(i)}
                      accessibilityRole="tab"
                      accessibilityState={{ selected: on }}
                      style={(s) => [styles.pick, look.box, (s as { focused?: boolean }).focused ? focusRing(t) : null, { opacity: s.pressed ? 0.8 : 1 }]}
                    >
                      <Text numberOfLines={1} style={{ fontSize: FS.md, fontWeight: '700', color: look.ink }}>
                        {p.title.trim() || tr('admin.content.untitled')}
                      </Text>
                      <Text style={{ fontSize: FS.sm - 1, color: on ? look.ink : t.muted }}>{tr('admin.content.words', { count: words(p.body) })}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {page ? (
                <View style={[styles.split, { flexGrow: 3, flexShrink: 1, flexBasis: 420, minWidth: 0 }]}>
                  <View testID={`info-page-${cur}`} style={[styles.editor, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
                    <TextField
                      testID={`info-title-${cur}`}
                      label={tr('admin.title')}
                      value={page.title}
                      onChangeText={(v) => patchPage(cur, { title: v })}
                      maxLength={80}
                      error={page.title.trim() ? null : tr('admin.content.titleMissing')}
                    />
                    <TextField testID={`info-hint-${cur}`} label={tr('admin.content.hint')} value={page.hint ?? ''} onChangeText={(v) => patchPage(cur, { hint: v })} maxLength={100} />
                    <MarkdownField
                      key={cur}
                      testID={`info-body-${cur}`}
                      label={tr('admin.content.bodyLabel')}
                      value={page.body}
                      onChange={(v) => patchPage(cur, { body: v })}
                      maxLength={20000}
                      style={{ minHeight: 240, lineHeight: 22 }}
                    />
                    <View style={{ alignSelf: 'flex-start' }}>
                      <Button testID={`info-remove-${cur}`} kind="ghost" color={t.danger} label={tr('admin.content.removePage')} onPress={() => removePage(cur)} />
                    </View>
                  </View>
                  <View testID="info-preview" accessibilityLabel={tr('admin.content.preview')} style={[styles.preview, { borderColor: t.divider }]}>
                    <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('admin.content.preview')}</Text>
                    <Text style={[FONT.title, { fontSize: 28, lineHeight: 30, color: t.text }]}>{page.title.trim() || tr('admin.content.untitled')}</Text>
                    <Markdown source={page.body} />
                  </View>
                </View>
              ) : null}
            </View>
          )}
        </View>
      </Section>

      <View style={{ borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 20 }}>
        <Section
          title={tr('admin.content.links')}
          testID="menu-links"
          action={<Button testID="link-add" kind="secondary" icon={Plus} label={tr('admin.content.addLink')} disabled={links.length >= 20} onPress={() => setLinks([...links, { title: '', url: '' }])} />}
        >
          <View style={{ gap: 10 }}>
            <Hint>{tr('admin.content.linksHint')}</Hint>
            {links.map((l, i) => (
              <View key={i} testID={`menu-link-${i}`} style={[styles.link, { backgroundColor: t.surface, borderColor: t.divider, borderWidth: t.dark ? 0 : 1 }]}>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0 }}>
                  <TextField testID={`link-title-${i}`} label={tr('admin.title')} value={l.title} onChangeText={(v) => patchLink(i, { title: v })} maxLength={60} />
                </View>
                <View style={{ flexGrow: 2, flexShrink: 1, flexBasis: 220, minWidth: 0 }}>
                  <TextField
                    testID={`link-url-${i}`}
                    label={tr('admin.address')}
                    value={l.url}
                    onChangeText={(v) => patchLink(i, { url: v })}
                    placeholder="https://…"
                    autoCapitalize="none"
                    maxLength={500}
                    keyboardType="url"
                    inputMode="url"
                    autoCorrect={false}
                    error={l.url && !isHttpsUrl(l.url) ? tr('admin.content.https') : null}
                  />
                </View>
                <View style={{ paddingTop: 26 }}>
                  <IconButton
                    testID={`link-remove-${i}`}
                    icon={X}
                    label={tr('admin.content.removeLinkNamed', { name: l.title.trim() || tr('admin.content.untitled') })}
                    onPress={() => setLinks(links.filter((_, j) => j !== i))}
                  />
                </View>
                <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: '100%', minWidth: 0, gap: 8 }}>
                  <TextField testID={`link-hint-${i}`} label={tr('admin.content.hint')} value={l.hint ?? ''} onChangeText={(v) => patchLink(i, { hint: v })} maxLength={100} />
                  <Text style={{ fontSize: FS.sm + 1, color: t.muted }}>{tr('admin.content.icon')}</Text>
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <Chip testID={`link-icon-${i}-none`} label={tr('admin.content.iconNone')} selected={!l.icon} onPress={() => patchLink(i, { icon: null })} />
                    {LINK_ICONS.map((k) => (
                      <Chip key={k} testID={`link-icon-${i}-${k}`} label={tr(`admin.content.icons.${k}`)} selected={l.icon === k} onPress={() => patchLink(i, { icon: k })} />
                    ))}
                  </View>
                </View>
              </View>
            ))}
          </View>
        </Section>
      </View>
      <UnsavedBar testID="info-save" dirty={pageDraft.dirty || linkDraft.dirty} busy={a.busy} invalid={!pagesValid || !linksValid} onDiscard={() => (pageDraft.reset(), linkDraft.reset())} onSave={() => void save()} />
    </AdminPage>
  );
}

const styles = StyleSheet.create({
  split: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, alignItems: 'stretch' },
  pick: { minHeight: 52, paddingVertical: 6, paddingHorizontal: 12, borderRadius: CARD_RADIUS, borderWidth: 1, justifyContent: 'center', gap: 2 },
  editor: { flexGrow: 1, flexShrink: 1, flexBasis: 300, minWidth: 0, padding: 16, borderRadius: CARD_RADIUS, gap: 10 },
  preview: { flexGrow: 1, flexShrink: 1, flexBasis: 260, minWidth: 0, padding: 16, borderRadius: CARD_RADIUS, borderWidth: 1, gap: 8 },
  link: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: 10, padding: 12, borderRadius: CARD_RADIUS },
});
