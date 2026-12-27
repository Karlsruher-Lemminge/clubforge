// Läuft in jedem Rahmen (auch Plugin-Seiten) vor dem Inhalt. WKWebView kennt zwei Tasten, die in einer App stören:
// Rücktaste außerhalb eines Textfelds blättert eine Seite zurück (Eingaben weg), Escape verlässt den Vollbildmodus,
// auch wenn es nur einen Dialog schließen soll. Die Tastengriffe der Oberfläche laufen weiter, nur die Standardaktion entfällt.
(() => {
  const NO_TEXT = /^(button|checkbox|color|file|image|radio|range|reset|submit)$/;
  const editable = (el) =>
    !!el &&
    (el.isContentEditable ||
      el.tagName === 'TEXTAREA' ||
      (el.tagName === 'INPUT' && !NO_TEXT.test(el.type)));
  window.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Backspace' && !editable(e.composedPath()[0])) e.preventDefault();
    if (e.key === 'Escape' && document.querySelector('[role="dialog"], [aria-modal="true"]')) e.preventDefault();
  });
})();
