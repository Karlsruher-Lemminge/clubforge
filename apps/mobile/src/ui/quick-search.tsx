/**
 * Schnellsuche am Rechner (Startseiten-Entwurf § 6): ⌘K bzw. Strg+K öffnet die Suche als Fenster über der Seite. Hier stehen
 * Kürzel, Zustand und der Knopf für den Kopf; der Inhalt (`quick-search-dialog.tsx`) entsteht erst beim Öffnen, damit ohne
 * offene Suche keine Abfrage läuft. Auf Geräten ohne Rechner-Tastatur (native Apps) gibt es sie nicht, dort bleibt `/search`.
 */
import { DESKTOP_MIN, isApple, isQuickKey } from '@clubforge/core';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, useWindowDimensions } from 'react-native';

import { useI18n } from '../i18n';
import { FS } from './fonts';
import { Search } from './icons';
import { NarrowPane, Text } from './kit';
import { QuickSearchDialog } from './quick-search-dialog';
import { focusRing, INPUT_RADIUS, useTheme } from './theme';

const WEB = Platform.OS === 'web';

const apple = (): boolean => {
  if (!WEB || typeof navigator === 'undefined') return false;
  const ua = (navigator as { userAgentData?: { platform?: string } }).userAgentData;
  return isApple(ua?.platform || navigator.platform || '');
};

const QuickSearch = createContext<{ open: () => void } | null>(null);

/** Schnellsuche öffnen; null, wo es sie nicht gibt. */
export const useQuickSearch = () => useContext(QuickSearch);

export function QuickSearchProvider({ children }: { children: ReactNode }) {
  const [visible, setVisible] = useState(false);
  const shown = useRef(false);
  // Selbst gemerkt: der Fokusfang von react-native-web merkt sich das Element erst, wenn das Suchfeld den Fokus schon hat
  const opener = useRef<HTMLElement | null>(null);

  const open = useCallback(() => {
    if (shown.current) return;
    opener.current = document.activeElement as HTMLElement | null;
    shown.current = true;
    setVisible(true);
  }, []);
  const close = useCallback(() => {
    if (!shown.current) return;
    shown.current = false;
    setVisible(false);
    // Nach dem Abbau des Fensters; ist das Element mit seiner Seite verschwunden, bleibt der Fokus bei der neuen Seite
    requestAnimationFrame(() => {
      if (!shown.current && opener.current?.isConnected) opener.current.focus();
    });
  }, []);

  useEffect(() => {
    if (!WEB) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.isComposing || !e.key || !isQuickKey(e, apple())) return;
      // Sonst springt der Browser in seine eigene Suchleiste
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if (shown.current) close();
      // Über einem anderen Dialog nicht: dessen Eingaben und Fokus blieben sonst dahinter liegen
      else if (!document.querySelector('[aria-modal="true"]')) open();
    };
    // Capture-Phase: Textfelder von react-native-web halten Tastendrücke auf (stopPropagation)
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, close]);

  const value = useMemo(() => (WEB ? { open } : null), [open]);
  return (
    <QuickSearch.Provider value={value}>
      {children}
      {visible ? <QuickSearchDialog onClose={close} /> : null}
    </QuickSearch.Provider>
  );
}

/**
 * Such-Knopf mit Kürzel für den Kopf einer Seite; nur ab Desktop-Breite, schmaler steht dort schon die Lupe. In der Liste
 * einer zweispaltigen Seite nur das Symbol, sonst bliebe neben den Aktionen kein Platz für den Titel.
 */
export function QuickSearchButton() {
  const t = useTheme();
  const { t: tr } = useI18n();
  const search = useQuickSearch();
  const { width } = useWindowDimensions();
  const compact = useContext(NarrowPane);
  if (!search || width < DESKTOP_MIN) return null;
  const mac = apple();
  return (
    <Pressable
      testID="quick-search-open"
      accessibilityRole="button"
      accessibilityLabel={tr('quick.title')}
      {...({ 'aria-haspopup': 'dialog', 'aria-keyshortcuts': mac ? 'Meta+K' : 'Control+K' } as object)}
      onPress={search.open}
      style={({ pressed, ...s }) => [
        // `marginLeft: 'auto'`: rutscht der Knopf in schmalen Fenstern in die zweite Zeile, bleibt er rechts
        { marginLeft: 'auto', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10, minHeight: 44, minWidth: 44, paddingHorizontal: compact ? 0 : 14, borderRadius: INPUT_RADIUS, borderWidth: 1, borderColor: t.border },
        (s as { focused?: boolean }).focused && focusRing(t),
        pressed && { opacity: 0.8 },
      ]}
    >
      <Search size={18} color={t.muted} strokeWidth={2} />
      {compact ? null : (
        <>
          <Text style={{ fontSize: FS.md, fontWeight: '700', color: t.text }}>{tr('quick.open')}</Text>
          <Text style={{ fontSize: FS.sm, color: t.muted }}>{tr(mac ? 'quick.keyApple' : 'quick.keyOther')}</Text>
        </>
      )}
    </Pressable>
  );
}
