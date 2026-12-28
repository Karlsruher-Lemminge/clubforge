/**
 * Zeichen in den Listen der Chats und Gruppen: am Bild, was es ist (Person, Schloss, Raute), hinter dem Namen, was dort
 * gerade gilt (stumm, nur Admins schreiben, Nachrichten löschen sich). Offene Gruppen bleiben ohne, damit die Ausnahmen auffallen.
 */
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { useI18n } from '../i18n';
import { BellOff, type IconType, Megaphone, Timer } from './icons';
import { useTheme } from './theme';

/** Bild mit Zeichen unten rechts. Vorgelesen wird es über die Beschriftung des Bildes. */
export function Marked({ icon: Icon, children }: { icon?: IconType | null; children: ReactNode }) {
  const t = useTheme();
  if (!Icon) return children;
  return (
    <View>
      {children}
      <View
        testID="picture-mark"
        style={{ position: 'absolute', right: -5, bottom: -5, width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: t.border, backgroundColor: t.surface, alignItems: 'center', justifyContent: 'center' }}
      >
        <Icon size={13} color={t.text} strokeWidth={2.2} />
      </View>
    </View>
  );
}

const STATES = { muted: BellOff, admins: Megaphone, ttl: Timer } as const;
const LABEL = { muted: 'chat.mark.muted', admins: 'chat.mark.admins', ttl: 'chat.mark.ttl' } as const;

/** Höchstens zwei: Mehr drängte den Namen aus der Zeile. */
export function StateMarks({ muted, admins, ttl }: { muted?: boolean; admins?: boolean; ttl?: boolean }) {
  const t = useTheme();
  const { t: tr } = useI18n();
  const on = { muted, admins, ttl };
  return (Object.keys(STATES) as (keyof typeof STATES)[])
    .filter((k) => on[k])
    .slice(0, 2)
    .map((k) => {
      const Icon = STATES[k];
      return (
        <View key={k} testID={`mark-${k}`} accessible accessibilityRole="image" accessibilityLabel={tr(LABEL[k])} style={{ flexShrink: 0 }}>
          <Icon size={15} color={t.muted} strokeWidth={2} />
        </View>
      );
    });
}
