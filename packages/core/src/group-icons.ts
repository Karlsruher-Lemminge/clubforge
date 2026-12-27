/**
 * Symbole der Gruppen (F-RUD-05). Die ersten stehen direkt im Formular, die übrigen findet die Suche über Namen und Suchwörter
 * im Katalog (`rudel.icons`, `rudel.iconWords`). Deutsche Schlüssel gab es von Anfang an oder sie sind selbst gezeichnet
 * (`ui/group-icon.tsx`), alle anderen heißen wie in lucide. Der Server prüft nur die Form (`rudel.py: ICON`): Ein Symbol mehr
 * braucht kein Update des Servers, und eine ältere App zeigt statt eines unbekannten die Buchstaben.
 */
/** Kein Symbol gewählt: Die Kachel zeigt die Anfangsbuchstaben, sonst sähen alle Gruppen ohne Symbol gleich aus. */
export const NO_GROUP_ICON = 'allgemein';

export const GROUP_ICONS_FIRST: readonly string[] = [
  'allgemein', 'schwimmen', 'rad', 'laufen', 'triathlon', 'langlauf', 'skiroller', 'kraft', 'volleyball', 'trophy', 'timer', 'route', 'mountain',
  'tree-palm', 'leaf', 'flower-2', 'users', 'vorstand', 'clipboard-list', 'shield-check', 'id-card', 'wallet', 'hand-coins', 'handshake', 'store',
  'package', 'shirt', 'megaphone', 'newspaper', 'laptop', 'coffee', 'party-popper', 'tent', 'heart-pulse', 'graduation-cap', 'music', 'wrench',
];

export const GROUP_ICONS: readonly string[] = [
  ...GROUP_ICONS_FIRST,
  'piggy-bank', 'banknote', 'receipt', 'credit-card', 'calculator', 'shopping-cart', 'shopping-bag', 'tag', 'gift', 'flower', 'sprout', 'recycle',
  'trees', 'tree-pine', 'sun', 'snowflake', 'cloud-rain', 'umbrella', 'rainbow', 'moon', 'star', 'sparkles', 'flame', 'flame-kindling', 'droplets',
  'waves', 'waves-ladder', 'sailboat', 'ship', 'anchor', 'fish', 'mountain-snow', 'backpack', 'compass', 'map', 'map-pin', 'footprints', 'signpost',
  'binoculars', 'globe', 'plane', 'train-front', 'bus', 'car', 'truck', 'motorbike', 'caravan', 'luggage', 'hotel', 'bed', 'clock', 'hourglass',
  'calendar-days', 'calendar-heart', 'medal', 'award', 'crown', 'target', 'bow-arrow', 'goal', 'flag', 'flag-triangle-right', 'biceps-flexed',
  'activity', 'gauge', 'zap', 'rocket', 'swords', 'shield', 'life-buoy', 'siren', 'fire-extinguisher', 'ambulance', 'stethoscope', 'pill', 'bandage',
  'accessibility', 'baby', 'blocks', 'toy-brick', 'puzzle', 'gamepad-2', 'dices', 'spade', 'chess-knight', 'user-plus', 'heart', 'heart-handshake',
  'hand-heart', 'hand-helping', 'smile', 'laugh', 'cake', 'balloon', 'drama', 'guitar', 'drum', 'piano', 'mic', 'headphones', 'palette', 'paintbrush',
  'scissors', 'spool', 'camera', 'video', 'clapperboard', 'image', 'radio', 'podcast', 'rss', 'messages-square', 'message-circle',
  'circle-question-mark', 'lightbulb', 'info', 'beer', 'wine', 'martini', 'utensils', 'chef-hat', 'pizza', 'soup', 'salad', 'apple', 'carrot',
  'croissant', 'ice-cream-cone', 'cookie', 'glasses', 'watch', 'gem', 'dog', 'cat', 'bird', 'rabbit', 'squirrel', 'rat', 'turtle', 'snail', 'bug',
  'paw-print', 'egg', 'bone', 'tractor', 'wheat', 'shovel', 'hammer', 'drill', 'construction', 'hard-hat', 'cog', 'key', 'lock', 'house', 'warehouse',
  'school', 'university', 'church', 'castle', 'building-2', 'factory', 'book-open', 'library', 'notebook-pen', 'pencil', 'file-text', 'folder',
  'archive', 'clipboard-check', 'list-checks', 'kanban', 'presentation', 'chart-line', 'chart-column', 'scale', 'gavel', 'vote', 'contact', 'phone',
  'mail', 'smartphone', 'monitor', 'printer', 'server', 'code', 'bot', 'cpu', 'wifi', 'plug', 'battery-charging', 'layers', 'box', 'atom',
  'flask-conical', 'microscope', 'telescope', 'brain', 'eye', 'ear', 'hand', 'hand-metal', 'thumbs-up', 'ticket', 'roller-coaster', 'ferris-wheel',
  'sofa', 'lamp', 'shower-head', 'traffic-cone', 'venetian-mask', 'hash', 'infinity',
];

const fold = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss');

/** Symbole, bei denen jedes Wort der Suche am Anfang eines Namens oder Suchworts steht; Treffer im Namen zuerst. */
export function findGroupIcons(query: string, name: (key: string) => string, words: (key: string) => string): string[] {
  const asked = fold(query).split(/[\s,]+/).filter(Boolean);
  if (!asked.length) return [...GROUP_ICONS];
  const hits = (text: string) => {
    const parts = fold(text).split(/[\s,-]+/);
    return asked.every((q) => parts.some((p) => p.startsWith(q)));
  };
  const named = GROUP_ICONS.filter((k) => hits(name(k)));
  return [...named, ...GROUP_ICONS.filter((k) => !named.includes(k) && hits(`${name(k)} ${words(k)} ${k}`))];
}
