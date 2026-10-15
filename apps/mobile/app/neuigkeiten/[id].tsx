/** Eine Neuigkeit (F-NEWS-02): Text, Reaktionen, Kommentare (als Unterhaltung), für die verfassende Person Bearbeiten und Löschen. */
import { fmtDay, fmtTime, newsChatId } from '@clubforge/core';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { useOwnerAttachments } from '../../src/attachments';
import { useEventChatPreview, useReportedTargets } from '../../src/data';
import { useNewsPost } from '../../src/news';
import { errorText, runOnline } from '../../src/online';
import { useMe, useSession } from '../../src/session';
import { FS } from '../../src/ui/fonts';
import { MessageCircle } from '../../src/ui/icons';
import { Button, DetailScreen, EmptyState, Group, ListRow, Loading, StatusPill, Text } from '../../src/ui/kit';
import { AttachmentBlock } from '../../src/ui/attachments';
import { Markdown } from '../../src/ui/markdown';
import { NewsReactions, newsMeta } from '../../src/ui/news';
import { ReportDialog } from '../../src/ui/report';
import { useTheme } from '../../src/ui/theme';

export default function NewsDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const t = useTheme();
  const me = useMe();
  const { auth } = useSession();
  const { post, isLoading } = useNewsPost(id);
  const preview = useEventChatPreview(newsChatId(id));
  const attachments = useOwnerAttachments('news_post', id).data;
  const [armed, setArmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reporting, setReporting] = useState(false);
  const reported = useReportedTargets('news_post').has(id);

  if (!post)
    return (
      <DetailScreen testID="news-detail" title="Neuigkeit" back="/neuigkeiten">
        {isLoading ? <Loading /> : <EmptyState>Diese Neuigkeit gibt es (für dich) nicht.</EmptyState>}
      </DetailScreen>
    );

  const mine = post.author_id === me;
  const moderated = !!post.moderated_at;
  const remove = () =>
    runOnline(auth, 'news.delete', { news_post_id: post.id })
      .then(() => router.replace('/neuigkeiten'))
      .catch((e) => setError(errorText(e)));

  return (
    <DetailScreen
      testID="news-detail"
      title={post.title}
      subtitle={newsMeta(post)}
      back="/neuigkeiten"
      headerChildren={
        post.pinned || post.important || !post.published ? (
          <View style={{ flexDirection: 'row', gap: 6 }}>
            {!post.published ? <StatusPill testID="news-draft-pill" label={moderated ? 'Entfernt' : post.publish_at ? 'Geplant' : 'Entwurf'} color={t.declined} /> : null}
            {post.pinned ? <StatusPill label="Angeheftet" color={t.accent} /> : null}
            {post.important ? <StatusPill label="Wichtig" color={t.signal} /> : null}
          </View>
        ) : undefined
      }
    >
      <View style={{ gap: 20, maxWidth: 720 }}>
        {moderated ? (
          <Text testID="news-moderated" style={{ fontSize: FS.md, color: t.muted }}>
            Die Moderation hat diese Neuigkeit entfernt. Du kannst sie nicht mehr bearbeiten oder veröffentlichen, nur löschen.
          </Text>
        ) : null}
        <Markdown testID="news-body-view" source={post.body} />
        {attachments.length ? (
          <View testID="news-attachments">
            <AttachmentBlock rows={attachments} imageSize={160} testIDs={{ image: 'news-image', file: 'news-file' }} />
          </View>
        ) : null}
        {post.edited_at ? <Text style={{ fontSize: FS.xs, color: t.muted }}>{`Bearbeitet am ${fmtDay(post.edited_at)}, ${fmtTime(post.edited_at)}`}</Text> : null}
        {post.published ? <NewsReactions newsId={post.id} raw={post.reactions} /> : null}
        {post.published && post.comments_enabled ? (
          <Group>
            <ListRow
              testID="news-comments"
              icon={MessageCircle}
              onPress={() => router.push(`/chats/${newsChatId(post.id)}?news=${post.id}`)}
              title={post.comment_count ? `Kommentare (${post.comment_count})` : 'Kommentare'}
              subtitle={
                preview.data.length ? (
                  <View>
                    {[...preview.data].reverse().map((m) => (
                      <Text key={m.id} numberOfLines={1} style={{ fontSize: FS.sm, color: t.muted }}>
                        {m.display_name}: {m.deleted_at ? 'Nachricht gelöscht' : m.body}
                      </Text>
                    ))}
                  </View>
                ) : (
                  'Schreib den ersten Kommentar.'
                )
              }
            />
          </Group>
        ) : null}
        {post.published && !post.comments_enabled ? <Text style={{ fontSize: FS.sm, color: t.muted }}>Kommentare sind ausgeschaltet.</Text> : null}
        {error ? <Text testID="news-error" style={{ color: t.danger, fontSize: FS.md }}>{error}</Text> : null}
        {mine ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {moderated ? null : <Button testID="news-edit" kind="secondary" label="Bearbeiten" onPress={() => router.push(`/neuigkeiten/bearbeiten/${post.id}`)} />}
            <Button testID="news-delete" kind={armed ? 'danger' : 'ghost'} label={armed ? 'Wirklich löschen?' : 'Löschen'} onPress={() => (armed ? void remove() : setArmed(true))} />
          </View>
        ) : null}
        {/* F-CHAT-08 AK1: Neuigkeiten lassen sich melden */}
        {!mine && post.published ? (
          <Button
            testID="news-report"
            kind="ghost"
            label={reported ? 'Neuigkeit gemeldet' : 'Neuigkeit melden'}
            disabled={reported}
            onPress={() => setReporting(true)}
          />
        ) : null}
      </View>
      {reporting ? (
        <ReportDialog
          target={{ type: 'news_post', id: post.id, authorId: post.author_id, authorName: post.author_name, label: `Neuigkeit „${post.title}“` }}
          onClose={() => setReporting(false)}
        />
      ) : null}
    </DetailScreen>
  );
}
