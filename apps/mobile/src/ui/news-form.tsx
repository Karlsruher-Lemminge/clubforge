/**
 * Neuigkeit schreiben und bearbeiten (F-NEWS-01): Titel, Text (Markdown-light mit Vorschau), Zielgruppe, „Oben
 * anheften bis“, „Wichtig“, „Kommentare erlaubt“, Entwurf / sofort / zeitgesteuert. Online-only.
 *
 * „Wichtig“ ist zweistufig: erst fragt die App beim Server die Empfängerzahl ab („An 380 Personen senden?“), dann
 * schickt sie den Command mit genau dieser Zahl. Hat sich die Zahl inzwischen geändert, lehnt der Server ab und die
 * App fragt mit der neuen Zahl erneut.
 */
import { ACCEPT_FILES, ACCEPT_IMAGES, ATTACH_LIMITS, berlinToIso, fmtTime, isDateValue, localDate, looksLikeImage, type NewsInput, nextFullHour, type NewsPublishMode, todayValue, translate, type UploadResult } from '@clubforge/core';
import { useState } from 'react';
import { View } from 'react-native';

import { useAttachmentsEnabled } from '../attachment-context';
import { useOwnerAttachments, useUploads } from '../attachments';
import { ApiError } from '../auth/types';
import { useTerms } from '../clubs/branding';
import { useErrorText, useI18n } from '../i18n';
import { activeLocale } from '../locale-active';
import { useMaySendImportant, useNewsTargets } from '../news';
import { useSession } from '../session';
import { AttachButton, AttachmentBlock, StagedList } from './attachments';
import { DateField, TimeField } from './date-field';
import { FS } from './fonts';
import { Button, Card, Chip, Section, SwitchRow, Text, TextField } from './kit';
import { Markdown } from './markdown';
import { useTheme } from './theme';

export interface NewsValues {
  title: string;
  body: string;
  audience: 'club' | 'rudel';
  rudel_ids: string[];
  pinned: string; // JJJJ-MM-TT oder leer
  important: boolean;
  comments_enabled: boolean;
  publish: NewsPublishMode;
  publish_date: string; // JJJJ-MM-TT
  publish_time: string; // HH:MM
}

function publishText(mode: NewsPublishMode): string {
  return translate(activeLocale(), `news.publishLabel.${mode}`);
}

/** Beschriftung des Speichern-Knopfs. Bleibt ein Nachschlagen, die Sprache kommt aus activeLocale(). */
export const PUBLISH_LABEL: Record<NewsPublishMode, string> = {
  get now() { return publishText('now'); },
  get scheduled() { return publishText('scheduled'); },
  get draft() { return publishText('draft'); },
};

export const TITLE_MAX = 120;
export const BODY_MAX = 10_000;
const TIME = /^\d{2}:\d{2}$/;
const wrap = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, alignItems: 'center' as const };

/** Datum und Uhrzeit in der Zeit des Geräts als ISO-String (ms, Z). */
// Wandzeit des Vereins (Europe/Berlin), wie Termine; nicht die Zeitzone des Geräts
const localIso = (date: string, time: string) => berlinToIso(date, time);

/** Anzeigewerte aus ISO-Zeitpunkten. Die Uhrzeit bleibt `HH:MM` für das Eingabefeld; `en` ergäbe „08:00 AM“. */
export function splitIso(iso: string | null): { date: string; time: string } {
  if (!iso) return { date: '', time: '' };
  return { date: localDate(iso), time: fmtTime(iso) };
}

export function toNewsInput(v: NewsValues): NewsInput {
  return {
    title: v.title.trim(),
    body: v.body,
    audience: v.audience,
    rudel_ids: v.audience === 'rudel' ? v.rudel_ids : [],
    pinned_until: isDateValue(v.pinned) ? localIso(v.pinned, '23:59') : null,
    important: v.important,
    comments_enabled: v.comments_enabled,
  };
}

export const publishAt = (v: NewsValues): string | null => (v.publish === 'scheduled' ? localIso(v.publish_date, v.publish_time) : null);

/**
 * `submit(values, confirm, files)` führt den Command aus; `confirm` ist die bestätigte Empfängerzahl (nur bei „Wichtig“),
 * `files` sind die schon hochgeladenen Anhänge, die der Aufrufer nach dem Speichern per `attachment.add` anhängt.
 * `postId`: bei einer vorhandenen Neuigkeit, deren Anhänge hier entfernbar sind.
 * `published`: die Neuigkeit ist schon veröffentlicht (dann weder Veröffentlichung, Zielgruppe noch „Wichtig“ änderbar).
 */
export function NewsForm({
  initial,
  published,
  submitLabel,
  submit,
  onCancel,
  postId,
}: {
  initial: NewsValues;
  published?: boolean;
  submitLabel: (mode: NewsPublishMode) => string;
  submit: (v: NewsValues, confirm: number | null, files: UploadResult[]) => Promise<unknown>;
  onCancel: () => void;
  postId?: string;
}) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const errorText = useErrorText();
  const g = useTerms();
  const { auth } = useSession();
  const targets = useNewsTargets();
  const mayImportant = useMaySendImportant();
  const [v, setV] = useState(initial);
  const [preview, setPreview] = useState(false);
  const [confirm, setConfirm] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const attachEnabled = useAttachmentsEnabled();
  const uploads = useUploads();
  const existing = useOwnerAttachments('news_post', postId ?? '').data;
  const kindOf = (i: (typeof uploads.items)[number]) => i.result?.kind ?? (looksLikeImage(i.name) ? 'image' : 'file');
  const live = uploads.items.filter((i) => i.status !== 'error');
  const imageCount = existing.filter((a) => a.kind === 'image').length + live.filter((i) => kindOf(i) === 'image').length;
  const fileCount = existing.filter((a) => a.kind !== 'image').length + live.filter((i) => kindOf(i) !== 'image').length;
  const set = <K extends keyof NewsValues>(k: K, x: NewsValues[K]) => {
    setV((p) => ({ ...p, [k]: x }));
    setConfirm(null);
  };

  const scheduledPast = v.publish === 'scheduled' && isDateValue(v.publish_date) && TIME.test(v.publish_time) && (publishAt(v) ?? '') <= new Date().toISOString();
  const scheduledOk = v.publish !== 'scheduled' || (isDateValue(v.publish_date) && TIME.test(v.publish_time) && !scheduledPast);
  const valid =
    v.title.trim().length > 0 &&
    v.title.length <= TITLE_MAX &&
    v.body.length <= BODY_MAX &&
    (v.audience === 'club' || v.rudel_ids.length > 0) &&
    (!v.pinned || isDateValue(v.pinned)) &&
    scheduledOk;
  const needsConfirm = v.important && !published && v.publish !== 'draft';

  const run = async (count: number | null) => {
    setBusy(true);
    setError(null);
    try {
      await submit(v, count, uploads.uploaded);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'recipients_changed') {
        // Zahl hat sich geändert: mit der neuen Zahl erneut fragen
        await ask();
        setError(tr('news.recipientsChanged'));
      } else setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const ask = async () => {
    try {
      const r = await auth.apiSend<{ recipients: number }>('POST', '/api/v1/news/recipients', { audience: v.audience, rudel_ids: v.audience === 'rudel' ? v.rudel_ids : [] });
      setConfirm(r.recipients);
    } catch (e) {
      setError(errorText(e));
    }
  };

  const onSubmit = () => (needsConfirm ? void ask() : void run(null));
  const importantHelp = published ? tr('news.form.importantLocked') : tr('news.form.importantHelp');

  return (
    <View testID="news-form" style={{ gap: 20, maxWidth: 720 }}>
      <TextField
        testID="news-title"
        label={tr('news.form.title')}
        value={v.title}
        onChangeText={(x) => set('title', x)}
        maxLength={TITLE_MAX}
        help={`${v.title.length}/${TITLE_MAX}`}
      />
      <View style={{ gap: 8 }}>
        <TextField
          testID="news-body"
          label={tr('news.form.body')}
          value={v.body}
          onChangeText={(x) => set('body', x)}
          multiline
          maxLength={BODY_MAX}
          style={{ minHeight: 180 }}
          help={tr('news.form.markdownHelp', { count: `${v.body.length}/${BODY_MAX}` })}
        />
        <View style={{ alignSelf: 'flex-start' }}>
          <Chip testID="news-preview-toggle" label={tr('news.form.preview')} selected={preview} onPress={() => setPreview(!preview)} />
        </View>
        {preview ? (
          <Card testID="news-preview">
            <Markdown source={v.body || tr('news.form.previewEmpty')} />
          </Card>
        ) : null}
      </View>

      {attachEnabled || existing.length ? (
        <Section title={tr('news.form.attachments')} testID="news-attachments">
          {existing.length ? <AttachmentBlock rows={existing} canEdit testIDs={{ image: 'news-image', file: 'news-file' }} imageSize={96} /> : null}
          <View style={wrap}>
            <AttachButton
              testID="news-attach-image"
              label={tr('news.form.addImage')}
              disabled={imageCount >= ATTACH_LIMITS.newsImages}
              onPress={() => void uploads.pick({ accept: ACCEPT_IMAGES, slots: ATTACH_LIMITS.newsImages - imageCount })}
            />
            <AttachButton
              testID="news-attach-file"
              label={tr('news.form.addFile')}
              disabled={fileCount >= ATTACH_LIMITS.newsFiles}
              onPress={() => void uploads.pick({ accept: ACCEPT_FILES, slots: ATTACH_LIMITS.newsFiles - fileCount })}
            />
          </View>
          <StagedList uploads={uploads} testID="news-staged" />
          {uploads.items.length ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('news.form.attachmentsSaved')}</Text> : null}
        </Section>
      ) : null}

      {published ? null : (
        <Section title={tr('news.form.audience')}>
          <View style={wrap}>
            {targets.club ? <Chip testID="news-audience-club" label={tr('news.form.wholeClub')} selected={v.audience === 'club'} onPress={() => set('audience', 'club')} /> : null}
            <Chip testID="news-audience-rudel" label={g.other} selected={v.audience === 'rudel'} onPress={() => set('audience', 'rudel')} />
          </View>
          {v.audience === 'rudel' ? (
            targets.rudel.length ? (
              <View style={wrap}>
                {targets.rudel.map((r) => (
                  <Chip
                    key={r.id}
                    testID={`news-rudel-${r.id}`}
                    label={r.name}
                    selected={v.rudel_ids.includes(r.id)}
                    onPress={() => set('rudel_ids', v.rudel_ids.includes(r.id) ? v.rudel_ids.filter((x) => x !== r.id) : [...v.rudel_ids, r.id])}
                  />
                ))}
              </View>
            ) : (
              <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('news.form.cannotWrite')}</Text>
            )
          ) : null}
        </Section>
      )}

      <Section title={tr('news.form.options')}>
        <DateField testID="news-pinned" label={tr('news.form.pinUntil')} emptyText={tr('news.form.notPinned')} clearLabel={tr('news.form.dontPin')} min={todayValue()} value={v.pinned} onChange={(x) => set('pinned', x)} />
        <Card>
          <SwitchRow testID="news-comments" label={tr('news.form.commentsAllowed')} value={v.comments_enabled} onChange={(x) => set('comments_enabled', x)} />
          {mayImportant || v.important ? (
            <SwitchRow
              testID="news-important"
              label={tr('news.important')}
              help={importantHelp}
              value={v.important}
              onChange={(x) => (published ? undefined : set('important', x))}
            />
          ) : null}
        </Card>
      </Section>

      {!published ? (
        <Section title={tr('news.form.publish')}>
          <View style={wrap}>
            <Chip testID="news-publish-now" label={tr('news.form.now')} selected={v.publish === 'now'} onPress={() => set('publish', 'now')} />
            <Chip
              testID="news-publish-scheduled"
              label={tr('news.form.scheduled')}
              selected={v.publish === 'scheduled'}
              onPress={() => {
                // ohne Zeitpunkt: heute zur nächsten vollen Stunde vorschlagen
                const soon = nextFullHour();
                setV((p) => ({ ...p, publish: 'scheduled', ...(p.publish_date ? {} : { publish_date: soon.date, publish_time: soon.time }) }));
                setConfirm(null);
              }}
            />
            <Chip testID="news-publish-draft" label={tr('news.form.saveDraft')} selected={v.publish === 'draft'} onPress={() => set('publish', 'draft')} />
          </View>
          {v.publish === 'scheduled' ? (
            <View style={[wrap, { alignItems: 'flex-start' }]}>
              <View style={{ flex: 3, minWidth: 170 }}>
                <DateField testID="news-publish-date" label={tr('news.form.date')} min={todayValue()} value={v.publish_date} onChange={(x) => set('publish_date', x)} />
              </View>
              <View style={{ flex: 2, minWidth: 120 }}>
                <TimeField testID="news-publish-time" label={tr('news.form.time')} value={v.publish_time} onChange={(x) => set('publish_time', x)} error={scheduledPast ? tr('news.form.past') : null} />
              </View>
            </View>
          ) : null}
        </Section>
      ) : null}

      {error ? (
        <Text testID="news-error" style={{ color: t.danger, fontSize: FS.md }}>
          {error}
        </Text>
      ) : null}
      {confirm !== null && needsConfirm ? (
        <Card testID="news-confirm" style={{ gap: 10 }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('news.form.sendConfirm', { count: confirm })}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('news.form.importantMail')}</Text>
          <View style={wrap}>
            <Button testID="news-confirm-send" label={tr('news.form.sendTo', { count: confirm })} disabled={busy} onPress={() => void run(confirm)} />
            <Button kind="ghost" label={tr('common.cancel')} onPress={() => setConfirm(null)} />
          </View>
        </Card>
      ) : null}
      <View style={wrap}>
        <Button testID="news-submit" label={submitLabel(v.publish)} disabled={!valid || busy || uploads.busy || (confirm !== null && needsConfirm)} onPress={onSubmit} />
        <Button kind="ghost" label={tr('common.cancel')} onPress={onCancel} />
      </View>
    </View>
  );
}
