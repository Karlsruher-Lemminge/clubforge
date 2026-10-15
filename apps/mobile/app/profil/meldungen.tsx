/** Profil › Meine Meldungen (F-CHAT-08 AK7): eigene Meldungen mit Stand und Ergebnis, ohne Details zu Maßnahmen. */
import { fmtDay, REPORT_REASON_LABEL, reportStatusText } from '@clubforge/core';

import { useMyReports } from '../../src/data';
import { FS } from '../../src/ui/fonts';
import { Card, DetailScreen, EmptyState, Muted, StatusPill, Text } from '../../src/ui/kit';
import { useTheme } from '../../src/ui/theme';

export default function MyReports() {
  const t = useTheme();
  const { data } = useMyReports();
  return (
    <DetailScreen testID="my-reports" title="Meine Meldungen" back="/profil">
      {data.length === 0 ? (
        <EmptyState>Du hast noch nichts gemeldet.</EmptyState>
      ) : (
        data.map((r) => {
          const done = r.status === 'dismissed' || r.status === 'actioned';
          return (
            <Card key={r.id} testID={`my-report-${r.target_id}`} style={{ maxWidth: 720, gap: 6 }}>
              <Text numberOfLines={2} style={{ fontSize: FS.md, color: t.text }}>
                {r.target_type === 'member_profile'
                  ? `Profil von ${r.target_text ?? 'unbekannt'}`
                  : r.target_text || (r.target_type === 'news_post' ? 'Neuigkeit' : r.target_type === 'attachment' ? 'Anhang' : 'Nachricht')}
              </Text>
              <Muted>
                {REPORT_REASON_LABEL[r.reason] ?? r.reason} · gemeldet am {fmtDay(r.created_at)}
              </Muted>
              <StatusPill testID="my-report-status" label={reportStatusText(r.status, r.outcome)} color={done ? t.going : t.maybe} />
            </Card>
          );
        })
      )}
    </DetailScreen>
  );
}
