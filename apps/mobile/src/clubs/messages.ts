/** Texte zu `ClubError`: verständlich, ohne Technik. Ohne Hook, wie `loginErrorText`. */
import { type ClubErrorCode, translate } from '@clubforge/core';

import { activeLocale } from '../locale-active';

export function clubErrorText(code: ClubErrorCode): string {
  return translate(activeLocale(), `auth.club.${code}`);
}
