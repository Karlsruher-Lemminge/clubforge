# Vorlagen für Plugins

Drei kleine, vollständige Plugins zum Kopieren. Alle laufen so, wie sie hier stehen, und ein Test installiert und bedient sie bei jeder
Änderung an clubforge.

| Vorlage | Zeigt | Du schreibst | Anleitung |
|---|---|---|---|
| [`formular`](formular) | „Sommerfest“: Rückmeldung einsammeln und auswerten | nur JSON | [Schnellstart Formular](../../docs/plugins/schnellstart/formular.md) |
| [`web-app`](web-app) | „Schwarzes Brett“: eigene Seite mit Liste und Eintragen | HTML und JavaScript | [Schnellstart Web-App](../../docs/plugins/schnellstart/web-app.md) |
| [`dienst`](dienst) | „Merkzettel“: Karte auf der Startseite, eigene Datenbank, Ereignisse | dazu Python | [Schnellstart Dienst](../../docs/plugins/schnellstart/dienst.md) |

**Welche nehmen?** Willst du nur Angaben einsammeln, `formular`. Brauchst du eine eigene Oberfläche, `web-app`. Einen Dienst brauchst du
erst, wenn etwas ohne offene Seite geschehen soll (auf Ereignisse reagieren, nachts etwas abgleichen, Mitteilungen senden) oder wenn Daten
außerhalb von clubforge liegen.

## Dateien

| Datei | Zweck |
|---|---|
| `clubforge-plugin.json` | Manifest: Name, Rechte, Seiten, Sammlungen. Liegt immer auf der obersten Ebene |
| `clubforge-plugin.js` | SDK, die Verbindung der Seite zu clubforge. Unverändert lassen; Original in [`docs/plugins/sdk`](../../docs/plugins/sdk) |
| `farben.js` | übernimmt Farben und Sprache des Vereins |
| `style.css` | schlichtes Aussehen mit diesen Farben |
| `dienst/paket/` | was du bei `dienst` hochlädst; alles andere in `dienst/` läuft auf deinem Server |
| `dienst/clubforge_api.py`, `dienst/ed25519.py` | Schnittstelle, Prüfung von Ereignissen und Tokens; ohne weitere Pakete |

## Für eigene Plugins ändern

1. Ordner kopieren, nicht in der Vorlage arbeiten.
2. Im Manifest `id` (nur `a-z`, `0-9` und `-`, später nicht mehr änderbar), `name`, `description` und `publisher` anpassen.
3. Bei `dienst` dieselbe `id` in `dienst.py` unter `SLUG` eintragen.
4. Bei jeder neuen Fassung `version` erhöhen.
