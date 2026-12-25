import { Linking } from 'react-native';

/** Browser des Geräts, nicht der eingebettete: Die Seite soll nichts mit der App teilen */
export const openInBrowser = async (url: string): Promise<void> => {
  await Linking.openURL(url);
};
