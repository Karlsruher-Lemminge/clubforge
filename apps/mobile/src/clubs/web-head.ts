/**
 * Web: Seitentitel, Tab-Symbol und Themenfarbe kommen zur Laufzeit aus dem Manifest des Vereins (dasselbe Image für
 * jeden Verein). Ohne Manifest bleiben die Werte aus dem Export stehen. Nativ ohne Wirkung.
 */
import type { ClubManifest } from '@clubforge/core';
import { useEffect } from 'react';
import { Platform } from 'react-native';

function setHead(selector: string, create: () => HTMLElement, set: (el: HTMLElement) => void) {
  let el = document.head.querySelector<HTMLElement>(selector);
  if (!el) {
    el = create();
    document.head.appendChild(el);
  }
  set(el);
}

export function useWebHead(manifest: ClubManifest | null) {
  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined' || !manifest) return;
    document.title = manifest.club.name;
    setHead('meta[name="theme-color"]', () => Object.assign(document.createElement('meta'), { name: 'theme-color' }), (el) =>
      el.setAttribute('content', manifest.theme.light.navy),
    );
    if (manifest.club.favicon) {
      const href = manifest.club.favicon;
      setHead('link[rel="icon"]', () => Object.assign(document.createElement('link'), { rel: 'icon' }), (el) => {
        el.setAttribute('href', href);
        el.removeAttribute('type');
      });
    }
  }, [manifest]);
}
