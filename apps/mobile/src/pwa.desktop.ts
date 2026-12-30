/**
 * Desktop-App: Die Hülle bringt die Oberfläche selbst mit, ein Service Worker für Offline-Start und Updates entfällt
 * (Updates kommen mit der App). Der Zähler am Symbol geht an das Dock bzw. die Taskleiste.
 */
import { setBadge } from './desktop/bridge';
import type { InstallOffer } from './pwa-types';

export type { InstallOffer };

export function startShell(): void {}
export function holdUpdate(_why: string, _on: boolean): void {}
export const useShellUpdate = (): { ready: boolean; reload: () => void } => ({ ready: false, reload: () => {} });
export const useInstallOffer = (): { offer: InstallOffer; install: () => Promise<void> } => ({ offer: 'none', install: async () => {} });

export function setAppBadge(count: number): void {
  void setBadge(Math.max(0, count));
}
