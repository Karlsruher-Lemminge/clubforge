/**
 * Aus einer anderen App geteilt (F-CHAT-12): oben, was geteilt wird, darunter die Chats, in die ich schreiben darf. Ein Tipp öffnet
 * den Chat mit dem Inhalt als Entwurf; gesendet wird erst dort. Bis dahin bleibt alles auf dem Gerät (`share-inbox`).
 */
import {
  activeMute,
  chatWriteBlock,
  dateLocale,
  fmtBytes,
  fmtDay,
  fmtTime,
  looksLikeImage,
  looksLikeVideo,
  matchesChat,
  MESSAGE_INPUT_MAX,
  type Msg,
  msg,
  sharedFileProblem,
  sharedTooMany,
  sortChats,
  videoSeconds,
} from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Image, Pressable, View } from 'react-native';

import { useAttachmentsEnabled } from '../src/attachment-context';
import { useAllTerms, useClubConfig, useModule } from '../src/club-config';
import { useBranding } from '../src/clubs/branding';
import { useConnected } from '../src/connection';
import { type ChatRow, useChats, useChatWrite, useMySanctions, useRules } from '../src/data';
import { useDisplay } from '../src/display';
import { IMAGE_SOURCE_BYTES } from '../src/files';
import { useI18n } from '../src/i18n';
import { useMe } from '../src/session';
import { handOver, ownShare, setShownShare, type SharedContent, type SharedFile } from '../src/share';
import { loadShare } from '../src/share-inbox';
import { ChatPicture, chatTitle } from '../src/ui/chat-picture';
import { FS } from '../src/ui/fonts';
import { ChevronRight, FileText, MessageCircle, SendHorizontal, VideoIcon, X } from '../src/ui/icons';
import { Card, CONTROL_TEXT_MAX, EmptyState, IconButton, Muted, NavyHeader, Screen, Text, useTextScale } from '../src/ui/kit';
import { useDesktop } from '../src/ui/layout';
import { ListPlaceholders, useFirstSync } from '../src/ui/list-placeholders';
import { SearchField } from '../src/ui/search-field';
import { focusRing, useTheme } from '../src/ui/theme';

/** Ab so vielen Chats lohnt sich das Suchfeld. */
const SEARCH_FROM = 6;
const THUMB = 56;

const cancel = () => (router.canGoBack() ? router.back() : router.replace('/'));

export default function SharePage() {
  const { id, failed } = useLocalSearchParams<{ id?: string; failed?: string }>();
  const { t: tr } = useI18n();
  const { name } = useBranding();
  const [content, setContent] = useState<SharedContent | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    setContent(undefined);
    void (id ? Promise.resolve(ownShare(id) ?? loadShare(id)).catch(() => null) : Promise.resolve(null)).then((c) => {
      if (!live) return;
      setShownShare(c?.id ?? null);
      setContent(c);
    });
    return () => {
      live = false;
    };
  }, [id]);
  return (
    <View style={{ flex: 1 }}>
      <NavyHeader
        title={tr('share.title')}
        subtitle={tr('share.into', { club: name })}
        actions={<IconButton testID="share-cancel" icon={X} label={tr('common.cancel')} onNavy onPress={cancel} />}
      />
      {content === undefined ? null : content && (content.text || content.files.length) ? (
        <Share key={content.id} content={content} />
      ) : (
        <Screen testID="share-page">
          <EmptyState testID={failed ? 'share-failed' : 'share-empty'} icon={SendHorizontal} title={tr(failed ? 'share.failed.title' : 'share.empty.title')} action={{ label: tr('share.toChats'), onPress: () => router.replace('/chats') }}>
            {tr(failed ? 'share.failed.text' : 'share.empty.text')}
          </EmptyState>
        </Screen>
      )}
    </View>
  );
}

function Share({ content }: { content: SharedContent }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const dl = dateLocale(locale);
  const wide = useDesktop();
  const online = useConnected();
  const attachments = useAttachmentsEnabled();
  const videos = useModule('videos');
  const maxVideo = videoSeconds(useClubConfig());
  const { needsAcceptance } = useRules();
  const sanctions = useMySanctions();

  const files = content.files.map((f) => ({ f, problem: sharedFileProblem(f, { attachments, videoSeconds: videos ? maxVideo : null, imageMax: IMAGE_SOURCE_BYTES }) }));
  const good = files.flatMap(({ f, problem }) => (!problem && f.picked ? [{ ...f.picked, name: f.name || tr('share.fileName') }] : []));
  const textProblem = content.text.length > MESSAGE_INPUT_MAX ? msg('chat.composer.refused', { n: content.text.length.toLocaleString(dl) }) : null;
  const text = textProblem ? '' : content.text;
  const nothing = !text && !good.length;
  const waits = !online && good.length > 0;

  const mute = activeMute(sanctions, null);
  const muted = mute?.until ? tr('chat.blocked.mute', { day: fmtDay(mute.until, dl), time: fmtTime(mute.until, dl) }) : null;

  const pick = (chat: string) => {
    handOver(chat, content.id, text, good);
    router.replace(`/chats/${chat}` as never);
  };

  let target: ReactNode;
  if (nothing) {
    target = (
      <EmptyState testID="share-nothing" icon={SendHorizontal} title={tr('share.nothing.title')} action={{ label: tr('common.close'), onPress: cancel }}>
        {tr('share.nothing.text')}
      </EmptyState>
    );
  } else if (muted) target = <EmptyState testID="share-muted" icon={MessageCircle} title={muted} action={{ label: tr('common.close'), onPress: cancel }} />;
  else if (needsAcceptance) {
    target = (
      <EmptyState testID="share-rules" icon={MessageCircle} title={tr('chat.blocked.rules')} action={{ label: tr('chat.rulesOpen'), onPress: () => router.push('/profile/rules' as never) }} />
    );
  } else target = <Targets disabled={waits} onPick={pick} />;

  const preview = (
    <Card testID="share-preview" style={{ gap: 12 }}>
      <Heading>{tr('share.preview')}</Heading>
      {content.text ? (
        <Text testID="share-text" numberOfLines={wide ? 12 : 4} style={{ color: t.text, fontSize: FS.md, lineHeight: 22 }}>
          {content.text}
        </Text>
      ) : null}
      {textProblem ? <Problem>{textProblem}</Problem> : null}
      {files.map(({ f, problem }, i) => (
        <FileRow key={i} f={f} problem={problem} />
      ))}
      <Notice m={sharedTooMany(content.files.length)} />
      {waits ? <Notice testID="share-offline" m={msg('share.offline')} /> : null}
      {nothing ? null : <Muted testID="share-hint">{tr('share.hint')}</Muted>}
    </Card>
  );
  return (
    <Screen testID="share-page" wide={wide}>
      {wide ? (
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 32 }}>
          <View style={{ width: 360 }}>{preview}</View>
          <View style={{ flex: 1, minWidth: 0, maxWidth: 720 }}>{target}</View>
        </View>
      ) : (
        <View style={{ maxWidth: 720, gap: 20 }}>
          {preview}
          {target}
        </View>
      )}
    </Screen>
  );
}

function Heading({ children }: { children: string }) {
  const t = useTheme();
  return (
    <Text accessibilityRole="header" maxFontSizeMultiplier={CONTROL_TEXT_MAX} style={{ color: t.muted, fontSize: FS.sm, fontWeight: '700' }}>
      {children}
    </Text>
  );
}

function Problem({ children: m }: { children: Msg }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return (
    <Text testID="share-problem" style={{ color: t.danger, fontSize: FS.sm }}>
      {tr(m.key, m.vars)}
    </Text>
  );
}

function Notice({ m, testID = 'share-notice' }: { m: Msg | null; testID?: string }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  return m ? (
    <Text testID={testID} accessibilityLiveRegion="polite" style={{ color: t.text, fontSize: FS.sm, fontWeight: '700' }}>
      {tr(m.key, m.vars)}
    </Text>
  ) : null;
}

function FileRow({ f, problem }: { f: SharedFile; problem: Msg | null }) {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const [broken, setBroken] = useState(false);
  const file = f.picked?.file;
  const [uri, setUri] = useState<string | null>(null);
  const image = !!f.picked && looksLikeImage(f.name, f.type);
  useEffect(() => {
    if (!image) return;
    if (!file) return setUri(f.picked?.uri ?? null);
    const url = URL.createObjectURL(file);
    setUri(url);
    return () => URL.revokeObjectURL(url);
  }, [image, file, f.picked?.uri]);
  const Icon = looksLikeVideo(f.name, f.type) ? VideoIcon : FileText;
  return (
    <View testID="share-file" style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      {uri && !broken ? (
        <Image testID="share-image" source={{ uri }} onError={() => setBroken(true)} accessibilityIgnoresInvertColors alt="" style={{ width: THUMB, height: THUMB, borderRadius: 6, backgroundColor: t.surface2 }} />
      ) : (
        <View style={{ width: THUMB, height: THUMB, borderRadius: 6, backgroundColor: t.surface2, alignItems: 'center', justifyContent: 'center' }}>
          <Icon size={24} color={t.muted} strokeWidth={1.8} />
        </View>
      )}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={2} style={{ color: t.text, fontSize: FS.md, fontWeight: '700' }}>
          {f.name || tr('share.fileName')}
        </Text>
        {problem ? <Problem>{problem}</Problem> : <Muted>{fmtBytes(f.size, locale)}</Muted>}
      </View>
    </View>
  );
}

/** Chats in der gewählten Reihenfolge der Chat-Liste, ohne deren eigenen Abschnitt für Ungelesenes. */
function Targets({ disabled, onPick }: { disabled: boolean; onPick: (id: string) => void }) {
  const { t: tr, locale } = useI18n();
  const terms = useAllTerms();
  const me = useMe();
  const { prefs } = useDisplay();
  const { data, isLoading } = useChats();
  const write = useChatWrite();
  const sanctions = useMySanctions();
  const firstSync = useFirstSync();
  const [search, setSearch] = useState('');
  const chats = useMemo(() => {
    const may = data.filter((c) => {
      const w = write.byId.get(c.id);
      return !!w && !chatWriteBlock(w, me) && !activeMute(sanctions, c.kind === 'channel' || c.kind === 'topic' ? c.rudel_id : null);
    });
    return sortChats(may, prefs.chatSort, (c) => chatTitle(c, tr, terms, locale), dateLocale(locale)).map((c) => ({ c, title: chatTitle(c, tr, terms, locale) }));
  }, [data, write.byId, sanctions, me, prefs.chatSort, tr, terms, locale]);
  if (!chats.length && (isLoading || write.isLoading || firstSync)) return <ListPlaceholders testID="share-loading" />;
  if (!chats.length) {
    return (
      <EmptyState testID="share-no-chats" icon={MessageCircle} title={tr('share.noChats.title')} action={{ label: tr('share.toChats'), onPress: () => router.replace('/chats') }}>
        {tr('share.noChats.text')}
      </EmptyState>
    );
  }
  const hits = search.trim() ? chats.filter(({ c, title }) => matchesChat(search, title, c.dm_names, c.rudel_name)) : chats;
  return (
    <View style={{ gap: 8 }}>
      <Heading>{tr('share.where')}</Heading>
      {chats.length >= SEARCH_FROM ? <SearchField testID="share-search" value={search} onChange={setSearch} label={tr('share.search')} placeholder={tr('share.search')} /> : null}
      <View testID="share-chats">
        {hits.map(({ c, title }) => (
          <Target key={c.id} c={c} title={title} disabled={disabled} onPress={() => onPick(c.id)} />
        ))}
      </View>
      {hits.length ? null : <EmptyState testID="share-no-hits" icon={MessageCircle} title={tr('share.noHits')} />}
    </View>
  );
}

function Target({ c, title, disabled, onPress }: { c: ChatRow; title: string; disabled: boolean; onPress: () => void }) {
  const t = useTheme();
  const { locale } = useI18n();
  const large = useTextScale() >= 1.5;
  // Woran man gleichnamige Chats unterscheidet: Tag des Termins, Gruppe des Themas, Personen einer benannten Runde
  const more = c.event_start && (c.kind === 'event' || c.kind === 'ride') ? fmtDay(c.event_start, dateLocale(locale)) : c.kind === 'topic' ? c.rudel_name : c.kind === 'dm' && c.subject ? c.dm_names : null;
  return (
    <Pressable
      testID={`share-to-${c.id}`}
      accessibilityRole="button"
      accessibilityLabel={[title, more].filter(Boolean).join(', ')}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, ...st }) => [
        { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: t.divider, minHeight: 64 },
        (st as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.8 },
        disabled && { opacity: 0.45 },
      ]}
    >
      <ChatPicture c={c} title={title} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} numberOfLines={large ? 3 : 1} style={{ color: t.text, fontSize: FS.lg - 1, fontWeight: '700' }}>
          {title}
        </Text>
        {more ? (
          <Text maxFontSizeMultiplier={CONTROL_TEXT_MAX} numberOfLines={large ? 2 : 1} style={{ color: t.muted, fontSize: FS.md - 1 }}>
            {more}
          </Text>
        ) : null}
      </View>
      <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
    </Pressable>
  );
}
