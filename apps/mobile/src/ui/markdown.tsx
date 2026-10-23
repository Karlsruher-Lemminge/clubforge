/** Zeichnet Markdown-light (packages/core/src/markdown.ts) mit eigenen Text-Komponenten; Links öffnen extern. Für Texte
 * von Integrationen (`external`): nur https-Links, der Host steht neben dem Linktext (wie bei `ui.menu`). */
import { type Block, type Inline, parseMarkdown } from '@clubforge/core';
import { Fragment, useMemo } from 'react';
import { Linking, View } from 'react-native';

import { FAMILY, FS } from './fonts';
import { Text } from './kit';
import { accentText, type Theme, useTheme } from './theme';

const HEADING_SIZE = { 1: FS.xl + 2, 2: FS.xl, 3: FS.lg } as const;

/** Lesegröße: `md` für Karten und Vorschau, `lg` für ganze Seiten (Neuigkeit, Info-Seite; Entwurf „Startblock“ 17 px). */
type Size = 'md' | 'lg';
const BODY = { md: { fontSize: FS.md, lineHeight: 23 }, lg: { fontSize: FS.md + 1, lineHeight: 26 } } as const;

const hostOf = (url: string) => url.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];

function Inlines({ items, t, hosts }: { items: Inline[]; t: Theme; hosts?: boolean }) {
  return (
    <>
      {items.map((x, i) => {
        switch (x.type) {
          case 'text':
            return <Fragment key={i}>{x.text}</Fragment>;
          case 'bold':
            return (
              <Text key={i} style={{ fontWeight: '700' }}>
                <Inlines items={x.children} t={t} hosts={hosts} />
              </Text>
            );
          case 'italic':
            return (
              <Text key={i} style={{ fontStyle: 'italic' }}>
                <Inlines items={x.children} t={t} hosts={hosts} />
              </Text>
            );
          case 'link':
            return (
              <Fragment key={i}>
                <Text accessibilityRole="link" onPress={() => void Linking.openURL(x.href)} style={{ color: accentText(t), textDecorationLine: 'underline' }}>
                  <Inlines items={x.children} t={t} />
                </Text>
                {hosts ? <Text style={{ color: t.muted }}>{` (${hostOf(x.href)})`}</Text> : null}
              </Fragment>
            );
        }
      })}
    </>
  );
}

function BlockView({ b, t, hosts, size }: { b: Block; t: Theme; hosts?: boolean; size: Size }) {
  const body = { ...BODY[size], color: t.text };
  if (b.type === 'heading')
    return (
      <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: HEADING_SIZE[b.level], color: t.text, marginTop: 8 }}>
        <Inlines items={b.children} t={t} hosts={hosts} />
      </Text>
    );
  if (b.type === 'paragraph')
    return (
      <Text style={body}>
        <Inlines items={b.children} t={t} hosts={hosts} />
      </Text>
    );
  return (
    <View style={{ gap: 4 }}>
      {b.items.map((it, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 8, paddingLeft: 4 }}>
          <Text style={[body, { minWidth: 18, color: b.ordered ? t.text : t.muted }]}>{b.ordered ? `${i + 1}.` : '•'}</Text>
          <Text style={[body, { flex: 1 }]}>
            <Inlines items={it} t={t} hosts={hosts} />
          </Text>
        </View>
      ))}
    </View>
  );
}

export function Markdown({ source, testID, external, size = 'md' }: { source: string; testID?: string; external?: boolean; size?: Size }) {
  const t = useTheme();
  const blocks = useMemo(() => parseMarkdown(source, { httpsOnly: external }), [source, external]);
  return (
    <View testID={testID} style={{ gap: 10 }}>
      {blocks.map((b, i) => (
        <BlockView key={i} b={b} t={t} hosts={external} size={size} />
      ))}
    </View>
  );
}
