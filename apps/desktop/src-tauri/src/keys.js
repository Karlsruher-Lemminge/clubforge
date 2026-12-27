// Läuft in jedem Rahmen (auch Plugin-Seiten) vor dem Inhalt: In WKWebView blättert die Rücktaste außerhalb eines Textfelds
// eine Seite zurück, Eingaben in Formularen sind dann weg. Escape im Vollbildmodus fängt macOS schon vor dem Webview ab.
(() => {
  const NO_TEXT = /^(button|checkbox|color|file|image|radio|range|reset|submit)$/;
  const editable = (el) =>
    !!el &&
    (el.isContentEditable ||
      el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && !NO_TEXT.test(el.type)));
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Backspace' && !e.isComposing && !editable(e.composedPath()[0])) e.preventDefault();
  });
})();
