/**
 * Neuigkeit schreiben und bearbeiten (F-NEWS-01): Titel, Text (Markdown-light mit Vorschau), Zielgruppe, „Oben
 * anheften bis“, „Wichtig“, „Kommentare erlaubt“, Entwurf / sofort / zeitgesteuert. Online-only.
 *
 * „Wichtig“ ist zweistufig: erst fragt die App beim Server die Empfängerzahl ab („An 380 Personen senden?“), dann
 * schickt sie den Command mit genau dieser Zahl. Hat sich die Zahl inzwischen geändert, lehnt der Server ab und die
 * App fragt mit der neuen Zahl erneut.
 */
import { ACCEPT_FILES, ACCEPT_IMAGES, ATTACH_LIMITS, berlinToIso, fmtTime, isDateValue, localDate, looksLikeImage, type NewsInput, nextFullHour, type NewsPublishMode, todayValue, type UploadResult } from '@clubforge/core';
import { useState } from 'react';
import { View } from 'react-native';

import { useAttachmentsEnabled } from '../attachment-context';
import { useOwnerAttachments, useUploads } from '../attachments';
import { ApiError } from '../auth/types';
import { useTerms } from '../clubs/branding';
import { useMaySendImportant, useNewsTargets } from '../news';
import { errorText } from '../online';
import { useSession } from '../session';
import { DateField, TimeField } from './date-field';
import { FS } from './fonts';
import { AttachButton, AttachmentBlock, StagedList } from './attachments';
import { Markdown } from './markdown';
import { Button, Card, Chip, Section, SwitchRow, Text, TextField } from './kit';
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

export const PUBLISH_LABEL = { now: 'Veröffentlichen', scheduled: 'Planen', draft: 'Entwurf speichern' } as const;
export const TITLE_MAX = 120;
export const BODY_MAX = 10_000;
const TIME = /^\d{2}:\d{2}$/;
const wrap = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 8, alignItems: 'center' as const };

/** Datum und Uhrzeit in der Zeit des Geräts als ISO-String (ms, Z). */
// Wandzeit des Vereins (Europe/Berlin), wie Termine; nicht die Zeitzone des Geräts
const localIso = (date: string, time: string) => berlinToIso(date, time);

/** Anzeigewerte aus ISO-Zeitpunkten (Gerätezeit). */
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
        setError('Die Zahl der Empfänger hat sich geändert – bitte erneut bestätigen.');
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

  return (
    <View testID="news-form" style={{ gap: 20, maxWidth: 720 }}>
      <TextField
        testID="news-title"
        label="Titel"
        value={v.title}
        onChangeText={(x) => set('title', x)}
        maxLength={TITLE_MAX}
        help={`${v.title.length}/${TITLE_MAX}`}
      />
      <View style={{ gap: 8 }}>
        <TextField
          testID="news-body"
          label="Text"
          value={v.body}
          onChangeText={(x) => set('body', x)}
          multiline
          maxLength={BODY_MAX}
          style={{ minHeight: 180 }}
          help={`**fett**, *kursiv*, [Link](https://…), „- “ für Listen, „# “ für Überschriften · ${v.body.length}/${BODY_MAX}`}
        />
        <View style={{ alignSelf: 'flex-start' }}>
          <Chip testID="news-preview-toggle" label="Vorschau" selected={preview} onPress={() => setPreview(!preview)} />
        </View>
        {preview ? (
          <Card testID="news-preview">
            <Markdown source={v.body || '_Noch kein Text._'} />
          </Card>
        ) : null}
      </View>

      {attachEnabled || existing.length ? (
        <Section title="Bilder und Anhänge" testID="news-attachments">
          {existing.length ? <AttachmentBlock rows={existing} canEdit testIDs={{ image: 'news-image', file: 'news-file' }} imageSize={96} /> : null}
          <View style={wrap}>
            <AttachButton
              testID="news-attach-image"
              label="Bild hinzufügen"
              disabled={imageCount >= ATTACH_LIMITS.newsImages}
              onPress={() => void uploads.pick({ accept: ACCEPT_IMAGES, slots: ATTACH_LIMITS.newsImages - imageCount })}
            />
            <AttachButton
              testID="news-attach-file"
              label="Datei anhängen"
              disabled={fileCount >= ATTACH_LIMITS.newsFiles}
              onPress={() => void uploads.pick({ accept: ACCEPT_FILES, slots: ATTACH_LIMITS.newsFiles - fileCount })}
            />
          </View>
          <StagedList uploads={uploads} testID="news-staged" />
          {uploads.items.length ? <Text style={{ fontSize: FS.sm, color: t.muted }}>Die Anhänge werden mit der Neuigkeit gespeichert.</Text> : null}
        </Section>
      ) : null}

      {published ? null : (
        <Section title="Wer bekommt die Neuigkeit?">
          <View style={wrap}>
            {targets.club ? <Chip testID="news-audience-club" label="Ganzer Verein" selected={v.audience === 'club'} onPress={() => set('audience', 'club')} /> : null}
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
              <Text style={{ fontSize: FS.sm, color: t.muted }}>Du darfst hier noch keine Neuigkeiten schreiben.</Text>
            )
          ) : null}
        </Section>
      )}

      <Section title="Optionen">
        <DateField testID="news-pinned" label="Oben anheften bis" emptyText="Nicht angeheftet" clearLabel="Nicht anheften" min={todayValue()} value={v.pinned} onChange={(x) => set('pinned', x)} />
        <Card>
          <SwitchRow testID="news-comments" label="Kommentare erlaubt" value={v.comments_enabled} onChange={(x) => set('comments_enabled', x)} />
          {mayImportant || v.important ? (
            <SwitchRow
              testID="news-important"
              label="Wichtig"
              help={published ? 'Lässt sich nach dem Veröffentlichen nicht mehr ändern.' : 'Geht zusätzlich sofort per Mail an alle, auch an Personen, die Mails abgeschaltet haben.'}
              value={v.important}
              onChange={(x) => (published ? undefined : set('important', x))}
            />
          ) : null}
        </Card>
      </Section>

      {!published ? (
        <Section title="Veröffentlichen">
          <View style={wrap}>
            <Chip testID="news-publish-now" label="Sofort" selected={v.publish === 'now'} onPress={() => set('publish', 'now')} />
            <Chip
              testID="news-publish-scheduled"
              label="Zeitgesteuert"
              selected={v.publish === 'scheduled'}
              onPress={() => {
                // ohne Zeitpunkt: heute zur nächsten vollen Stunde vorschlagen
                const soon = nextFullHour();
                setV((p) => ({ ...p, publish: 'scheduled', ...(p.publish_date ? {} : { publish_date: soon.date, publish_time: soon.time }) }));
                setConfirm(null);
              }}
            />
            <Chip testID="news-publish-draft" label="Als Entwurf speichern" selected={v.publish === 'draft'} onPress={() => set('publish', 'draft')} />
          </View>
          {v.publish === 'scheduled' ? (
            <View style={[wrap, { alignItems: 'flex-start' }]}>
              <View style={{ flex: 3, minWidth: 170 }}>
                <DateField testID="news-publish-date" label="Datum" min={todayValue()} value={v.publish_date} onChange={(x) => set('publish_date', x)} />
              </View>
              <View style={{ flex: 2, minWidth: 120 }}>
                <TimeField testID="news-publish-time" label="Uhrzeit" value={v.publish_time} onChange={(x) => set('publish_time', x)} error={scheduledPast ? 'Der Zeitpunkt liegt in der Vergangenheit.' : null} />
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
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{`An ${confirm} ${confirm === 1 ? 'Person' : 'Personen'} senden?`}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>„Wichtig“ geht zusätzlich per Mail an alle in der Zielgruppe.</Text>
          <View style={wrap}>
            <Button testID="news-confirm-send" label={`An ${confirm} senden`} disabled={busy} onPress={() => void run(confirm)} />
            <Button kind="ghost" label="Abbrechen" onPress={() => setConfirm(null)} />
          </View>
        </Card>
      ) : null}
      <View style={wrap}>
        <Button testID="news-submit" label={submitLabel(v.publish)} disabled={!valid || busy || uploads.busy || (confirm !== null && needsConfirm)} onPress={onSubmit} />
        <Button kind="ghost" label="Abbrechen" onPress={onCancel} />
      </View>
    </View>
  );
}
