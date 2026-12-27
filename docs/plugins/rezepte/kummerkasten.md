# Anonymer Kummerkasten

**Ergebnis:** Mitglieder schicken eine Nachricht an das Vertrauensteam. Weder das Plugin noch das Team erfährt, von wem sie ist.

Mit `"identity": "none"` bekommt das Plugin nie eine Kennung. Dafür gibt es für ein solches Plugin auch keine Sammlungen in clubforge: Die
Nachricht nimmt ein **eigener Dienst** an und leitet sie per Mail weiter. Damit nur Mitglieder schreiben, schickt die Seite einen
Zugang ohne Person mit (`access.token`). Er ist für alle gleich, die ihn in derselben Stunde holen.

**Du brauchst** eine öffentliche https-Adresse für den Dienst und einen Mailserver. Als [Container neben clubforge](../betrieb.md#dienst-neben-clubforge) geht
es nicht: Der erreicht nach außen nur `https`, keinen Mailserver.

**Grundlage:** [Vorlage `dienst`](../../../plugins/vorlagen/dienst). Diese drei Dateien ersetzen die gleichnamigen in `paket/`.

Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "kummerkasten",
  "version": "1.0.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Kummerkasten" },
  "description": { "de": "Nachricht an das Vertrauensteam, ohne dass jemand erfährt, von wem sie ist." },
  "publisher": { "name": "Beispielverein" },
  "identity": "none",
  "settings": [
    { "key": "dienst", "type": "text", "page": true, "required": true, "label": { "de": "Adresse des Dienstes für die Seite" } },
    { "key": "empfaenger", "type": "secret", "required": true, "label": { "de": "Mailadresse des Vertrauensteams" } }
  ],
  "pages": [
    { "id": "start", "title": { "de": "Kummerkasten" }, "kind": "app", "path": "index.html" }
  ],
  "service": { "mode": "external" }
}
```

Datei `index.html`:

```html index.html
<!doctype html>
<html lang="de">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Kummerkasten</title>
    <link rel="stylesheet" href="style.css">
  </head>
  <body>
    <main>
      <p id="fehler" role="alert"></p>
      <p id="danke" role="status"></p>
      <form id="formular" hidden>
        <p>Wir erfahren nicht, wer du bist. Möchtest du eine Antwort, schreib dazu, wie wir dich erreichen.</p>
        <label>Deine Nachricht <textarea name="text" rows="8" maxlength="4000" required></textarea></label>
        <button>Abschicken</button>
      </form>
    </main>
    <script type="module" src="app.js"></script>
  </body>
</html>
```

Datei `app.js`:

```js app.js
import { connect } from './clubforge-plugin.js';
import { useTheme } from './farben.js';

const $ = (id) => document.getElementById(id);
const say = (danke, fehler = '') => {
  $('danke').textContent = danke;
  $('fehler').textContent = fehler;
};
const bridge = await connect();
const context = await useTheme(bridge);

$('formular').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  try {
    const { token } = await bridge.call('access.token', {});
    const r = await fetch(`${context.settings.dienst.replace(/\/$/, '')}/nachricht`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: form.elements.text.value }),
    });
    if (!r.ok) throw new Error(String(r.status));
    form.reset();
    say('Danke, deine Nachricht ist angekommen.');
  } catch (error) {
    say('', `Das hat nicht geklappt (${error.code ?? error.message}). Dein Text steht noch da.`);
  }
});
$('formular').hidden = false; // erst jetzt: Ein früherer Klick auf „Abschicken“ ginge ins Leere
```

Datei `kummerkasten.py`, neben `dienst.py`, `clubforge_api.py` und `ed25519.py`:

```python kummerkasten.py
import os
import smtplib
import ssl
import time
from email.message import EmailMessage
from http.server import ThreadingHTTPServer

import clubforge_api as cf
from dienst import Handler

SLUG = "kummerkasten"
PER_HOUR = 30  # für alle zusammen; je Person geht nicht, denn wir kennen niemanden
sent: list[float] = []


def forward(text: str) -> None:
    mail = EmailMessage()
    mail["Subject"] = "Nachricht aus dem Kummerkasten"
    mail["From"] = os.environ["MAIL_VON"]
    mail["To"] = cf.api("GET", "/plugin")["settings"]["empfaenger"]
    mail.set_content(text)
    host = os.environ["SMTP_HOST"]
    with smtplib.SMTP(host, int(os.environ.get("SMTP_PORT", "587")), timeout=10) as smtp:
        if host not in ("localhost", "127.0.0.1", "::1"):  # sonst immer verschlüsselt und mit geprüftem Zertifikat
            smtp.starttls(context=ssl.create_default_context())
        if os.environ.get("SMTP_BENUTZER"):
            smtp.login(os.environ["SMTP_BENUTZER"], os.environ["SMTP_PASSWORT"])
        smtp.send_message(mail)


class Kummerkasten(Handler):
    def log_message(self, *args) -> None:
        """Nichts protokollieren: Adresse und Uhrzeit verrieten, wer geschrieben hat"""

    def do_GET(self) -> None:  # noqa: N802
        self.answer(404)

    do_PUT = do_GET

    def do_POST(self) -> None:  # noqa: N802
        raw = self.body()
        if self.path == "/webhook":  # hier gibt es nichts zu tun, aber clubforge erwartet eine Antwort
            good = raw is not None and cf.webhook_ok(self.headers.get("X-Clubforge-Signature", ""), raw)
            return self.answer(204 if good else 401)
        if self.path != "/nachricht":
            return self.answer(404)
        if not cf.anonymous_ok(self.headers.get("Authorization", "").removeprefix("Bearer "), SLUG):
            return self.answer(401)
        text = self.text(raw, 4000)
        if text is None or not text.strip():
            return self.answer(422)
        sent[:] = [t for t in sent if t > time.time() - 3600]
        if len(sent) >= PER_HOUR:
            return self.answer(429)
        sent.append(time.time())
        forward(text)
        self.answer(200, {})


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("PORT", "8080"))), Kummerkasten).serve_forever()
```

**Umgebung:** neben `CLUBFORGE_URL`, `CLUBFORGE_TOKEN` und `CLUBFORGE_SECRET` noch `MAIL_VON` und `SMTP_HOST`, bei Bedarf `SMTP_PORT` (sonst 587),
`SMTP_BENUTZER` und `SMTP_PASSWORT`. Der Mailserver muss STARTTLS und ein gültiges Zertifikat haben, sonst geht keine Mail hinaus: Die Nachricht liefe sonst
lesbar durchs Netz. Nur ein Mailserver auf demselben Rechner (`localhost`) darf ohne auskommen.

## Was „anonym“ hier heißt und was nicht

- clubforge gibt dem Plugin weder Name noch Kennung noch Rolle, und auch der Zugang verrät nichts.
- **Der Betrieb kann trotzdem etwas sehen:** Protokolle des Webservers von clubforge und deines Dienstes können zeigen, welche
  IP-Adresse wann zugegriffen hat. Schalte das Zugriffsprotokoll vor deinem Dienst ab.
- Dürfen nur wenige Personen das Plugin nutzen, lässt sich leicht erraten, wer schrieb. Lass es für alle frei.
- Einen einmal ausgegebenen Zugang nimmt der Dienst bis zu zwei Stunden an, auch wenn das Plugin inzwischen abgeschaltet ist.
- Schreib das den Mitgliedern so, wie es ist. Mehr dazu im [Datenschutz](../datenschutz.md#plugins-ohne-identität).
