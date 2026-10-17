/**
 * Abschnitt „Strecken und Anhänge“ im Termin-Detail (F-EVT-10/11): Anhänge des Events und des Termins, eigene Strecken
 * des Termins ersetzen die des Events. Wer den Termin bearbeiten darf, hängt Dateien an den Termin (owner `occurrence`).
 */
import { addAttachments, ATTACH_LIMITS, msg, routeSummary, type UploadResult } from '@clubforge/core';
import { usePowerSync } from '@powersync/react';
import { useState } from 'react';
import { View } from 'react-native';

import { useAttachmentsEnabled } from '../attachment-context';
import { useOccurrenceAttachments, useUploads } from '../attachments';
import { useAllTerms } from '../club-config';
import { useI18n } from '../i18n';
import { useMe } from '../session';
import { AttachButton, AttachmentBlock, StagedList } from './attachments';
import { FS } from './fonts';
import { RouteIcon } from './icons';
import { Button, Card, Section, Text } from './kit';
import { useTheme } from './theme';

export function OccurrenceAttachments({ occurrenceId, eventId, canEdit }: { occurrenceId: string; eventId: string; canEdit: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const db = usePowerSync();
  const me = useMe();
  const enabled = useAttachmentsEnabled();
  const E = useAllTerms().event;
  const { data } = useOccurrenceAttachments(occurrenceId, eventId);
  const uploads = useUploads();
  // Dateien mit Zeitstempeln hängen erst nach Bestätigung an (F-EVT-11 AK5)
  const [confirm, setConfirm] = useState<UploadResult[]>([]);

  const own = data.filter((r) => r.owner_type === 'occurrence');
  const ownRoutes = own.filter((r) => r.kind === 'gpx').length;

  const attach = async () => {
    const results = await uploads.pick({ slots: ATTACH_LIMITS.occurrence - own.length });
    uploads.dropDone();
    // Höchstens 5 Strecken je Termin; mehr würde der Server abweisen
    let gpx = ownRoutes + confirm.filter((r) => r.kind === 'gpx').length;
    const fit = results.filter((r) => r.kind !== 'gpx' || gpx++ < ATTACH_LIMITS.occurrenceGpx);
    if (fit.length < results.length) uploads.setNotice(msg('attachments.tooManyRoutes', { where: E.this.dat }));
    const direct = fit.filter((r) => !r.had_timestamps);
    if (direct.length) await addAttachments(db, me, 'occurrence', occurrenceId, direct);
    const later = fit.filter((r) => r.had_timestamps);
    if (later.length) setConfirm((c) => [...c, ...later]);
  };

  if (data.length === 0 && !(canEdit && enabled)) return null;
  const full = own.length + confirm.length >= ATTACH_LIMITS.occurrence;
  return (
    <Section
      title={tr('attachments.section')}
      testID="occurrence-attachments"
      action={canEdit ? <AttachButton testID="occurrence-attach" disabled={full || uploads.busy} onPress={() => void attach()} /> : undefined}
    >
      {data.length ? (
        <AttachmentBlock rows={data} canEdit={canEdit} testIDs={{ image: 'att-image', file: 'att-file' }} />
      ) : (
        <Text style={{ fontSize: FS.md, color: t.muted }}>{tr('attachments.empty')}</Text>
      )}
      <StagedList uploads={uploads} />
      {confirm.length ? (
        <Card testID="attach-timestamps" style={{ gap: 10 }}>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{confirm.map((c) => c.name).join(', ')}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('attachments.timestamps')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button
              testID="attach-confirm"
              label={tr('attachments.attach')}
              onPress={() => {
                const files = confirm;
                setConfirm([]);
                void addAttachments(db, me, 'occurrence', occurrenceId, files);
              }}
            />
            <Button testID="attach-discard" kind="ghost" label={tr('attachments.discard')} onPress={() => setConfirm([])} />
          </View>
        </Card>
      ) : null}
    </Section>
  );
}

/** Kennzahlen der Strecke in der Terminliste („84 km · 1.150 hm · Rundkurs“). */
export function RouteBadge({ o }: { o: { id: string; route_badge?: string | null } }) {
  const t = useTheme();
  const { locale } = useI18n();
  if (!o.route_badge) return null;
  let text: string;
  try {
    const r = JSON.parse(o.route_badge) as { distance_m: number; ascent_m: number; is_loop: number; has_profile: number };
    text = routeSummary(r, !!r.has_profile, locale);
  } catch {
    return null;
  }
  return (
    <View testID={`occ-route-${o.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <RouteIcon size={14} color={t.muted} strokeWidth={2} />
      <Text style={{ fontSize: FS.sm, color: t.muted }}>{text}</Text>
    </View>
  );
}
