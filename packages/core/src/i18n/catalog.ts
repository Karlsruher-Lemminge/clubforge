/**
 * Gebündelte Kataloge. Metro kennt kein `import.meta.glob`, deshalb steht jeder Namensraum hier.
 * Neue Datei: Import ergänzen. Inhalte ändern die jeweiligen JSON-Dateien.
 */
import deAdmin from './messages/de/admin.json';
import deAppAccount from './messages/de/appAccount.json';
import deAttachments from './messages/de/attachments.json';
import deAttendance from './messages/de/attendance.json';
import deAuth from './messages/de/auth.json';
import deCalendar from './messages/de/calendar.json';
import deChat from './messages/de/chat.json';
import deContent from './messages/de/content.json';
import deCommon from './messages/de/common.json';
import deDiag from './messages/de/diag.json';
import deDirectory from './messages/de/directory.json';
import deErrors from './messages/de/errors.json';
import deGuests from './messages/de/guests.json';
import deHome from './messages/de/home.json';
import deLanguage from './messages/de/language.json';
import deMaintenance from './messages/de/maintenance.json';
import deMaps from './messages/de/maps.json';
import deModeration from './messages/de/moderation.json';
import deNav from './messages/de/nav.json';
import deNews from './messages/de/news.json';
import deNotify from './messages/de/notify.json';
import deOnboarding from './messages/de/onboarding.json';
import dePluginBlocks from './messages/de/plugin-blocks.json';
import deApps from './messages/de/apps.json';
import dePersonal from './messages/de/personal.json';
import dePlugins from './messages/de/plugins.json';
import dePolls from './messages/de/polls.json';
import deProfile from './messages/de/profile.json';
import deQuick from './messages/de/quick.json';
import deRides from './messages/de/rides.json';
import deRudel from './messages/de/rudel.json';
import deSearch from './messages/de/search.json';
import deShare from './messages/de/share.json';
import enAdmin from './messages/en/admin.json';
import enAppAccount from './messages/en/appAccount.json';
import enAttachments from './messages/en/attachments.json';
import enAttendance from './messages/en/attendance.json';
import enAuth from './messages/en/auth.json';
import enCalendar from './messages/en/calendar.json';
import enChat from './messages/en/chat.json';
import enContent from './messages/en/content.json';
import enCommon from './messages/en/common.json';
import enDiag from './messages/en/diag.json';
import enDirectory from './messages/en/directory.json';
import enErrors from './messages/en/errors.json';
import enGuests from './messages/en/guests.json';
import enHome from './messages/en/home.json';
import enLanguage from './messages/en/language.json';
import enMaintenance from './messages/en/maintenance.json';
import enMaps from './messages/en/maps.json';
import enModeration from './messages/en/moderation.json';
import enNav from './messages/en/nav.json';
import enNews from './messages/en/news.json';
import enNotify from './messages/en/notify.json';
import enOnboarding from './messages/en/onboarding.json';
import enPluginBlocks from './messages/en/plugin-blocks.json';
import enApps from './messages/en/apps.json';
import enPersonal from './messages/en/personal.json';
import enPlugins from './messages/en/plugins.json';
import enPolls from './messages/en/polls.json';
import enProfile from './messages/en/profile.json';
import enQuick from './messages/en/quick.json';
import enRides from './messages/en/rides.json';
import enRudel from './messages/en/rudel.json';
import enSearch from './messages/en/search.json';
import enShare from './messages/en/share.json';

import type { CatalogNode, Locale } from './index';

const de = {
  common: deCommon,
  nav: deNav,
  errors: deErrors,
  language: deLanguage,
  auth: deAuth,
  calendar: deCalendar,
  chat: deChat,
  content: deContent,
  rudel: deRudel,
  diag: deDiag,
  directory: deDirectory,
  news: deNews,
  profile: deProfile,
  quick: deQuick,
  admin: deAdmin,
  rides: deRides,
  polls: dePolls,
  pluginBlocks: dePluginBlocks,
  notify: deNotify,
  onboarding: deOnboarding,
  search: deSearch,
  share: deShare,
  moderation: deModeration,
  attachments: deAttachments,
  maintenance: deMaintenance,
  maps: deMaps,
  guests: deGuests,
  home: deHome,
  plugins: dePlugins,
  appAccount: deAppAccount,
  attendance: deAttendance,
  personal: dePersonal,
  apps: deApps,
} as unknown as Record<string, CatalogNode>;

const en = {
  common: enCommon,
  nav: enNav,
  errors: enErrors,
  language: enLanguage,
  auth: enAuth,
  calendar: enCalendar,
  chat: enChat,
  content: enContent,
  rudel: enRudel,
  diag: enDiag,
  directory: enDirectory,
  news: enNews,
  profile: enProfile,
  quick: enQuick,
  admin: enAdmin,
  rides: enRides,
  polls: enPolls,
  pluginBlocks: enPluginBlocks,
  notify: enNotify,
  onboarding: enOnboarding,
  search: enSearch,
  share: enShare,
  moderation: enModeration,
  attachments: enAttachments,
  maintenance: enMaintenance,
  maps: enMaps,
  guests: enGuests,
  home: enHome,
  plugins: enPlugins,
  appAccount: enAppAccount,
  attendance: enAttendance,
  personal: enPersonal,
  apps: enApps,
} as unknown as Record<string, CatalogNode>;

export const catalogs: Record<Locale, Record<string, CatalogNode>> = { de, en };
