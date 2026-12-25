# Plugins für clubforge

Hier findest du alles, um ein Plugin für die Vereins-App clubforge zu schreiben: Anleitung, Referenz, SDK, Vorlagen und ein Prüfskript.

**Gilt für clubforge {version}.** Welche Version euer Verein hat, zeigt `https://<eure-adresse>/api/v1/version`. Ist sie älter, kann etwas fehlen.

Gedacht ist das für Plugins im eigenen Verein: Ein paar Leute schreiben, was ihnen fehlt, und laden es dort hoch. Einen Marktplatz gibt es nicht. Verantwortlich für ein Plugin, also für
Pflege, Sicherheit und Datenschutz, sind die Autor:innen und der Verein, nicht clubforge.

## Loslegen

```sh
cp -R plugins/vorlagen/web-app ~/mein-plugin
python3 scripts/plugin.py serve ~/mein-plugin          # im Browser ausprobieren, ohne clubforge
python3 scripts/plugin.py pack ~/mein-plugin --quick
```

Das ZIP lädt ein Vereins-Admin unter **Verwaltung › Plugins** hoch, am besten zuerst in einem Testverein. Schritt für Schritt: [Schnellstart](docs/plugins/schnellstart/README.md).

`--quick` findet die häufigsten Fehler. Die volle Prüfung läuft im Server-Image und braucht Docker:

```sh
docker pull {image}
python3 scripts/plugin.py check ~/mein-plugin
```

Ohne Docker oder Image endet sie mit Rückgabewert 3. Dann prüft erst der Server beim Hochladen alles.

## Was wo steht

| Ordner | Inhalt |
|---|---|
| [`docs/plugins`](docs/plugins/README.md) | Was geht und was nicht, Konzepte, Rezepte, Referenz, Betrieb, Datenschutz |
| [`docs/plugins/sdk`](docs/plugins/README.md#das-sdk) | SDK als eine JavaScript-Datei, dazu Typen |
| [`docs/api`](docs/api/integration.md) | Schnittstelle und Webhooks für Programme mit Dienstkonto |
| [`plugins/vorlagen`](plugins/vorlagen/README.md) | drei kleine Plugins zum Kopieren |
| [`plugins/beispiele`](plugins/beispiele/README.md) | ein größeres Plugin mit Tests |
| `scripts/plugin.py` | prüft, packt und zeigt Seiten zum Ausprobieren (`plugin_serve.*`), nur Python-Standardbibliothek |

Coding-Agenten beginnen mit [docs/plugins/AGENTS.md](docs/plugins/AGENTS.md); alles in einer Datei steht in [llms-full.txt](docs/plugins/llms-full.txt).

Der Inhalt entsteht bei jeder Version von clubforge neu. Änderungen direkt an den Dateien hier gehen dabei verloren.
