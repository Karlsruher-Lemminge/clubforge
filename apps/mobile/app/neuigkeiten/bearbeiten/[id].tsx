/** Neuigkeit bearbeiten (F-NEWS-01); Entwürfe und geplante lassen sich hier auch veröffentlichen. */
import { addAttachments } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';

import { useI18n } from '../../../src/i18n';
import { parseRudelIds, useNewsPost } from '../../../src/news';
import { runOnline, useIntent } from '../../../src/online';
import { useMe, useSession } from '../../../src/session';
import { DetailScreen, EmptyState, Loading } from '../../../src/ui/kit';
import { NewsForm, type NewsValues, PUBLISH_LABEL, publishAt, splitIso, toNewsInput } from '../../../src/ui/news-form';

export default function NewsEdit() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { t: tr } = useI18n();
  const { auth } = useSession();
  const db = usePowerSync();
  const me = useMe();
  const { post, isLoading } = useNewsPost(id);
  const intent = useIntent();
  const back = () => (router.canGoBack() ? router.back() : router.replace(`/neuigkeiten/${id}`));
  if (!post || post.moderated_at)
    return (
      <DetailScreen testID="news-edit-page" title={tr('news.editTitle')} back="/neuigkeiten">
        {post ? (
          <EmptyState>{tr('news.moderatedDeleteOnly')}</EmptyState>
        ) : isLoading ? (
          <Loading />
        ) : (
          <EmptyState>{tr('news.notFound')}</EmptyState>
        )}
      </DetailScreen>
    );
  const published = post.published === 1;
  const scheduled = splitIso(post.publish_at);
  const initial: NewsValues = {
    title: post.title,
    body: post.body,
    audience: post.audience,
    rudel_ids: parseRudelIds(post.rudel_ids),
    pinned: splitIso(post.pinned_until).date,
    important: post.important === 1,
    comments_enabled: post.comments_enabled === 1,
    publish: post.publish_at ? 'scheduled' : 'draft',
    publish_date: scheduled.date,
    publish_time: scheduled.time || '08:00',
  };
  return (
    <DetailScreen testID="news-edit-page" title={tr('news.editTitle')} back={`/neuigkeiten/${id}`}>
      <NewsForm
        key={post.id}
        postId={post.id}
        initial={initial}
        published={published}
        submitLabel={(m) => (published ? tr('common.save') : PUBLISH_LABEL[m])}
        onCancel={back}
        submit={(v, confirm, files) =>
          runOnline(auth, 'news.update', {
            news_post_id: post.id,
            ...toNewsInput(v),
            ...(published ? {} : { publish: v.publish, publish_at: publishAt(v), confirm_recipients: confirm }),
          }, intent)
            .then(() => (files.length ? addAttachments(db, me, 'news_post', post.id, files) : undefined))
            .then(() => router.replace(`/neuigkeiten/${post.id}`))
        }
      />
    </DetailScreen>
  );
}
