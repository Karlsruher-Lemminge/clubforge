/**
 * Verwaltung › Info-Seiten und Links (SPEC-plattform § 4.2): Seiten in Markdown (fett, kursiv, Links, Listen,
 * Überschriften) und Links mit https-Adresse. Beides erscheint im Profil und in der Seitenleiste.
 */
import { type InfoPage, isHttpsUrl, type MenuLink, slugify } from '@clubforge/core';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { useAllTerms, useClubConfig } from '../../src/club-config';
import { useI18n } from '../../src/i18n';
import { AdminPage, Hint, useAdminAction } from '../../src/ui/admin';
import { FS } from '../../src/ui/fonts';
import { Button, Card, Section, Text, TextField } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

export default function AdminContent() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const M = useAllTerms().member;
  const cfg = useClubConfig();
  const a = useAdminAction();
  const [pages, setPages] = useState<InfoPage[]>([]);
  const [links, setLinks] = useState<MenuLink[]>([]);
  useEffect(() => setPages(cfg.info_pages?.pages ?? []), [cfg.info_pages]);
  useEffect(() => setLinks(cfg.menu_links?.links ?? []), [cfg.menu_links]);

  const patchPage = (i: number, p: Partial<InfoPage>) => setPages((all) => all.map((x, j) => (j === i ? { ...x, ...p } : x)));
  const addPage = () => {
    const taken = new Set(pages.map((p) => p.id));
    let id = 'seite';
    for (let n = 2; taken.has(id); n++) id = `seite-${n}`;
    setPages([...pages, { id, title: '', body: '' }]);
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
      return { id, title: p.title.trim(), body: p.body };
    });
    void a.save('info_pages', { pages: clean }, tr('admin.content.savedPages'));
  };

  const patchLink = (i: number, l: Partial<MenuLink>) => setLinks((all) => all.map((x, j) => (j === i ? { ...x, ...l } : x)));
  const linksValid = links.every((l) => l.title.trim() && isHttpsUrl(l.url));

  return (
    <AdminPage testID="admin-content" title={tr('admin.home.content')} subtitle={tr('admin.content.subtitle', { members: M.other })} action={a}>
      <Section title={tr('admin.content.pages')} testID="info-pages">
        <Hint>{tr('admin.content.markdown')}</Hint>
        {pages.map((p, i) => (
          <Card key={`${p.id}-${i}`} testID={`info-page-${i}`}>
            <TextField testID={`info-title-${i}`} label={tr('admin.title')} value={p.title} onChangeText={(v) => patchPage(i, { title: v })} maxLength={80} />
            <TextField testID={`info-body-${i}`} label={tr('admin.text')} value={p.body} onChangeText={(v) => patchPage(i, { body: v })} maxLength={20000} multiline />
            <View style={{ alignSelf: 'flex-start' }}>
              <Button kind="ghost" color={t.danger} label={tr('admin.content.removePage')} onPress={() => setPages(pages.filter((_, j) => j !== i))} />
            </View>
          </Card>
        ))}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button testID="info-add" kind="secondary" label={tr('admin.content.addPage')} disabled={pages.length >= 20} onPress={addPage} />
          <Button testID="info-save" label={tr('admin.content.savePages')} disabled={a.busy || !pagesValid} onPress={savePages} />
        </View>
      </Section>

      <Section title={tr('admin.content.links')} testID="menu-links">
        {links.map((l, i) => (
          <Card key={i} testID={`menu-link-${i}`}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
              <View style={{ width: 240 }}>
                <TextField testID={`link-title-${i}`} label={tr('admin.title')} value={l.title} onChangeText={(v) => patchLink(i, { title: v })} maxLength={60} />
              </View>
              <View style={{ flex: 1, minWidth: 240 }}>
                <TextField testID={`link-url-${i}`} label={tr('admin.address')} value={l.url} onChangeText={(v) => patchLink(i, { url: v })} placeholder="https://…" autoCapitalize="none" maxLength={500} keyboardType="url" inputMode="url" autoCorrect={false} />
              </View>
            </View>
            {l.url && !isHttpsUrl(l.url) ? <Text style={{ fontSize: FS.sm, color: t.danger }}>{tr('admin.content.https')}</Text> : null}
            <View style={{ alignSelf: 'flex-start' }}>
              <Button kind="ghost" color={t.danger} label={tr('admin.content.removeLink')} onPress={() => setLinks(links.filter((_, j) => j !== i))} />
            </View>
          </Card>
        ))}
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
          <Button testID="link-add" kind="secondary" label={tr('admin.content.addLink')} disabled={links.length >= 20} onPress={() => setLinks([...links, { title: '', url: '' }])} />
          <Button testID="link-save" label={tr('admin.content.saveLinks')} disabled={a.busy || !linksValid} onPress={() => void a.save('menu_links', { links: links.map((l) => ({ title: l.title.trim(), url: l.url.trim() })) }, tr('admin.content.savedLinks'))} />
        </View>
      </Section>
    </AdminPage>
  );
}
