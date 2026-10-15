// Metro für Web und native Apps aus einer Codebasis (PowerSync: Web-SDK im Browser, RN-SDK auf Geräten).
// Vorlage: https://docs.powersync.com/client-sdks/frameworks/react-native-web-support
const { getDefaultConfig } = require('expo/metro-config');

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
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
