/**
 * Register der Abschnitte auf „Heute“ und unter „Verein“ (Entwurf Startseite § 8): stabile Kennungen in der
 * Standardreihenfolge. Die Einstellung dazu (`layout` in der Vereinskonfiguration) kommt mit den Plugins; ohne sie gilt
 * die Reihenfolge hier.
 */
export interface LayoutBlock {
  id: string;
  /** steht immer an seiner Stelle */
  fixed?: boolean;
  /** lässt sich nicht ausblenden */
  required?: boolean;
}

export interface BlockLayout {
  order?: string[];
  hidden?: string[];
}

export const HOME_BLOCKS = [
  { id: 'hints', fixed: true, required: true },
  { id: 'next', fixed: true, required: true },
  { id: 'answers', required: true },
  { id: 'news' },
  { id: 'apps' },
] as const satisfies readonly LayoutBlock[];

export const CLUB_BLOCKS = [
  { id: 'groups', required: true },
  { id: 'members', required: true },
  { id: 'news' },
  { id: 'apps' },
  { id: 'pages', required: true },
  { id: 'admin', required: true },
] as const satisfies readonly LayoutBlock[];

export type HomeBlock = (typeof HOME_BLOCKS)[number]['id'];
export type ClubBlock = (typeof CLUB_BLOCKS)[number]['id'];

/**
 * Kennungen in der Reihenfolge der Anzeige. Unbekannte und doppelte fallen weg; ein Abschnitt, den die Einstellung nicht
 * nennt (neu dazugekommen), steht hinter allem, was im Standard vor ihm kommt.
 */
export function layoutBlocks<T extends string>(blocks: readonly (LayoutBlock & { id: T })[], layout: BlockLayout = {}): T[] {
  const out: T[] = blocks.filter((b) => b.fixed).map((b) => b.id);
  for (const id of layout.order ?? []) {
    const b = blocks.find((x) => x.id === id);
    if (b && !out.includes(b.id)) out.push(b.id);
  }
  blocks.forEach((b, i) => {
    if (!out.includes(b.id)) out.splice(Math.max(-1, ...blocks.slice(0, i).map((p) => out.indexOf(p.id))) + 1, 0, b.id);
  });
  return out.filter((id) => !layout.hidden?.includes(id) || blocks.find((b) => b.id === id)?.required);
}
