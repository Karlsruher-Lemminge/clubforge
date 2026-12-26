// Code aus der neuesten Anmelde-Mail in Mailpit nach output.code. Wartet höchstens 40 Sekunden: Zugestellt wird im Takt
// des Workers. Mails von vor dem Absenden (output.seit) zählen nicht, ihr Code gehört zu einem anderen Versuch.
var query = encodeURIComponent('to:"' + MAIL + '"');
var end = Date.now() + 40000;
var code = null;
while (!code && Date.now() < end) {
  var mails = json(http.get(MAILPIT + '/api/v1/search?limit=5&query=' + query).body).messages;
  for (var i = 0; i < mails.length && !code; i++) {
    if (Date.parse(mails[i].Created) < output.seit - 2000) break;
    // Sechs Ziffern nach dem Doppelpunkt, deutsch wie englisch (server/clubforge/locales/*/mail.json, login_body)
    var hit = /: (\d{6})\s/.exec(json(http.get(MAILPIT + '/api/v1/message/' + mails[i].ID).body).Text);
    if (hit) code = hit[1];
  }
  var pause = Date.now() + 1000;
  while (!code && Date.now() < pause);
}
if (!code) throw new Error('Keine Anmelde-Mail an ' + MAIL + ' in ' + MAILPIT);
output.code = code;
