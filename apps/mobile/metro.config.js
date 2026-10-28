// Metro für Web und native Apps aus einer Codebasis (PowerSync: Web-SDK im Browser, RN-SDK auf Geräten).
// Vorlage: https://docs.powersync.com/client-sdks/frameworks/react-native-web-support
const fs = require('node:fs');
const { getDefaultConfig } = require('expo/metro-config');

// Desktop-App (Tauri, SPEC-desktop § 2.1): gleiche Web-Laufzeit, aber eigene Fassungen einzelner Module
// (Anmeldung, Vereinsliste, Push, Datenbank) als `x.desktop.ts(x)` neben `x.web.ts(x)`.
const DESKTOP = process.env.EXPO_PUBLIC_DESKTOP === '1';

const config = getDefaultConfig(__dirname);

// Expo entfernt im Web die Bedingung „react-native“; das PowerSync-Web-SDK braucht „react-native-web“
config.resolver.unstable_conditionsByPlatform.web.push('react-native-web');

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web') {
    if (['@powersync/react-native', '@op-engineering/op-sqlite', '@maplibre/maplibre-react-native'].includes(moduleName)) {
      return { type: 'empty' };
    }
  } else if (['@powersync/web', 'maplibre-gl', 'pmtiles'].includes(moduleName)) {
    // Karten: im Web maplibre-gl, in den Apps MapLibre Native
    return { type: 'empty' };
  }
  const res = context.resolveRequest(context, moduleName, platform);
  if (DESKTOP && platform === 'web' && res.type === 'sourceFile' && /\.web\.tsx?$/.test(res.filePath)) {
    const desktop = res.filePath.replace(/\.web\.(tsx?)$/, '.desktop.$1');
    if (fs.existsSync(desktop)) return { type: 'sourceFile', filePath: desktop };
  }
  return res;
};

module.exports = config;
