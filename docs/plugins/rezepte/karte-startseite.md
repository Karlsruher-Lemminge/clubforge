# Karte in der App

**Ergebnis:** Unter **Verein › Apps** steht eine Karte des Plugins, auf allen Geräten und auch offline.

Eine Karte mit Inhalt schreibt der **Dienst** des Plugins. Dauerhaft laufen muss er dafür nicht: Ein Skript, das zum Beispiel jede
Nacht läuft, genügt. Bleibt der Text immer gleich, brauchst du keinen Dienst: Nimm eine
[feste Karte](../referenz/stellen-und-bloecke.md#feste-karte-uicard-und-uisection) im Manifest.

**Grundlage:** [Vorlage `dienst`](../../../plugins/vorlagen/dienst). Du brauchst daraus `clubforge_api.py` und `ed25519.py`.

Datei `clubforge-plugin.json`. Das Plugin hat keine eigenen Seiten, du lädst diese Datei ohne ZIP hoch:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "hallenplan",
  "version": "1.0.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Hallenplan" },
  "description": { "de": "Zeigt unter Verein, welche Halle heute frei ist." },
  "publisher": { "name": "Beispielverein" },
  "service": { "mode": "external" }
}
```

Datei `karte.py`, im selben Ordner wie `clubforge_api.py`:

```python karte.py
import clubforge_api as cf

HALLEN = {"Halle 1": "frei ab 18 Uhr", "Halle 2": "belegt"}  # fiktiv; bei dir aus dem Buchungssystem


def schreiben() -> dict:
    return cf.api("PUT", "/ext/hallenplan/ui.card/heute", {
        "owner_type": "club",
        "data": {
            "v": 1,
            "title": "Hallen heute",
            "text": "Bitte **Hallenschuhe** mitbringen.",
            "items": [{"label": name, "value": stand} for name, stand in HALLEN.items()],
            "link": {"label": "Ganzer Plan", "url": "https://halle.example.org/plan"},
        },
    })


def loeschen() -> dict:
    return cf.api("DELETE", "/ext/hallenplan/ui.card/heute")


if __name__ == "__main__":
    print("Geschrieben:", schreiben()["id"])
```

Bei der Freigabe wählst du **Im ganzen Verein**, sonst lehnt der Server eine Karte am Verein mit `invalid_owner` ab. Unter **Adresse des
Dienstes** verlangt clubforge auch hier eine öffentliche https-Adresse. Läuft dort nichts, funktioniert die Karte trotzdem; nur
Ereignisse kommen nicht an ([mehr dazu](../schnellstart/dienst.md#ohne-öffentliche-adresse)). Danach:

```sh
export CLUBFORGE_URL=https://app.example.org CLUBFORGE_TOKEN=cfi_…
python3 karte.py
```

## Varianten

| Ziel | `owner_type` | `owner_id` | Baustein |
|---|---|---|---|
| ganzer Verein | `club` | weglassen | `ui.card` |
| eine Gruppe | `rudel` | ID der Gruppe | `ui.card` |
| eine Person | `member` | ihre Kennung im Plugin (nur mit ihrer Zustimmung) | `ui.card` |
| ein Einzeltermin | `occurrence` | `id` aus `GET /events` | `ui.section` |
| eine ganze Serie | `event` | `event_id` aus `GET /events` | `ui.section` |

- Derselbe Schlüssel (hier `heute`) ersetzt die Karte. Ein neuer Schlüssel legt eine weitere an.
- Auf „Heute“ erscheint eine Karte nur, wenn sie einen Knopf hat oder einer Person gehört (`owner` ist `member`), höchstens drei. Alle stehen unter **Verein › Apps**. Eine kleinere Zahl in `order` kommt weiter nach vorn.
- Unbekannte Felder in `data` lehnt der Server ab. Alle Felder und Längen stehen in der
  [Referenz](../referenz/stellen-und-bloecke.md).
- Karten am Verein liegen auf den Geräten **aller** Mitglieder, auch wenn du das Plugin nur für wenige freigibst. Nichts Vertrauliches
  hineinschreiben.
- **Termine auf der Karte?** `GET /events` liefert auch Termine einzelner Gruppen. Auf eine Karte für den ganzen Verein gehören nur die mit leerem
  `rudel_ids`, auf die Karte einer Gruppe dazu die, in deren `rudel_ids` diese Gruppe steht ([warum](../datenschutz.md#nicht-mehr-zeigen-als-die-app)).
