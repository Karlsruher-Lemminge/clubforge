/**
 * Desktop-App: Der Link kommt erst nach einer Anfrage, `window.open` hielte der Webview dann für ein Pop-up. Eine
 * Navigation fängt `webview.rs` ab und gibt fremde Adressen an den Browser des Systems.
 */
export const openInBrowser = async (url: string): Promise<void> => {
  window.location.assign(url);
};
