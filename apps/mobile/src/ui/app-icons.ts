/** Symbole, die ein Admin für eine App wählt (`APP_ICONS`): eine feste Liste, kein Bild von fremden Servern. */
import type { AppIcon } from '@clubforge/core';

import { AppWindow, BookOpen, CalendarDays, Camera, ChartColumn, Dumbbell, Folder, Globe, type IconType, MessageCircle, Wallet } from './icons';

export const APP_ICON: Record<AppIcon, IconType> = {
  app: AppWindow,
  calendar: CalendarDays,
  wallet: Wallet,
  folder: Folder,
  book: BookOpen,
  message: MessageCircle,
  chart: ChartColumn,
  globe: Globe,
  dumbbell: Dumbbell,
  camera: Camera,
};
