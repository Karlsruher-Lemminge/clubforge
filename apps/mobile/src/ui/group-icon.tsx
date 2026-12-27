/**
 * Kachel einer Gruppe: ihr eigenes Bild (F-RUD-05 AK5), sonst ihr Symbol auf ihrer Farbe, ohne Symbol die
 * Anfangsbuchstaben (`GROUP_ICONS` in core); die bleiben auch, solange das Bild lädt oder fehlt. Die Symbole
 * kommen aus lucide, das die App ohnehin ganz mitbringt (`icons.tsx`); Sportarten, die dort fehlen, sind hier gezeichnet,
 * im selben Raster (24 × 24, runde Linien).
 */
import { GROUP_ICONS, NO_GROUP_ICON } from '@clubforge/core';
import * as L from 'lucide-react-native';

import { useGroupImage } from '../attachment-context';
import { useGroupIconKey } from '../group-tones';
import type { IconType } from './icons';
import { Avatar } from './kit';

type Shape = ['path', { d: string }] | ['circle', { cx: string; cy: string; r: string }];
const draw = L.createLucideIcon as unknown as (name: string, node: [string, Record<string, string>][]) => IconType;
const own = (name: string, shapes: Shape[]) => draw(name, shapes.map(([tag, attrs], i) => [tag, { ...attrs, key: `${i}` }]));
const line = (d: string): Shape => ['path', { d }];
const dot = (cx: number, cy: number, r: number): Shape => ['circle', { cx: `${cx}`, cy: `${cy}`, r: `${r}` }];

const WATER = line('M2 18.5c1.7 0 1.7 1.5 3.3 1.5s1.7-1.5 3.3-1.5S10.3 20 12 20s1.7-1.5 3.3-1.5S17 20 18.7 20s1.7-1.5 3.3-1.5');
const DRAWN: Record<string, IconType> = {
  schwimmen: own('schwimmen', [dot(17.5, 10.5, 2), line('M5 14.5l6.5-4.5-3-3 4.5-1.5'), line('M11.5 10l3.5 4.5'), WATER]),
  laufen: own('laufen', [dot(14.5, 4.5, 2), line('M6.5 11l2.5-3 4 .5-2.5 5.5 3.5 2.5-.5 4.5'), line('M13 8.5l2 3 3 .5'), line('M10 15l-1.5 3-4.5.5')]),
  langlauf: own('langlauf', [
    dot(13.5, 4, 2),
    line('M11.5 8L9.5 13l3.5 2.5.5 4'),
    line('M9.3 14L7.5 17l-3 2'),
    line('M11.5 8l3 2.5 3-.5L20 18'),
    line('M11 8.5L7.5 10 4 16'),
    line('M2.5 21.5h16.5l2.5-1.5'),
  ]),
  skiroller: own('skiroller', [
    dot(13.5, 4, 2),
    line('M11.5 8L9.5 12.5l3.5 2.5.5 3'),
    line('M9.3 13.5L7.5 16l-2 2'),
    line('M11.5 8l3 2.5 3-.5L20 17'),
    line('M11 8.5L7.5 10 4 15'),
    line('M4 18.5h16'),
    dot(6, 20.7, 1.3),
    dot(18, 20.7, 1.3),
  ]),
  triathlon: own('triathlon', [dot(6.8, 8, 4.3), dot(6.8, 8, 0.6), line('M14 5v7h8c0-2.2-1.3-2.8-3.3-3.3L16.5 5z'), WATER]),
};
/** Schlüssel von früher, die in lucide anders heißen */
const NAMES: Record<string, string> = { rad: 'bike', kraft: 'dumbbell', vorstand: 'landmark' };

const pascal = (key: string) => key.replace(/(^|-)([a-z0-9])/g, (_, __, c: string) => c.toUpperCase());
const KNOWN = new Set(GROUP_ICONS);

/** `null`: kein Symbol gewählt oder eines aus einer neueren App. */
export function groupIcon(key: string | null | undefined): IconType | null {
  if (!key || key === NO_GROUP_ICON || !KNOWN.has(key)) return null;
  return DRAWN[key] ?? (L as unknown as Record<string, IconType | undefined>)[pascal(NAMES[key] ?? key)] ?? null;
}

interface GroupAvatarProps {
  id?: string | null;
  name: string | null | undefined;
  color: string | null | undefined;
  size: number;
  /** Nur im Formular, wo das gewählte Symbol noch nicht gespeichert ist */
  icon?: string;
  /** Ebenso das eigene Bild: `uri` auf dem Gerät, `hidden` nach dem Entfernen */
  image?: { uri: string | null; hidden: boolean };
}

export function GroupAvatar({ id, name, color, icon, size, image }: GroupAvatarProps) {
  const saved = useGroupIconKey(id);
  const own = useGroupImage(id);
  return <Avatar square name={name} color={color} icon={groupIcon(icon ?? saved) ?? undefined} iconScale={0.56} size={size} imageId={image?.hidden ? null : own} imageUri={image?.uri} />;
}
