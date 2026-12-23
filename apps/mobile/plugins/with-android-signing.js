/**
 * Eigener Release-Schlüssel außerhalb des Repos: `CF_ANDROID_SIGNING` zeigt auf eine Datei mit storeFile, storePassword,
 * keyAlias und keyPassword. Ohne sie signiert ein Release-Build wie bei Expo üblich mit dem öffentlichen Debug-Schlüssel
 * und taugt nur für lokale Tests. Als Plugin, weil `expo prebuild` den Ordner android/ jedes Mal neu anlegt.
 */
const { withAppBuildGradle } = require('expo/config-plugins');

const MARK = "System.getenv('CF_ANDROID_SIGNING')";
const BLOCK = `        def signing = ${MARK}
        if (signing && file(signing).exists()) {
            def p = new Properties()
            file(signing).withInputStream { p.load(it) }
            release {
                storeFile file(p['storeFile'])
                storePassword p['storePassword']
                keyAlias p['keyAlias']
                keyPassword p['keyPassword']
            }
        }
`;

/** Ändert sich die Vorlage von Expo, bricht der Build hier ab, statt still mit dem Debug-Schlüssel zu signieren. */
function addSigning(gradle) {
  if (gradle.includes(MARK)) return gradle;
  const configs = /( {4}signingConfigs \{\n {8}debug \{\n(?: {12}.*\n)+ {8}\}\n)/;
  const release = /(\n {8}release \{\n(?: {12}\/\/.*\n)*) {12}signingConfig signingConfigs\.debug\n/;
  if (!configs.test(gradle) || !release.test(gradle)) {
    throw new Error('with-android-signing: Vorlage von android/app/build.gradle hat sich geändert');
  }
  return gradle
    .replace(configs, (m) => m + BLOCK)
    .replace(release, (_, head) => `${head}            signingConfig signingConfigs.findByName('release') ?: signingConfigs.debug\n`);
}

module.exports = (config) =>
  withAppBuildGradle(config, (c) => {
    c.modResults.contents = addSigning(c.modResults.contents);
    return c;
  });
module.exports.addSigning = addSigning;
