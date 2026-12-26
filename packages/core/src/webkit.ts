/**
 * WebKit (Safari, jeder Browser auf dem iPhone, WKWebView der Mac-App) hält Teile eines gestreamten `fetch` zurück:
 * Trifft ein Block ein, während der vorige noch nicht gelesen ist, liefert `read()` ihn erst mit dem nächsten
 * Netzwerkblock. Beim Sync ist das die Lebensmeldung alle 20 s, so lange blieben fremde Änderungen und Ablehnungen
 * liegen. Chromium (WebView2) nennt sich ebenfalls „AppleWebKit“, ist aber nicht betroffen.
 */
export const isWebKit = (userAgent: string): boolean => /AppleWebKit\//.test(userAgent) && !/Chrom(e|ium)\//.test(userAgent);
