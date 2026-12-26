# Regeln für Coding-Agenten

Du sollst ein Plugin für clubforge schreiben oder ändern, meist für einen einzelnen Verein und gepflegt von wenigen Leuten. Diese Seite sagt, wie du vorgehst, womit du prüfst und welche Fehler am häufigsten sind. Alles in einer Datei: [llms-full.txt](llms-full.txt).

## Ablauf

1. **Bauart wählen** nach [Bauarten](README.md#bauarten). Im Zweifel Web-Paket ohne Dienst.
2. **Verfügbarkeit prüfen:** Lies [Noch nicht verfügbar](README.md#noch-nicht-verfügbar), bevor du etwas versprichst. Das Manifest-Schema enthält mehr, als heute funktioniert.
3. **Vorlage kopieren** aus `plugins/vorlagen/` (`formular`, `web-app`, `dienst`) oder ein passendes [Rezept](rezepte/README.md) nehmen. Nicht bei null anfangen.
4. **Manifest zuerst:** Sammlungen, `read` und `write` festlegen, dann prüfen, dann Code schreiben.
5. **Prüfen** mit den Befehlen unten, bis nichts mehr gemeldet wird. Seiten danach mit `serve` durchspielen: jede Person, mit und ohne Zustimmung, schmal, dunkel, `offline`.
6. **Übergeben:** ZIP, Liste der verlangten Rechte mit Grund, was du nicht prüfen konntest.

Halte es klein: wenige Dateien, keine Bibliothek und kein Build-Schritt ohne Not, verständliche Namen. Andere aus dem Verein müssen es weiterpflegen können.
Verantwortlich für Sicherheit und Datenschutz sind die Menschen, die es einsetzen, nicht clubforge und nicht du. Sag ihnen deshalb deutlich, welche Daten das Plugin speichert,
wer sie liest und wo ein Mensch prüfen muss. Lade nichts selbst in einen echten Verein hoch.

## Prüfbefehle

```sh
python3 scripts/plugin.py check mein-plugin           # voller Prüfer des Servers, braucht Docker und das Server-Image
python3 scripts/plugin.py check mein-plugin --quick   # ohne Docker, nur ein Teil der Regeln
python3 scripts/plugin.py pack mein-plugin            # prüft und schreibt <id>-<version>.zip
python3 scripts/plugin.py serve mein-plugin           # Seiten im Browser ausprobieren, http://127.0.0.1:8400/
python3 scripts/plugin.py serve mein-plugin --termine termine.json   # mit eigenen Terminen
```

`serve` ist ein [Nachbau](referenz/bruecke.md#ohne-testverein-ausprobieren) und ersetzt den Testverein nicht. Sag das, wenn du nur dort geprüft hast.

| Rückgabewert | Bedeutung |
|---|---|
| 0 | in Ordnung. Zeilen mit `Hinweis:` trotzdem lesen |
| 1 | Fehler im Plugin, je Zeile `Fehler: <Pfad>: <Meldung>` |
| 2 | falscher Aufruf |
| 3 | voller Prüfer lief nicht, etwa weil Docker oder das Image fehlt. Das ist **kein** bestandener Lauf |

`pack` listet alle gepackten Dateien auf. Prüfe die Liste, denn alles darin ist öffentlich. Bei Tokens, Webhook-Geheimnissen und privaten Schlüsseln brechen `pack` und `check` mit 1 ab.

Fehlt das Image, nennt `check` den Befehl zum Laden. Ein anderes wählst du mit `CF_IMAGE=…`. Für TypeScript und Prüfung im Editor lege `clubforge-plugin.d.ts` neben die `.js`. Nicht geprüft werden Verhalten der Seite und Fragen des Zielservers: ob `min_clubforge` passt und ob `id` oder Version schon vergeben sind.

## Regeln

**Manifest**

- Nur Felder aus der [Manifest-Referenz](referenz/manifest.md). Unbekannte Felder sind Fehler.
- Verlange nur Rechte, die der Code benutzt, und keines ohne Funktion.
- Obergrenzen und „nur einmal“ gehören als [`limits`](referenz/sammlungen.md#grenzen) in die Sammlung, nie nur in die Seite: Zwei können gleichzeitig speichern. Behandle dann `rejected` mit `limit_reached`.
- `id` und Namen von Sammlungen ändern sich nie: Daten hängen daran.
- Erhöhe `version` bei jeder Änderung des Pakets.

**Seite**

- Kein Skript im HTML, kein `onclick="…"`, nichts von fremden Hosts. Skripte als `<script type="module" src="app.js">`.
- Kein `localStorage`, keine Cookies, keine Weiterleitung auf eine andere HTML-Datei.
- Behandle bei jedem Aufruf der Brücke mindestens `consent_required`, `consent_denied`, `offline` und `conflict`.
- Rufe `identity.token` nach einem Klick auf, nicht sofort beim Laden.
- Rechne damit, dass `mine`, `author`, `person` und `owner.id` `null` sind.
- Setze Texte mit `textContent`, nie mit `innerHTML`: Datensätze stammen von anderen Mitgliedern.
- Gib beim Anlegen mit `records.put` einen `key` mit und wiederhole nach `offline` oder `timeout` mit demselben, sonst entstehen Doppel. Für jeden neuen Datensatz ein neuer `key`, beim Ändern keiner.
- Kein `alert()`, `confirm()`, `prompt()`: Der Rahmen lässt sie nicht zu.
- Gib beim Ändern `version` mit und alle Felder von `data`, auch die unveränderten.
- Prüfe `context.target` wie jede Eingabe von außen.

**Daten**

- Schreibe `read` so eng wie möglich. Vereins-Admins lesen nur mit `role:club_admin`.
- `visible_to` und ausgeblendete Knöpfe schützen nichts. Schutz ist allein `read` und `write`.
- Verwende `sync: false`. Ausnahme: Formulare und Tabellen im Manifest, die ohne Netz gehen sollen und die alle lesen dürfen.
- Neue Felder sind freiwillig, denn alte Datensätze haben sie nicht.

**Dienst**

- Token und Geheimnis aus der Umgebung lesen, nie ins Paket oder ins Repo.
- Bei jeder Anfrage Plugin-Token prüfen: `EdDSA`, `aud`, `iss`, `exp`. Bei jedem Webhook die Signatur über die unveränderten Bytes.
- Webhooks können doppelt und in anderer Reihenfolge kommen.
- Auf `ConsentRevoked`, `MemberAnonymized`, `ExtensionDeleted` und `PluginUninstalled` Daten löschen. Das ist Pflicht.

## Typische Fehler

| Falsch | Richtig |
|---|---|
| Für ein einfaches Formular eine eigene Seite bauen | `ui.form` und `ui.table` im Manifest (`min_clubforge` ab `0.8.7`): laufen in allen Apps, auch offline |
| Seite ohne Weg dorthin | `"slots": [{ "slot": "nav.more", "page": "start" }]` ergibt einen Menüeintrag |
| `min_clubforge` aus einem Beispiel übernehmen | [Tabelle der Versionen](referenz/manifest.md#min_clubforge): Rechte und Felder brauchen je eine Mindestversion |
| `records.put` mit `owner: { type: 'member', id: null }` beim Anlegen | `owner: { type: 'member' }` |
| `rejected` mit `record_id_taken` als Fehler zeigen | Der Datensatz ist angelegt |
| `act.run` benutzen | antworten mit `unavailable` |
| `null` in `stats.series` als 0 zeigen | „zu wenige Personen“ |
| `/api/v1/…` mit `fetch` aus der Seite aufrufen | nur über die Brücke |
| Namen aus der Brücke erwarten | Name nur über `members.search` oder im Token mit `identity:name` |

## Stil der Texte

Texte im Manifest liest ein Verein: Deutsch, kurz, ohne Fachwörter. `description` sagt, was das Plugin tut und wer die Daten sieht. Beispieldaten sind erfunden (`example.org`).

## An dieser Dokumentation arbeiten

Tabellen zwischen `<!-- erzeugt: … -->` und `<!-- Ende erzeugt -->` sowie `llms.txt`, `llms-full.txt`, `schema/` und `sdk/` entstehen aus dem Code. Nach Änderungen am Code oder an einer Seite `scripts/plugin-docs.sh` ausführen; mit `--check` prüft es nur, auch alle Links.
