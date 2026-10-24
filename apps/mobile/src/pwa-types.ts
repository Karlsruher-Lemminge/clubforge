/** Gemeinsame Typen der installierbaren Web-App (pwa.web.ts) und des Platzhalters der App (pwa.native.ts). */

/**
 * prompt: Chrome/Edge bieten die Installation an (`beforeinstallprompt`); safari-mac: Safari am Mac kann über
 * „Ablage › Zum Dock hinzufügen“ installieren; none: schon installiert, oder der Browser kann es nicht.
 */
export type InstallOffer = 'prompt' | 'safari-mac' | 'none';
