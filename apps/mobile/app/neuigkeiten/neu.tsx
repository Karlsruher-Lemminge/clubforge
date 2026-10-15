/** Neuigkeit schreiben (F-NEWS-01). Online-only; aus dem Feed oder von der Rudel-Seite (`?rudel=`). */
import { addAttachments, uuid7 } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { router, useLocalSearchParams } from 'expo-router';

import { runOnline } from '../../src/online';
import { useMe, useSession } from '../../src/session';
import { DetailScreen } from '../../src/ui/kit';
import { NewsForm, type NewsValues, PUBLISH_LABEL, publishAt, toNewsInput } from '../../src/ui/news-form';

export default function NewsNew() {
  const { auth } = useSession();
  const db = usePowerSync();
  const me = useMe();
  const { rudel } = useLocalSearchParams<{ rudel?: string }>();
  const initial: NewsValues = {
    title: '',
    body: '',
    audience: 'rudel',
    rudel_ids: rudel ? [rudel] : [],
    pinned: '',
    important: false,
    comments_enabled: true,
    publish: 'now',
    publish_date: '',
    publish_time: '08:00',
  };
  const back = () => (router.canGoBack() ? router.back() : router.replace('/neuigkeiten'));
  return (
    <DetailScreen testID="news-new" title="Neuigkeit schreiben" back="/neuigkeiten">
      <NewsForm
        initial={initial}
        submitLabel={(m) => PUBLISH_LABEL[m]}
        onCancel={back}
        submit={(v, confirm, files) => {
          const id = uuid7();
          return runOnline(auth, 'news.create', { id, ...toNewsInput(v), publish: v.publish, publish_at: publishAt(v), confirm_recipients: confirm })
            .then(() => (files.length ? addAttachments(db, me, 'news_post', id, files) : undefined))
            .then(() => router.replace(`/neuigkeiten/${id}`));
        }}
      />
    </DetailScreen>
  );
}
