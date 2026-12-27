/** Benachrichtigungen in einer Zeile („Das Wichtigste, Ruhezeit ab 22:00“) und die Regeln, die der Verein gerade nutzt. */
import { dateLocale, detectLevel, fmtWall, type MatrixGroup, type MatrixRow, matrixWithDefaults, type ModuleKey, NOTIFICATION_MATRIX } from '@clubforge/core';

import { useClubConfig, useModules } from './club-config';
import { useNotificationPrefs, useQuietHours } from './data';
import { useI18n } from './i18n';

const GROUP_MODULE: Partial<Record<MatrixGroup, ModuleKey>> = { rides: 'rides', polls: 'polls', news: 'news' };
const RULE_MODULE: Record<string, ModuleKey> = { integration_notice: 'integrations', plugin_message: 'integrations' };

/** Alle Regeln mit den Standardkanälen des Vereins; `matrix` ohne die ausgeschalteter Module. */
export function useNotificationMatrix(): { all: MatrixRow[]; matrix: MatrixRow[] } {
  const modules = useModules();
  const all = matrixWithDefaults(NOTIFICATION_MATRIX, useClubConfig());
  const matrix = all.filter((r) => {
    const m = RULE_MODULE[r.key] ?? GROUP_MODULE[r.group];
    return !m || modules[m];
  });
  return { all, matrix };
}

export function useNotificationSummary(): { text: string; isLoading: boolean } {
  const { t: tr, locale } = useI18n();
  const { matrix } = useNotificationMatrix();
  const { data, isLoading } = useNotificationPrefs();
  const quiet = useQuietHours();
  const level = detectLevel(matrix, data);
  const name = tr(level ? `notify.level.${level}.title` : 'notify.level.custom');
  return { text: quiet.enabled ? tr('profile.notificationsQuiet', { level: name, from: fmtWall(quiet.start, dateLocale(locale)) }) : name, isLoading };
}
