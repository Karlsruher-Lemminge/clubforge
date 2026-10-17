/** Eine Neuigkeit (F-NEWS-02): Text, Reaktionen, Kommentare (als Unterhaltung), für die verfassende Person Bearbeiten und Löschen. */
import { dateLocale, fmtDay, fmtTime, newsChatId } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { useOwnerAttachments } from '../../src/attachments';
import { useEventChatPreview, useReportedTargets } from '../../src/data';
import { useErrorText, useI18n } from '../../src/i18n';
import { useNewsPost } from '../../src/news';
import { runOnline } from '../../src/online';
import { useMe, useSession } from '../../src/session';
import { AttachmentBlock } from '../../src/ui/attachments';
import { FS } from '../../src/ui/fonts';
import { MessageCircle } from '../../src/ui/icons';
import { Button, DetailScreen, EmptyState, Group, ListRow, Loading, StatusPill, Text } from '../../src/ui/kit';
import { Markdown } from '../../src/ui/markdown';
import { NewsReactions, newsMeta } from '../../src/ui/news';
import { ReportDialog } from '../../src/ui/report';
import { useTheme } from '../../src/ui/theme';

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
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const reported = useReportedTargets('news_post').has(id);
  const loc = dateLocale(locale);

  if (!post)
    return (
      <DetailScreen testID="news-detail" title={tr('news.item')} back="/neuigkeiten">
        {isLoading ? <Loading /> : <EmptyState>{tr('news.notFound')}</EmptyState>}
      </DetailScreen>
    );

  const mine = post.author_id === me;
  const moderated = !!post.moderated_at;
  const remove = () =>
    runOnline(auth, 'news.delete', { news_post_id: post.id })
      .then(() => router.replace('/neuigkeiten'))
      .catch((e) => setError(errorText(e)));
  const commentTitle = post.comment_count ? tr('news.commentsCount', { count: post.comment_count }) : tr('news.comments');

  return (
    <DetailScreen
      testID="news-detail"
      title={post.title}
      subtitle={newsMeta(post, locale)}
      back="/neuigkeiten"
      headerChildren={
        post.pinned || post.important || !post.published ? (
          <View style={{ flexDirection: 'row', gap: 6 }}>
            {!post.published ? <StatusPill testID="news-draft-pill" label={draftLabel(tr, moderated, post.publish_at)} color={t.declined} /> : null}
            {post.pinned ? <StatusPill label={tr('news.pinned')} color={t.accent} /> : null}
            {post.important ? <StatusPill label={tr('news.important')} color={t.signal} /> : null}
          </View>
        ) : undefined
      }
    >
      <View style={{ gap: 20, maxWidth: 720 }}>
        {moderated ? (
          <Text testID="news-moderated" style={{ fontSize: FS.md, color: t.muted }}>
            {tr('news.moderatedLong')}
          </Text>
        ) : null}
        <Markdown testID="news-body-view" source={post.body} />
        {attachments.length ? (
          <View testID="news-attachments">
            <AttachmentBlock rows={attachments} imageSize={160} testIDs={{ image: 'news-image', file: 'news-file' }} />
          </View>
        ) : null}
        {post.edited_at ? <Text style={{ fontSize: FS.xs, color: t.muted }}>{tr('news.editedAt', { day: fmtDay(post.edited_at, loc), time: fmtTime(post.edited_at, loc) })}</Text> : null}
        {post.published ? <NewsReactions newsId={post.id} raw={post.reactions} /> : null}
        {post.published && post.comments_enabled ? (
          <Group>
            <ListRow
              testID="news-comments"
              icon={MessageCircle}
              onPress={() => router.push(`/chats/${newsChatId(post.id)}?news=${post.id}`)}
              title={commentTitle}
              subtitle={
                preview.data.length ? (
                  <View>
                    {[...preview.data].reverse().map((m) => (
                      <Text key={m.id} numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
                        {m.display_name}: {m.deleted_at ? tr('news.messageDeleted') : m.body}
                      </Text>
                    ))}
                  </View>
                ) : (
                  tr('news.firstComment')
                )
              }
            />
          </Group>
        ) : null}
        {post.published && !post.comments_enabled ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('news.commentsOff')}</Text> : null}
        {error ? <Text testID="news-error" style={{ color: t.danger, fontSize: FS.md }}>{error}</Text> : null}
        {mine ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {moderated ? null : <Button testID="news-edit" kind="secondary" label={tr('common.edit')} onPress={() => router.push(`/neuigkeiten/bearbeiten/${post.id}`)} />}
            <Button testID="news-delete" kind={armed ? 'danger' : 'ghost'} label={armed ? tr('news.deleteConfirm') : tr('common.delete')} onPress={() => (armed ? void remove() : setArmed(true))} />
          </View>
        ) : null}
        {/* F-CHAT-08 AK1: Neuigkeiten lassen sich melden */}
        {!mine && post.published ? (
          <Button
            testID="news-report"
            kind="ghost"
            label={reported ? tr('news.reported') : tr('news.report')}
            disabled={reported}
            onPress={() => setReporting(true)}
          />
        ) : null}
      </View>
      {reporting ? (
        <ReportDialog
          target={{ type: 'news_post', id: post.id, authorId: post.author_id, authorName: post.author_name, label: tr('news.reportLabel', { title: post.title }) }}
          onClose={() => setReporting(false)}
        />
      ) : null}
    </DetailScreen>
  );
}
