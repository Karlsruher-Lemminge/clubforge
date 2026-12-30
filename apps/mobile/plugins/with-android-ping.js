/**
 * Android: Lebenszeichen für HTTP/2. React Native baut OkHttp ohne Zeitgrenzen; stirbt das Netz still, bleibt die tote
 * Verbindung im Vorrat, und jede neue Anfrage an denselben Server nimmt sie wieder, auch nach einem Abbruch und auch,
 * wenn das Netz längst zurück ist. Mit Ping fällt sie nach höchstens zwei Abständen heraus. Cookies und Cache bleiben wie
 * im Standard von React Native.
 */
const { withMainApplication } = require('expo/config-plugins');

const PING_S = 20;
const MARK = 'OkHttpClientProvider.setOkHttpClientFactory';
const BLOCK = `    com.facebook.react.modules.network.${MARK} {
      com.facebook.react.modules.network.OkHttpClientProvider.createClientBuilder(this)
        .pingInterval(${PING_S}, java.util.concurrent.TimeUnit.SECONDS)
        .build()
    }
`;

/** Ändert sich die Vorlage von Expo, bricht der Build hier ab, statt still ohne Ping zu bauen. */
function addPing(kotlin) {
  if (kotlin.includes(MARK)) return kotlin;
  const start = /( {4}loadReactNative\(this\)\n)/;
  if (!start.test(kotlin)) throw new Error('with-android-ping: Vorlage von MainApplication.kt hat sich geändert');
  return kotlin.replace(start, (m) => BLOCK + m);
}

module.exports = (config) =>
  withMainApplication(config, (c) => {
    c.modResults.contents = addPing(c.modResults.contents);
    return c;
  });
module.exports.addPing = addPing;
