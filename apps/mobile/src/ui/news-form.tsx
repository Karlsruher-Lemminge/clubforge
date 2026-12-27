/**
 * Neuigkeit schreiben und bearbeiten (F-NEWS-01): Titel, Text (Markdown-light mit Vorschau), Zielgruppe, „Oben
 * anheften bis“, „Wichtig“, „Kommentare erlaubt“, Entwurf / sofort / zeitgesteuert. Online-only.
 *
 * „Wichtig“ ist zweistufig: erst fragt die App beim Server die Empfängerzahl ab („An 380 Personen senden?“), dann
 * schickt sie den Command mit genau dieser Zahl. Hat sich die Zahl inzwischen geändert, lehnt der Server ab und die
 * App fragt mit der neuen Zahl erneut.
 */
import { ACCEPT_FILES, ACCEPT_IMAGES, ATTACH_LIMITS, berlinToIso, cap, dateLocale, fmtDateValue, fmtTerms, fmtTime, fmtWall, isDateValue, localDate, looksLikeImage, NEWS_IMPORTANT_DAYS, type NewsInput, type NewsPublishMode, nextFullHour, todayValue, translate, type UploadResult } from '@clubforge/core';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';

import { useGroupTone } from '../group-tones';
import { useAttachmentsEnabled } from '../attachment-context';
import { useOwnerAttachments, useUploads } from '../attachments';
import { useMyRudel } from '../data';
import { ApiError } from '../auth/types';
import { useTerms } from '../clubs/branding';
import { useErrorText, useI18n } from '../i18n';
import { activeLocale } from '../locale-active';
import { useMaySendImportant, useNewsTargets } from '../news';
import { useSession } from '../session';
import { AttachButton, AttachmentBlock, StagedList } from './attachments';
import { leave, useDraftGuard } from './back';
import { DateField, TimeField } from './date-field';
import { FAMILY, FS } from './fonts';
import { FormattedField } from './format';
import { SlidersHorizontal } from './icons';
import { Button, Chip, Group, ScreenFooter, Segmented, SwitchRow, Text, TextField } from './kit';
import { useFormColumns } from './layout';
import { Markdown } from './markdown';
import { FoldRow } from './occurrence/rows';
import { CARD_RADIUS, type Theme, useTheme } from './theme';

export interface NewsValues {
  title: string;
  body: string;
  audience: 'club' | 'rudel';
  rudel_ids: string[];
  pinned: string; // JJJJ-MM-TT oder leer
  important: boolean;
  important_until: string; // JJJJ-MM-TT oder leer (14 Tage ab Veröffentlichung)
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
const styles = {
  label: (t: Theme) => ({ fontSize: FS.md - 1, fontWeight: '500' as const, color: t.muted }),
  preview: { borderWidth: 1, borderStyle: 'dashed' as const, borderRadius: CARD_RADIUS, paddingVertical: 12, paddingHorizontal: 14, minHeight: 120 },
  box: { borderWidth: 1, borderRadius: CARD_RADIUS, overflow: 'hidden' as const },
  footer: { gap: 10, borderTopWidth: 1, paddingTop: 14 },
};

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
    important_until: v.important && isDateValue(v.important_until) ? localIso(v.important_until, '23:59') : null,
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
  const cols = useFormColumns();
  // Ausgeschrieben wie in `event-form.tsx`: Die Kurzform `flex` wirkt nativ nicht, wenn sie erst beim Drehen dazukommt
  const column = { flexGrow: cols ? 1 : 0, flexShrink: cols ? 1 : 0, flexBasis: cols ? 0 : ('auto' as const), minWidth: 0, gap: 20 };
  const { t: tr, locale } = useI18n();
  const errorText = useErrorText();
  const g = useTerms();
  const myRudel = useMyRudel().data;
  const tone = useGroupTone();
  const colors = useMemo(() => new Map(myRudel.filter((r) => /^#[0-9a-f]{6}$/i.test(r.color ?? '')).map((r) => [r.id, tone(r.id, r.color) as string])), [myRudel, tone]);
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
  useDraftGuard(v, uploads.items.length > 0);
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
  // Ein Ende vor dem Erscheinen lehnt der Server ab; nach dem Veröffentlichen darf es auch zurückliegen
  const endTooEarly = v.important && !published && v.publish !== 'draft' && isDateValue(v.important_until) && v.important_until < (v.publish === 'scheduled' && isDateValue(v.publish_date) ? v.publish_date : todayValue());
  const valid =
    v.title.trim().length > 0 &&
    v.title.length <= TITLE_MAX &&
    v.body.length <= BODY_MAX &&
    (v.audience === 'club' || v.rudel_ids.length > 0) &&
    (!v.pinned || isDateValue(v.pinned)) &&
    !endTooEarly &&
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

  // Wie viele Personen es bekommen, steht schon bei der Wahl der Zielgruppe; ohne Netz fehlt nur die Zahl
  const [reach, setReach] = useState<number | null>(null);
  const audienceKey = published || (v.audience === 'rudel' && !v.rudel_ids.length) ? '' : JSON.stringify({ audience: v.audience, rudel_ids: v.audience === 'rudel' ? v.rudel_ids : [] });
  useEffect(() => {
    setReach(null);
    if (!audienceKey) return;
    let stale = false;
    const id = setTimeout(() => {
      auth.apiSend<{ recipients: number }>('POST', '/api/v1/news/recipients', JSON.parse(audienceKey)).then(
        (x) => !stale && setReach(x.recipients),
        () => undefined,
      );
    }, 300);
    return () => {
      stale = true;
      clearTimeout(id);
    };
  }, [auth, audienceKey]);

  const onSubmit = () => (needsConfirm ? void ask() : void run(null));
  const importantHelp = published ? tr('news.form.importantLocked') : tr('news.form.importantHelp');

  const mode = v.publish;
  const noAudience = v.audience === 'rudel' && v.rudel_ids.length === 0;
  const summary = published
    ? null
    : noAudience
      ? fmtTerms(tr('news.form.summaryNoAudience'), g)
      : mode === 'draft'
        ? tr('news.form.summaryDraft')
        : mode === 'scheduled' && scheduledOk
          ? tr('news.form.summaryScheduled', { day: fmtDateValue(v.publish_date, dateLocale(locale)), time: fmtWall(v.publish_time, dateLocale(locale)) })
          : mode === 'now'
            ? tr('news.form.summaryNow')
            : null;
  const moreText = [tr(v.comments_enabled ? 'news.form.commentsOn' : 'news.form.commentsOff'), v.pinned ? tr('news.form.pinnedTo', { day: fmtDateValue(v.pinned, dateLocale(locale)) }) : tr('news.form.notPinned')].join(', ');
  const footerText = summary ? `${summary}${v.important && mode !== 'draft' && !noAudience ? ` ${tr('news.form.importantMail')}` : ''}` : null;
  const blocked = !valid || busy || uploads.busy || (confirm !== null && needsConfirm);
  const buttonText = submitLabel(v.publish);
  // Der Fuß wird nur bei neuen Werten gesetzt; die Aufrufe gehen über den Ref, sonst gälte ein alter Stand
  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  const onCancelRef = useRef(onCancel);
  onCancelRef.current = onCancel;
  const footer = (
    <>
      {footerText ? (
        <Text testID="news-summary" style={{ fontSize: FS.md - 1, color: t.muted }}>
          {footerText}
        </Text>
      ) : null}
      <View style={wrap}>
        <Button kind="ghost" label={tr('common.cancel')} onPress={() => leave(() => onCancelRef.current())} style={{ minHeight: 48 }} />
        <Button testID="news-submit" label={buttonText} disabled={blocked} onPress={() => onSubmitRef.current()} style={{ minHeight: 48, flexGrow: 1 }} />
      </View>
    </>
  );
  const setFooter = useContext(ScreenFooter);
  useEffect(() => {
    if (setFooter) setFooter(footer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- der Fuß hängt nur an diesen Werten
  }, [setFooter, footerText, blocked, buttonText, t]);
  useEffect(() => (setFooter ? () => setFooter(null) : undefined), [setFooter]);
  const label = (text: string) => <Text style={styles.label(t)}>{text}</Text>;

  return (
    <View testID="news-form" style={[{ gap: 20 }, cols ? null : { maxWidth: 720 }]}>
      {/* Ab Tablet-Breite links Text und Anhänge, rechts Zielgruppe und Optionen; Abschluss darunter */}
      <View style={{ flexDirection: cols ? 'row' : 'column', alignItems: cols ? 'flex-start' : 'stretch', gap: cols ? 32 : 20 }}>
        <View style={column}>
          {published ? null : (
            <View style={{ gap: 8 }}>
              {label(tr('news.form.audience'))}
              {targets.club ? (
                <Segmented
                  radio
                  label={tr('news.form.audience')}
                  value={v.audience}
                  onChange={(k) => set('audience', k)}
                  options={[{ key: 'club' as const, label: tr('news.form.wholeClub'), testID: 'news-audience-club' }, { key: 'rudel' as const, label: cap(g.other), testID: 'news-audience-rudel' }]}
                />
              ) : null}
              {v.audience === 'rudel' ? (
                targets.rudel.length ? (
                  <View style={wrap}>
                    {targets.rudel.map((r) => (
                      <Chip
                        key={r.id}
                        testID={`news-rudel-${r.id}`}
                        label={r.name}
                        dot={colors.get(r.id)}
                        selected={v.rudel_ids.includes(r.id)}
                        onPress={() => set('rudel_ids', v.rudel_ids.includes(r.id) ? v.rudel_ids.filter((x) => x !== r.id) : [...v.rudel_ids, r.id])}
                      />
                    ))}
                  </View>
                ) : (
                  <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('news.form.cannotWrite')}</Text>
                )
              ) : null}
              {reach !== null ? (
                <Text testID="news-reach" style={{ fontSize: FS.md - 1, color: t.muted }}>
                  {tr('news.form.reach', { count: reach })}
                </Text>
              ) : null}
            </View>
          )}

          <TextField
            testID="news-title"
            label={tr('news.form.title')}
            value={v.title}
            onChangeText={(x) => set('title', x)}
            maxLength={TITLE_MAX}
            help={`${v.title.length}/${TITLE_MAX}`}
            style={{ minHeight: 52, fontSize: FS.lg + 1, fontWeight: '700' }}
          />
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              {/* Beim Schreiben trägt das Feld selbst die Beschriftung */}
              {preview ? label(tr('news.form.body')) : <View style={{ flex: 1 }} />}
              <Segmented
                value={preview ? 'preview' : 'edit'}
                onChange={(k) => setPreview(k === 'preview')}
                options={[
                  { key: 'edit', label: tr('news.form.write'), testID: 'news-write-tab' },
                  { key: 'preview', label: tr('news.form.preview'), testID: 'news-preview-toggle' },
                ]}
              />
            </View>
            {preview ? (
              <View testID="news-preview" style={[styles.preview, { borderColor: t.border }]}>
                <Markdown source={v.body || tr('news.form.previewEmpty')} />
              </View>
            ) : (
              <FormattedField
                testID="news-body"
                label={tr('news.form.body')}
                value={v.body}
                onChangeText={(x) => set('body', x)}
                maxLength={BODY_MAX}
                minHeight={180}
                help={v.body.length > BODY_MAX * 0.9 ? `${v.body.length}/${BODY_MAX}` : undefined}
              />
            )}
          </View>

          {attachEnabled || existing.length ? (
            <View testID="news-attachments" style={{ gap: 8 }}>
              {label(tr('news.form.attachments'))}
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
              <StagedList uploads={uploads} testID="news-staged" original />
              {uploads.items.length ? <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('news.form.attachmentsSaved')}</Text> : null}
            </View>
          ) : null}
        </View>
        <View style={column}>
          {mayImportant || v.important ? (
            <View testID="news-important-card" style={[styles.box, v.important ? { backgroundColor: t.surface2, borderColor: t.signal } : { backgroundColor: t.surface, borderColor: 'transparent' }]}>
              <SwitchRow
                testID="news-important"
                label={tr('news.important')}
                help={published ? importantHelp : `${tr('news.form.importantHelp')} ${tr('news.form.importantLocked')}`}
                value={v.important}
                onChange={(x) => (published ? undefined : set('important', x))}
              />
              {v.important ? (
                <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 6 }}>
                  <DateField
                    testID="news-important-until"
                    label={tr('news.form.importantUntil')}
                    emptyText={tr('news.form.importantDefault', { count: NEWS_IMPORTANT_DAYS })}
                    clearLabel={tr('news.form.importantDefault', { count: NEWS_IMPORTANT_DAYS })}
                    min={todayValue()}
                    value={v.important_until}
                    onChange={(x) => set('important_until', x)}
                  />
                  {endTooEarly ? <Text testID="news-important-until-early" style={{ fontSize: FS.sm, color: t.text }}>{tr('news.form.importantEndEarly')}</Text> : null}
                </View>
              ) : null}
            </View>
          ) : null}

          <FoldRow testID="news-more" icon={SlidersHorizontal} title={tr('news.form.more')} subtitle={moreText} startOpen={!!v.pinned || !v.comments_enabled}>
            <Group>
              <SwitchRow testID="news-comments" label={tr('news.form.commentsAllowed')} value={v.comments_enabled} onChange={(x) => set('comments_enabled', x)} />
              <View style={{ padding: 12 }}>
                <DateField testID="news-pinned" label={tr('news.form.pinUntil')} emptyText={tr('news.form.notPinned')} clearLabel={tr('news.form.dontPin')} min={todayValue()} value={v.pinned} onChange={(x) => set('pinned', x)} />
              </View>
            </Group>
          </FoldRow>

          {!published ? (
            <View style={{ gap: 8 }}>
              {label(tr('news.form.publish'))}
              <Segmented
                value={v.publish}
                onChange={(k) => {
                  if (k !== 'scheduled') return set('publish', k);
                  // ohne Zeitpunkt: heute zur nächsten vollen Stunde vorschlagen
                  const soon = nextFullHour();
                  setV((p) => ({ ...p, publish: 'scheduled', ...(p.publish_date ? {} : { publish_date: soon.date, publish_time: soon.time }) }));
                  setConfirm(null);
                }}
                options={[
                  { key: 'now', label: tr('news.form.now'), testID: 'news-publish-now' },
                  { key: 'scheduled', label: tr('news.form.scheduled'), testID: 'news-publish-scheduled' },
                  { key: 'draft', label: tr('news.form.saveDraft'), testID: 'news-publish-draft' },
                ]}
              />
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
            </View>
          ) : null}
        </View>
      </View>

      {error ? (
        <Text testID="news-error" style={{ color: t.danger, fontSize: FS.md }}>
          {error}
        </Text>
      ) : null}
      {confirm !== null && needsConfirm ? (
        <View testID="news-confirm" style={[styles.box, { gap: 12, padding: 16, backgroundColor: t.surface, borderColor: t.border }]}>
          <Text style={{ fontFamily: FAMILY.display, fontSize: FS.xxl, lineHeight: 32, color: t.text }}>{tr('news.form.sendConfirm', { count: confirm })}</Text>
          <Text style={{ fontSize: FS.md, lineHeight: 22, color: t.muted }}>{tr('news.form.importantMail')}</Text>
          <Button testID="news-confirm-send" label={tr('news.form.sendTo', { count: confirm })} disabled={busy} onPress={() => void run(confirm)} style={{ minHeight: 52 }} />
          <Button kind="secondary" label={tr('news.form.keepEditing')} onPress={() => setConfirm(null)} style={{ minHeight: 52 }} />
        </View>
      ) : null}
      {setFooter ? null : <View style={[styles.footer, { borderTopColor: t.divider }]}>{footer}</View>}
    </View>
  );
}
