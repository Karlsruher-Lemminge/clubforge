/**
 * Typprüfung: Die Desktop-Fassungen (`.desktop.ts`, Metro-Auflösung in metro.config.js) müssen alles liefern, was die
 * Web-Fassung exportiert, mit verträglichen Typen. Wird nie gebündelt, nur von `tsc` gelesen.
 */
import * as authDesktop from '../auth/auth.desktop';
import type * as authWeb from '../auth/auth.web';
import * as storeDesktop from '../clubs/store.desktop';
import type * as storeWeb from '../clubs/store.web';
import * as dbDesktop from '../db/powersync.desktop';
import type * as dbWeb from '../db/powersync.web';
import * as pluginDesktop from '../plugins/frame.desktop';
import type * as pluginWeb from '../plugins/frame.web';
import * as openDesktop from '../plugins/open-browser.desktop';
import type * as openWeb from '../plugins/open-browser';
import * as shellDesktop from '../desktop-shell.desktop';
import type * as shellWeb from '../desktop-shell.web';
import * as printDesktop from '../print.desktop';
import type * as printWeb from '../print.web';
import * as pushDesktop from '../push.desktop';
import type * as pushWeb from '../push.web';
import * as pwaDesktop from '../pwa.desktop';
import type * as pwaWeb from '../pwa.web';

export const parity: [typeof authWeb, typeof storeWeb, typeof dbWeb, typeof pushWeb, typeof pwaWeb, typeof pluginWeb, typeof openWeb, typeof printWeb] = [
  authDesktop,
  storeDesktop,
  dbDesktop,
  pushDesktop,
  pwaDesktop,
  pluginDesktop,
  openDesktop,
  printDesktop,
];
// Die Desktop-Bausteine liefern Inhalt, die leeren Fassungen nur `null`: gleiche Namen genügen
export const shellNames: (keyof typeof shellWeb)[] = Object.keys(shellDesktop) as (keyof typeof shellDesktop)[];
