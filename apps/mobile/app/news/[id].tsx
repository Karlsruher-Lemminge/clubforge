/** Eine Neuigkeit (F-NEWS-02): Text, Reaktionen, Kommentare (als Unterhaltung), für die verfassende Person Bearbeiten und Löschen. */
import { dateLocale, dismissBanner, fmtDay, fmtTime, fmtWhen, markdownToPlain, markNotificationsRead, newsChatId } from '@clubforge/core';
import { usePowerSync, useQuery } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { useOwnerAttachments } from '../../src/attachments';
import { useEventChatPreview, useIsClubAdmin, useReportedTargets } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { useNewsPost } from '../../src/news';
import { runOnline } from '../../src/online';
import { useMe, useSession } from '../../src/session';
import { AttachmentBlock } from '../../src/ui/attachments';
import { FAMILY, FS } from '../../src/ui/fonts';
import { ChevronRight, Flag, MessageCircle, Newspaper, Pencil } from '../../src/ui/icons';
import { Avatar, Button, ConfirmButton, DetailScreen, EmptyState, Loading, NavyHeader, Screen, StatusPill, Tag, Text } from '../../src/ui/kit';
import { Markdown } from '../../src/ui/markdown';
import { newsHintKey } from '../../src/ui/home/news';
import { BlockedNews, NewsReactions } from '../../src/ui/news';
import { ReportDialog } from '../../src/ui/report';
import { focusRing, INPUT_RADIUS, useTheme } from '../../src/ui/theme';

const whenText = (iso: string, loc: string) => fmtWhen(iso, loc);

function draftLabel(tr: ReturnType<typeof useI18n>['t'], moderated: boolean, publishAt: string | null): string {
  if (moderated) return tr('news.removed');
  if (publishAt) return tr('news.scheduled');
  return tr('news.draft');
}

export default function NewsDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const me = useMe();
  const { auth } = useSession();
  const { post, isLoading } = useNewsPost(id);
  const preview = useEventChatPreview(newsChatId(id));
  const attachments = useOwnerAttachments('news_post', id).data;
  const admin = useIsClubAdmin();
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [reporting, setReporting] = useState(false);
  const reported = useReportedTargets('news_post').has(id);
  const loc = dateLocale(locale);
  // Gelesen: „Wichtig“ steht auf „Heute“ dann nicht mehr oben, sondern unter „Aus dem Verein“
  const db = usePowerSync();
  const read = !!post?.important && !!post.published && (!post.blocked || revealed);
  useEffect(() => {
    if (read) void dismissBanner(db, newsHintKey(id));
  }, [db, id, read]);
  // Wer sie hier liest, muss sie nicht noch in der Glocke abhaken; danach zählt sie unter „Verein“ nicht mehr als ungelesen
  const shown = !!post?.published && (!post.blocked || revealed);
  const bell = useQuery<{ id: string }>('SELECT id FROM notification WHERE read_at IS NULL AND target_url = ?', [`/news/${id}`]).data;
  useEffect(() => {
    if (shown && bell.length) void markNotificationsRead(db, bell.map((n) => n.id));
  }, [db, shown, bell]);

  if (!post)
    return (
      <DetailScreen testID="news-detail" title={tr('news.item')} back="/news">
        {isLoading ? <Loading /> : <EmptyState icon={Newspaper} title={tr('news.notFoundTitle')}>{tr('news.notFound')}</EmptyState>}
      </DetailScreen>
    );

  if (post.blocked && !revealed)
    return (
      <DetailScreen testID="news-detail" title={tr('news.item')} back="/news">
        <BlockedNews onShow={() => setRevealed(true)} />
      </DetailScreen>
    );

  const mine = post.author_id === me;
  const moderated = !!post.moderated_at;
  const remove = () =>
    runOnline(auth, 'news.delete', { news_post_id: post.id })
      .then(() => router.replace('/news'))
      .catch((e) => setError(errorText(e)));
  const commentTitle = post.comment_count ? tr('news.commentsCount', { count: post.comment_count }) : tr('news.comments');

  const where = post.audience === 'club' ? tr('news.club') : post.rudel_names;
  const when = post.published_at ? whenText(post.published_at, loc) : post.publish_at ? tr('news.metaScheduled', { day: fmtDay(post.publish_at, loc), time: fmtTime(post.publish_at, loc) }) : null;
  const goBack = () => (router.canGoBack() ? router.back() : router.replace('/news'));

  return (
    <View testID="news-detail" style={{ flex: 1, backgroundColor: t.bg }}>
      {/* Als Untertitel des Kopfs: dort gelten dessen Farben */}
      <NavyHeader onBack={goBack} subtitle={[tr('news.item'), where].filter(Boolean).join(' · ')} />
      <Screen>
      <View style={{ gap: 16, maxWidth: 720 }}>
        <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xxxl - 2, lineHeight: 38, color: t.text }}>
          {post.title}
        </Text>
        {post.pinned || post.important || !post.published ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {!post.published ? <Tag testID="news-draft-pill" label={draftLabel(tr, moderated, post.publish_at)} tone={post.publish_at && !moderated ? 'chip' : 'outline'} /> : null}
            {post.important ? <StatusPill label={tr('news.important')} color={t.signal} /> : null}
            {post.pinned ? <Tag label={tr('news.pinned')} tone="outline" /> : null}
          </View>
        ) : null}
        <View testID="news-author" style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <Avatar id={post.author_id} name={post.author_name} color={post.author_color} size={36} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{post.author_name ?? ''}</Text>
            {when ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{when}</Text> : null}
            {post.edited_at ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('news.editedAt', { day: fmtDay(post.edited_at, loc), time: fmtTime(post.edited_at, loc) })}</Text> : null}
          </View>
        </View>
        {moderated ? (
          <Text testID="news-moderated" style={{ fontSize: FS.md, color: t.muted }}>
            {tr('news.moderatedLong')}
          </Text>
        ) : null}
        <Markdown testID="news-body-view" source={post.body} size="lg" />
        {attachments.length ? (
          <View testID="news-attachments">
            <AttachmentBlock rows={attachments} imageSize={160} testIDs={{ image: 'news-image', file: 'news-file' }} />
          </View>
        ) : null}
        {post.published ? <NewsReactions newsId={post.id} raw={post.reactions} /> : null}
        {post.published && post.comments_enabled ? (
          <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: t.divider, paddingTop: 14 }}>
            <Text accessibilityRole="header" style={{ fontFamily: FAMILY.display, fontSize: FS.xl, color: t.text }}>
              {commentTitle}
            </Text>
            {[...preview.data].reverse().map((m) => m.blocked ? (
              <Text key={m.id} testID="news-comment-blocked" style={{ fontSize: FS.md, color: t.muted }}>
                {tr('content.blockedMessage')}
              </Text>
            ) : (
              <View key={m.id} style={{ flexDirection: 'row', gap: 10 }}>
                <Avatar vivid id={m.author_id} name={m.display_name} color={m.avatar_color} size={32} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                  <Text style={{ fontSize: FS.sm }}>
                    <Text style={{ fontWeight: '700', color: t.text }}>{m.display_name ?? ''}</Text>
                    <Text style={{ color: t.muted }}>{` · ${whenText(m.created_at, loc)}`}</Text>
                  </Text>
                  <Text numberOfLines={3} style={{ fontSize: FS.md, lineHeight: 22, color: m.deleted_at ? t.muted : t.text }}>
                    {m.deleted_at ? tr('news.messageDeleted') : markdownToPlain(m.body, { chat: true })}
                  </Text>
                </View>
              </View>
            ))}
            <Pressable
              testID="news-comments"
              accessibilityRole="button"
              onPress={() => router.push(`/chats/${newsChatId(post.id)}?news=${post.id}`)}
              style={(s) => [styles.commentBar, { backgroundColor: t.surface }, (s as { focused?: boolean }).focused && focusRing(t), s.pressed && { opacity: 0.85 }]}
            >
              <MessageCircle size={20} color={t.text} strokeWidth={2} />
              <Text style={{ flex: 1, fontSize: FS.md, color: preview.data.length ? t.text : t.muted }}>
                {preview.data.length ? tr('news.openComments') : tr('news.firstComment')}
              </Text>
              <ChevronRight size={18} color={t.muted} strokeWidth={2.2} />
            </Pressable>
          </View>
        ) : null}
        {post.published && !post.comments_enabled ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('news.commentsOff')}</Text> : null}
        {error ? <Text testID="news-error" style={{ color: t.danger, fontSize: FS.md }}>{error}</Text> : null}
        {mine || admin ? (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {mine && !moderated ? <Button testID="news-edit" kind="secondary" icon={Pencil} label={tr('common.edit')} onPress={() => router.push(`/news/edit/${post.id}`)} /> : null}
              <ConfirmButton testID="news-delete" label={tr('common.delete')} confirm={tr('news.deleteConfirm')} onPress={() => void remove()} />
            </View>
            {/* Vereins-Admins löschen auch fremde Beiträge; der Server hält das im Protokoll fest */}
            {mine ? null : <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('news.deleteOther', { name: post.author_name ?? tr('moderation.unknown') })}</Text>}
          </View>
        ) : null}
        {/* F-CHAT-08 AK1: Neuigkeiten lassen sich melden */}
        {!mine && post.published ? (
          <View style={{ alignSelf: 'flex-start' }}>
            <Button
              testID="news-report"
              kind="ghost"
              icon={Flag}
              label={reported ? tr('news.reported') : tr('news.report')}
              disabled={reported}
              onPress={() => setReporting(true)}
            />
          </View>
        ) : null}
      </View>
      </Screen>
      {reporting ? (
        <ReportDialog
          target={{ type: 'news_post', id: post.id, authorId: post.author_id, authorName: post.author_name, label: tr('news.reportLabel', { title: post.title }) }}
          onClose={() => setReporting(false)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  commentBar: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48, paddingHorizontal: 12, borderRadius: INPUT_RADIUS },
});
