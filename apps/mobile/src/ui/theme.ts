import { useColorScheme } from 'react-native';

import { CLUB } from '../config';

export interface Theme {
  dark: boolean;
  bg: string;
  surface: string;
  surface2: string;
  text: string;
  muted: string;
  border: string;
  primary: string;
  onPrimary: string;
  accent: string;
  going: string;
  maybe: string;
  declined: string;
  waitlist: string;
  danger: string;
}

const light: Theme = {
  dark: false,
  bg: '#f4f7fb',
  surface: '#ffffff',
  surface2: '#eaf1f8',
  text: '#0d1b2a',
  muted: '#5b6b7c',
  border: '#d8e1ea',
  primary: CLUB.primary,
  onPrimary: '#ffffff',
  accent: CLUB.accent,
  going: '#1f8a4c',
  maybe: '#b7791f',
  declined: '#9aa5b1',
  waitlist: '#7c3aed',
  danger: '#c53030',
};

const dark: Theme = {
  dark: true,
  bg: CLUB.dark,
  surface: '#0b2747',
  surface2: '#123359',
  text: '#e8f1fa',
  muted: '#9db3c8',
  border: '#1d406a',
  primary: CLUB.accent,
  onPrimary: CLUB.dark,
  accent: CLUB.accent,
  going: '#48bb78',
  maybe: '#ecc94b',
  declined: '#718096',
  waitlist: '#b794f4',
  danger: '#fc8181',
};

export function useTheme(): Theme {
  return useColorScheme() === 'dark' ? dark : light;
}

export const statusColor = (t: Theme, s?: string | null) =>
  s === 'going' ? t.going : s === 'maybe' ? t.maybe : s === 'waitlist' ? t.waitlist : s === 'declined' ? t.declined : t.border;

export const FONT = {
  heading: { fontWeight: '700' as const, letterSpacing: 0.2 },
};
