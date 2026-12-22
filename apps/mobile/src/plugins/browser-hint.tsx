/** Apps und Desktop betten fremden Code nicht ein (Entwurf § 7.3). Den Weg in den Browser mit Einmal-Code baut Strang 2c. */
import { useI18n } from '../i18n';
import { EmptyState } from '../ui/kit';
import type { PluginFrameProps } from './types';

export function PluginFrame(_: PluginFrameProps) {
  const { t: tr } = useI18n();
  return <EmptyState testID="plugin-browser-only">{tr('plugins.page.browserOnly')}</EmptyState>;
}
