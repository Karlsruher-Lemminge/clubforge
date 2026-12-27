import type { InstalledPlugin, PluginPage } from '@clubforge/core';

export interface PluginFrameProps {
  plugin: InstalledPlugin;
  page: Extract<PluginPage, { kind: 'app' }>;
  /** Anzeigename in der Sprache der Person */
  name: string;
  title: string;
  /** Rohwert aus `?target=` */
  target?: unknown;
}
