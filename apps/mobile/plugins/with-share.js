/**
 * Teilen aus anderen Apps (F-CHAT-12): iOS bekommt eine Share Extension und eine App-Gruppe, Android eine Activity für SEND und
 * SEND_MULTIPLE. Beide legen den Inhalt nur in `share-inbox` ab und holen die App nach vorn; Auswahl und Senden macht die App
 * (src/share-inbox.native.ts). Quelltext: plugins/share.
 *
 * Mit kostenlosem Apple-Team ließ sich die App-Gruppe nicht signieren (docs/app-store.md). `CF_SHARE_EXTENSION=0` baut ohne.
 */
const fs = require('node:fs');
const path = require('node:path');
const { AndroidConfig, withAndroidManifest, withDangerousMod, withEntitlementsPlist, withXcodeProject } = require('expo/config-plugins');

const plist = require('@expo/plist').default;

const { addExtensionTarget, extensionInfo } = require('./ios-extension');

const TARGET = 'ClubforgeShare';
const INFO = `${TARGET}-Info.plist`;
const SWIFT = 'ShareViewController.swift';
const ACTIVITY = 'org.clubforge.share.ShareActivity';
const GROUPS = 'com.apple.security.application-groups';
/** Mehr, als an eine Nachricht passen: Die Seite nennt dann die Grenze, statt dass die App in der Auswahl fehlt. */
const MAX = 50;
const TYPES = ['text/plain', 'image/*', 'video/*', 'application/*'];

const appGroup = (bundleId) => `group.${bundleId}`;

function withIosFiles(config) {
  return withDangerousMod(config, [
    'ios',
    (c) => {
      const dir = path.join(c.modRequest.platformProjectRoot, TARGET);
      const group = appGroup(c.ios.bundleIdentifier);
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(path.join(__dirname, 'share', SWIFT), path.join(dir, SWIFT));
      fs.writeFileSync(
        path.join(dir, INFO),
        extensionInfo(c, {
          CFShareGroup: group,
          NSExtension: {
            NSExtensionPointIdentifier: 'com.apple.share-services',
            NSExtensionPrincipalClass: '$(PRODUCT_MODULE_NAME).ShareViewController',
            NSExtensionAttributes: {
              NSExtensionActivationRule: {
                NSExtensionActivationSupportsText: true,
                NSExtensionActivationSupportsWebURLWithMaxCount: 1,
                NSExtensionActivationSupportsImageWithMaxCount: MAX,
                NSExtensionActivationSupportsMovieWithMaxCount: MAX,
                NSExtensionActivationSupportsFileWithMaxCount: MAX,
              },
            },
          },
        }),
      );
      fs.writeFileSync(path.join(dir, `${TARGET}.entitlements`), plist.build({ [GROUPS]: [group] }));
      return c;
    },
  ]);
}

function withAndroidFiles(config) {
  return withDangerousMod(config, [
    'android',
    (c) => {
      const dir = path.join(c.modRequest.platformProjectRoot, 'app/src/main/java', ...ACTIVITY.split('.').slice(0, -1));
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(path.join(__dirname, 'share/ShareActivity.kt'), path.join(dir, 'ShareActivity.kt'));
      return c;
    },
  ]);
}

function setActivity(manifest) {
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  app.activity = [
    ...(app.activity ?? []).filter((a) => a.$['android:name'] !== ACTIVITY),
    {
      $: {
        'android:name': ACTIVITY,
        'android:exported': 'true',
        'android:excludeFromRecents': 'true',
        'android:taskAffinity': '',
        'android:theme': '@android:style/Theme.Translucent.NoTitleBar',
        // Beim Drehen nicht von vorn kopieren
        'android:configChanges': 'keyboard|keyboardHidden|orientation|screenSize|smallestScreenSize|screenLayout|uiMode|density|fontScale|locale|layoutDirection',
      },
      'intent-filter': [
        {
          action: ['SEND', 'SEND_MULTIPLE'].map((a) => ({ $: { 'android:name': `android.intent.action.${a}` } })),
          category: [{ $: { 'android:name': 'android.intent.category.DEFAULT' } }],
          data: TYPES.map((t) => ({ $: { 'android:mimeType': t } })),
        },
      ],
    },
  ];
  return manifest;
}

module.exports = function withShare(config) {
  if (process.env.CF_SHARE_EXTENSION === '0') return config;
  config = withEntitlementsPlist(config, (c) => {
    const group = appGroup(c.ios.bundleIdentifier);
    c.modResults[GROUPS] = [...(c.modResults[GROUPS] ?? []).filter((g) => g !== group), group];
    return c;
  });
  config = withIosFiles(config);
  config = withXcodeProject(config, (c) => {
    addExtensionTarget(c, { target: TARGET, suffix: 'share', swift: [SWIFT], infoPlist: INFO });
    return c;
  });
  config = withAndroidFiles(config);
  return withAndroidManifest(config, (c) => {
    c.modResults = setActivity(c.modResults);
    return c;
  });
};
Object.assign(module.exports, { setActivity, ACTIVITY });
