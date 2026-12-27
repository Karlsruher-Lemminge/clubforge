/**
 * Mitteilungen in der App (Push § 2.3): legt auf iOS die Notification Service Extension und die gemeinsame
 * Keychain-Gruppe an, trägt auf Android den eigenen Dienst ein. Quelltext: modules/push-crypto.
 *
 * `CF_NATIVE_PUSH=0` baut ohne: Kostenlose Apple-Teams dürfen kein Push, die Signatur scheiterte sonst an
 * `aps-environment`. `GOOGLE_SERVICES_JSON` nennt die Firebase-Datei; ohne sie bietet die Android-App kein Push an.
 */
const fs = require('node:fs');
const path = require('node:path');
const { AndroidConfig, withAndroidManifest, withDangerousMod, withEntitlementsPlist, withInfoPlist, withPlugins, withXcodeProject } = require('expo/config-plugins');

const plist = require('@expo/plist').default;

const { addExtensionTarget, extensionInfo } = require('./ios-extension');

const TARGET = 'ClubforgePush';
const GROUP_KEY = 'CFPushKeychainGroup';
const MODULE_IOS = path.join(__dirname, '../modules/push-crypto/ios');
const EXPO_SERVICE = 'expo.modules.notifications.service.ExpoFirebaseMessagingService';
const OWN_SERVICE = 'org.clubforge.pushcrypto.PushMessagingService';

/** Bringt expo-notifications samt ShortcutBadger mit: geplante Mitteilungen und Zahlen am Symbol, beides nutzt die App nicht. */
const UNUSED_PERMISSIONS = [
  'android.permission.RECEIVE_BOOT_COMPLETED',
  'android.permission.READ_APP_BADGE',
  'com.sec.android.provider.badge.permission.READ',
  'com.sec.android.provider.badge.permission.WRITE',
  'com.htc.launcher.permission.READ_SETTINGS',
  'com.htc.launcher.permission.UPDATE_SHORTCUT',
  'com.sonyericsson.home.permission.BROADCAST_BADGE',
  'com.sonymobile.home.permission.PROVIDER_INSERT_BADGE',
  'com.anddoes.launcher.permission.UPDATE_COUNT',
  'com.majeur.launcher.permission.UPDATE_BADGE',
  'com.huawei.android.launcher.permission.CHANGE_BADGE',
  'com.huawei.android.launcher.permission.READ_SETTINGS',
  'com.huawei.android.launcher.permission.WRITE_SETTINGS',
  'com.oppo.launcher.permission.READ_SETTINGS',
  'com.oppo.launcher.permission.WRITE_SETTINGS',
  'me.everything.badger.permission.BADGE_COUNT_READ',
  'me.everything.badger.permission.BADGE_COUNT_WRITE',
];

const enabled = () => process.env.CF_NATIVE_PUSH !== '0';
const pushGroup = (bundleId) => `$(AppIdentifierPrefix)${bundleId}.pushkeys`;

/**
 * Die eigene App-ID muss vorn stehen: iOS legt Einträge ohne genannte Gruppe in die erste der Liste. Stünde dort die
 * gemeinsame Gruppe, landete das Refresh-Token von expo-secure-store in der Reichweite der Extension.
 */
function keychainGroups(existing, bundleId) {
  const own = `$(AppIdentifierPrefix)${bundleId}`;
  const push = pushGroup(bundleId);
  return [own, ...(existing ?? []).filter((g) => g !== own && g !== push), push];
}

function withoutPush(config) {
  config = withEntitlementsPlist(config, (c) => {
    delete c.modResults['aps-environment'];
    return c;
  });
  config = AndroidConfig.Permissions.withBlockedPermissions(config, ['android.permission.POST_NOTIFICATIONS', ...UNUSED_PERMISSIONS]);
  // zuletzt hinzugefügt = zuerst ausgeführt: Expo setzt die Berechtigung, die Zeilen oben nehmen sie wieder heraus
  return withPlugins(config, ['expo-notifications']);
}

const sources = () => [
  ...fs.readdirSync(path.join(MODULE_IOS, 'Shared')).map((f) => path.join(MODULE_IOS, 'Shared', f)),
  path.join(MODULE_IOS, 'Extension/NotificationService.swift'),
];

function withExtensionFiles(config) {
  return withDangerousMod(config, [
    'ios',
    (c) => {
      const dir = path.join(c.modRequest.platformProjectRoot, TARGET);
      fs.mkdirSync(dir, { recursive: true });
      for (const f of sources()) fs.copyFileSync(f, path.join(dir, path.basename(f)));
      const group = pushGroup(c.ios.bundleIdentifier);
      fs.writeFileSync(
        path.join(dir, 'Info.plist'),
        extensionInfo(c, {
          [GROUP_KEY]: group,
          NSExtension: {
            NSExtensionPointIdentifier: 'com.apple.usernotifications.service',
            NSExtensionPrincipalClass: '$(PRODUCT_MODULE_NAME).NotificationService',
          },
        }),
      );
      fs.writeFileSync(path.join(dir, `${TARGET}.entitlements`), plist.build({ 'keychain-access-groups': [group] }));
      return c;
    },
  ]);
}

function withExtensionTarget(config) {
  return withXcodeProject(config, (c) => {
    addExtensionTarget(c, { target: TARGET, suffix: 'push', swift: sources().map((f) => path.basename(f)), infoPlist: 'Info.plist' });
    return c;
  });
}

/** Trägt unseren Dienst ein und nimmt den von expo-notifications heraus: FCM ruft genau einen auf. */
function setService(manifest) {
  AndroidConfig.Manifest.ensureToolsAvailable(manifest);
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  app.service = [
    ...(app.service ?? []).filter((s) => ![EXPO_SERVICE, OWN_SERVICE].includes(s.$['android:name'])),
    { $: { 'android:name': EXPO_SERVICE, 'tools:node': 'remove' } },
    {
      $: { 'android:name': OWN_SERVICE, 'android:exported': 'false' },
      'intent-filter': [{ action: [{ $: { 'android:name': 'com.google.firebase.MESSAGING_EVENT' } }] }],
    },
  ];
  return manifest;
}

module.exports = function withNativePush(config, { icon, color } = {}) {
  if (!enabled()) return withoutPush(config);
  const google = process.env.GOOGLE_SERVICES_JSON;
  if (google) config.android = { ...config.android, googleServicesFile: google };
  config = withPlugins(config, [['expo-notifications', { icon, color }]]);
  config = withEntitlementsPlist(config, (c) => {
    c.modResults['keychain-access-groups'] = keychainGroups(c.modResults['keychain-access-groups'], c.ios.bundleIdentifier);
    return c;
  });
  config = withInfoPlist(config, (c) => {
    c.modResults[GROUP_KEY] = pushGroup(c.ios.bundleIdentifier);
    return c;
  });
  config = withExtensionFiles(config);
  config = withExtensionTarget(config);
  config = AndroidConfig.Permissions.withBlockedPermissions(config, UNUSED_PERMISSIONS);
  return withAndroidManifest(config, (c) => {
    c.modResults = setService(c.modResults);
    return c;
  });
};
Object.assign(module.exports, { keychainGroups, setService, UNUSED_PERMISSIONS, OWN_SERVICE, EXPO_SERVICE });
