/** Die native App ist schon installiert und bringt ihre Hülle selbst mit; hier nur die Platzhalter zu pwa.web.ts. */
import type { InstallOffer } from './pwa-types';

export type { InstallOffer };

export function startShell(): void {}
export function holdUpdate(_why: string, _on: boolean): void {}
export const useShellUpdate = (): { ready: boolean; reload: () => void } => ({ ready: false, reload: () => {} });
export const useInstallOffer = (): { offer: InstallOffer; install: () => Promise<void> } => ({ offer: 'none', install: async () => {} });
export function setAppBadge(_count: number): void {}
