import { v5, v7 } from 'uuid';

/** Gleicher Namensraum wie server/clubforge/ids.py: deterministische IDs ergeben auf Gerät und Server dieselbe ID. */
export const NAMESPACE = '6f2b8d0e-3c1a-4e57-9a51-0c1f0b7d2a10';

export const uuid7 = (): string => v7();

export const stableId = (...parts: string[]): string => v5(parts.join('/'), NAMESPACE);
