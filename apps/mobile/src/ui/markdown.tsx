/** Zeichnet Markdown-light (packages/core/src/markdown.ts) mit eigenen Text-Komponenten; Links öffnen extern. */
import { type Block, type Inline, parseMarkdown } from '@clubforge/core';
import { Fragment, useMemo } from 'react';
import { Linking, View } from 'react-native';

import { FAMILY, FS } from './fonts';
import { Text } from './kit';
import { type Theme, useTheme } from './theme';

const HEADING_SIZE = { 1: FS.xl, 2: FS.lg, 3: FS.md } as const;

function Inlines({ items, t }: { items: Inline[]; t: Theme }) {
  return (
    <>
      {items.map((x, i) => {
        switch (x.type) {
          case 'text':
            return <Fragment key={i}>{x.text}</Fragment>;
          case 'bold':
            return (
              <Text key={i} style={{ fontWeight: '700' }}>
                <Inlines items={x.children} t={t} />
              </Text>
            );
          case 'italic':
            return (
              <Text key={i} style={{ fontStyle: 'italic' }}>
                <Inlines items={x.children} t={t} />
              </Text>
            );
          case 'link':
            return (
              <Text key={i} accessibilityRole="link" onPress={() => void Linking.openURL(x.href)} style={{ color: t.primary, textDecorationLine: 'underline' }}>
                <Inlines items={x.children} t={t} />
              </Text>
            );
        }
      })}
    </>
  );
}

function BlockView({ b, t }: { b: Block; t: Theme }) {
  const body = { fontSize: FS.md, lineHeight: 23, color: t.text };
  if (b.type === 'heading')
    return (
      <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: HEADING_SIZE[b.level], color: t.text, marginTop: 4 }}>
        <Inlines items={b.children} t={t} />
      </Text>
    );
  if (b.type === 'paragraph')
    return (
      <Text style={body}>
        <Inlines items={b.children} t={t} />
      </Text>
    );
  return (
    <View style={{ gap: 4 }}>
      {b.items.map((it, i) => (
        <View key={i} style={{ flexDirection: 'row', gap: 8, paddingLeft: 4 }}>
          <Text style={[body, { minWidth: 18 }]}>{b.ordered ? `${i + 1}.` : '•'}</Text>
          <Text style={[body, { flex: 1 }]}>
            <Inlines items={it} t={t} />
          </Text>
        </View>
      ))}
    </View>
  );
}

export function Markdown({ source, testID }: { source: string; testID?: string }) {
  const t = useTheme();
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return (
    <View testID={testID} style={{ gap: 10 }}>
      {blocks.map((b, i) => (
        <BlockView key={i} b={b} t={t} />
      ))}
    </View>
  );
}
