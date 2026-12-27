/** Profil › Meine Meldungen (F-CHAT-08 AK7): eigene Meldungen mit Stand und Ergebnis, ohne Details zu Maßnahmen. */
import { dateLocale, fmtDay, reportStatusText, reportWithoutReviewer } from '@clubforge/core';
import { router } from 'expo-router';
import { View } from 'react-native';

import { useMyReports } from '../../src/data';
import { useI18n } from '../../src/i18n';
import { FS } from '../../src/ui/fonts';
import { FileText, Flag, type IconType, MessageCircle, Newspaper, Paperclip, User } from '../../src/ui/icons';
import { Button, DetailScreen, EmptyState, Tag, Text } from '../../src/ui/kit';
import { IconTile, Panel } from '../../src/ui/profile-kit';
import { NoReviewerHint } from '../../src/ui/report';
import { useTheme } from '../../src/ui/theme';

type Tr = ReturnType<typeof useI18n>['t'];

function reportTitle(tr: Tr, targetType: string, targetText: string | null): string {
  if (targetType === 'member_profile') return tr('profile.reports.profileOf', { name: targetText ?? tr('profile.reports.unknown') });
  if (targetText) return targetText;
  if (targetType === 'news_post') return tr('profile.reports.news');
  if (targetType === 'attachment') return tr('profile.reports.attachment');
  return tr('profile.reports.message');
}

const TARGET_ICON: Record<string, IconType> = { member_profile: User, news_post: Newspaper, attachment: Paperclip, message: MessageCircle };

export default function MyReports() {
  const t = useTheme();
  const { t: tr, locale } = useI18n();
  const { data } = useMyReports();
  const dl = dateLocale(locale);
  return (
    <DetailScreen testID="my-reports" title={tr('profile.reportsOpen')} back="/profile">
      <View style={{ maxWidth: 800, width: '100%', gap: 10 }}>
        <Text style={{ fontSize: FS.md - 1, color: t.muted, lineHeight: 21, marginBottom: 6 }}>{tr('profile.reports.intro')}</Text>
        {data.length === 0 ? (
          <EmptyState icon={Flag} title={tr('profile.reports.empty')} />
        ) : (
          data.map((r) => {
            const done = r.status === 'dismissed' || r.status === 'actioned';
            return (
              <Panel key={r.id} testID={`my-report-${r.target_id}`} style={{ padding: 14, gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                  <IconTile icon={TARGET_ICON[r.target_type] ?? FileText} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text numberOfLines={2} style={{ fontSize: FS.lg - 1, fontWeight: '700', color: t.text }}>
                      {reportTitle(tr, r.target_type, r.target_text)}
                    </Text>
                    <Text style={{ fontSize: FS.md - 1, color: t.text }}>{tr(`moderation.reason.${r.reason}`, undefined, r.reason)}</Text>
                    <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr('profile.reports.on', { day: fmtDay(r.created_at, dl) })}</Text>
                  </View>
                  <Tag
                    testID="my-report-status"
                    label={reportStatusText(r.status, r.outcome, locale, r.decidable)}
                    tone={!done ? 'signal' : r.status === 'actioned' ? 'chip' : 'outline'}
                  />
                </View>
                {reportWithoutReviewer(r.status, r.decidable) ? <NoReviewerHint /> : null}
              </Panel>
            );
          })
        )}
        <Text style={{ fontSize: FS.sm, color: t.muted, lineHeight: 19, marginTop: 8 }}>{tr('profile.reports.howTo')}</Text>
        <View style={{ alignSelf: 'flex-start' }}>
          <Button kind="ghost" testID="my-reports-rules" style={{ paddingHorizontal: 0 }} label={tr('profile.help')} onPress={() => router.push('/profile/rules' as never)} />
        </View>
      </View>
    </DetailScreen>
  );
}
