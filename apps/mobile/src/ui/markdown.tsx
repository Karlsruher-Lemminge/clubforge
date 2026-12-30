/** Zeichnet Markdown-light (packages/core/src/markdown.ts) mit eigenen Text-Komponenten; Links öffnen extern. Für Texte
 * von Integrationen (`external`): nur https-Links, der Host steht neben dem Linktext (wie bei `ui.menu`). Nachrichten
 * zeichnet `MessageText` in den Farben ihrer Blase. */
import { type Block, type Inline, ownPath, parseMarkdown, serviceLinkBlock } from '@clubforge/core';
import { Fragment, type ReactNode, useMemo } from 'react';
import { Linking, View } from 'react-native';

import { useOwnOrigin } from '../own-origin';
import { FAMILY, FS, MONO } from './fonts';
import { Text } from './kit';
import { linkProps } from './link-card';
import { ServiceLinkCard } from './service-link-card';
import { accentText, type Theme, useTheme } from './theme';

const HEADING_SIZE = { 1: FS.xl + 2, 2: FS.xl, 3: FS.lg } as const;

/** Lesegröße: `md` für Karten und Vorschau, `lg` für ganze Seiten (Neuigkeit, Info-Seite; Entwurf „Startblock“ 17 px). */
type Size = 'md' | 'lg';
const BODY = { md: { fontSize: FS.md, lineHeight: 23 }, lg: { fontSize: FS.md + 1, lineHeight: 26 } } as const;

const hostOf = (url: string) => url.replace(/^https?:\/\//i, '').split(/[/?#]/)[0];

interface Look {
  /** Farbe der Links */
  link: string;
  /** Fläche hinter Code */
  code: string;
  /** Eigener Verein: Links dorthin bleiben in der App */
  origin: string | null;
  /** Integrationen: Host neben dem Linktext */
  hosts?: string;
  /** Nachricht: Links wie bisher als echtes <a>, Erwähnungen im Text hervorgehoben */
  chat?: { text: (text: string) => ReactNode };
}

function Inlines({ items, look }: { items: Inline[]; look: Look }) {
  return (
    <>
      {items.map((x, i) => {
        switch (x.type) {
          case 'text':
            return <Fragment key={i}>{look.chat ? look.chat.text(x.text) : x.text}</Fragment>;
          case 'code':
            return (
              <Text key={i} style={{ fontFamily: MONO, backgroundColor: look.code }}>
                {x.text}
              </Text>
            );
          case 'link': {
            const own = ownPath(x.href, look.origin);
            const props = look.chat || own ? { ...(look.chat && { testID: 'msg-link' }), ...linkProps(x.href, look.origin) } : { onPress: () => void Linking.openURL(x.href) };
            return (
              <Fragment key={i}>
                <Text accessibilityRole="link" {...props} style={{ color: look.link, textDecorationLine: 'underline' }}>
                  <Inlines items={x.children} look={{ ...look, hosts: undefined, chat: undefined }} />
                </Text>
                {look.hosts ? <Text style={{ color: look.hosts }}>{` (${hostOf(x.href)})`}</Text> : null}
              </Fragment>
            );
          }
          default:
            return (
              <Text key={i} style={MARK[x.type]}>
                <Inlines items={x.children} look={look} />
              </Text>
            );
        }
      })}
    </>
  );
}

const MARK = {
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  strike: { textDecorationLine: 'line-through' },
} as const;

function BlockView({ b, t, look, size }: { b: Block; t: Theme; look: Look; size: Size }) {
  const body = { ...BODY[size], color: t.text };
  if (b.type === 'heading')
    return (
      <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: HEADING_SIZE[b.level], color: t.text, marginTop: 8 }}>
        <Inlines items={b.children} look={look} />
      </Text>
    );
  if (b.type === 'list')
    return (
      <View style={{ gap: 4 }}>
        {b.items.map((it, i) => (
          <View key={i} style={{ flexDirection: 'row', gap: 8, paddingLeft: 4 }}>
            <Text style={[body, { minWidth: 18, color: b.ordered ? t.text : t.muted }]}>{it.marker}</Text>
            <Text style={[body, { flex: 1 }]}>
              <Inlines items={it.children} look={look} />
            </Text>
          </View>
        ))}
      </View>
    );
  const text = (
    <Text style={body}>
      <Inlines items={b.children} look={look} />
    </Text>
  );
  return b.type === 'quote' ? <View style={{ borderLeftWidth: 3, borderLeftColor: t.border, paddingLeft: 12 }}>{text}</View> : text;
}

export function Markdown({ source, testID, external, size = 'md' }: { source: string; testID?: string; external?: boolean; size?: Size }) {
  const t = useTheme();
  const blocks = useMemo(() => parseMarkdown(source, { httpsOnly: external }), [source, external]);
  const origin = useOwnOrigin();
  // Texte von Integrationen führen nie still in die App: Dort steht der Host daneben
  const look: Look = { link: accentText(t), code: t.surface2, origin: external ? null : origin, hosts: external ? t.muted : undefined };
  return (
    <View testID={testID} style={{ gap: 10 }}>
      {blocks.map((b, i) => {
        const link = external ? null : serviceLinkBlock(b);
        return link ? <ServiceLinkCard key={i} link={link} title={link.title} /> : <BlockView key={i} b={b} t={t} look={look} size={size} />;
      })}
    </View>
  );
}

const LINE = 21;

/** Text einer Nachricht (F-CHAT-03 AK1). `renderText` bekommt jedes Stück ohne Formatierung, für Erwähnungen. */
export function MessageText({ body, color, accent, codeBg, renderText }: { body: string; color: string; accent: string; codeBg: string; renderText: (text: string) => ReactNode }) {
  const blocks = useMemo(() => parseMarkdown(body, { chat: true }), [body]);
  const look: Look = { link: accent, code: codeBg, origin: useOwnOrigin(), chat: { text: renderText } };
  const style = { color, fontSize: FS.md, lineHeight: LINE };
  const draw = (b: Block, i: number) => {
    const marginTop = i > 0 && b.blank ? b.blank * LINE : 0;
    if (b.type === 'list')
      return (
        <View key={i} style={{ marginTop }}>
          {b.items.map((it, j) => (
            <View key={j} style={{ flexDirection: 'row', gap: 6 }}>
              <Text style={[style, { minWidth: 12 }]}>{it.marker}</Text>
              <Text style={[style, { flexShrink: 1 }]}>
                <Inlines items={it.children} look={look} />
              </Text>
            </View>
          ))}
        </View>
      );
    const text = (
      <Text key={i} style={[style, b.type !== 'quote' && { marginTop }]}>
        <Inlines items={b.children} look={look} />
      </Text>
    );
    if (b.type !== 'quote') return text;
    return (
      <View key={i} testID="msg-quote" style={{ marginTop, borderLeftWidth: 3, borderLeftColor: accent, paddingLeft: 8 }}>
        {text}
      </View>
    );
  };
  return blocks.length === 1 ? draw(blocks[0], 0) : <View>{blocks.map(draw)}</View>;
}
