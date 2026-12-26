# Materialausleihe

Mitglieder leihen sich Kajak, Zelt oder Neoprenanzug mit einem Tipp aus, und niemand bucht dasselbe Stück doppelt. Es kommt ohne Dienst aus: eine Seite, drei Sammlungen, ein Recht (`identity:name`). Deutsch und Englisch, hell und dunkel, in den Farben des Vereins.

## Einrichten

1. `python3 scripts/plugin.py pack plugins/beispiele/materialausleihe/plugin -o materialausleihe.zip`, dann in clubforge unter Verwaltung › Plugins hochladen und freigeben. Wähle „Im ganzen Verein“: Das Material gehört dem Verein, nicht einer Gruppe.
2. Gib die Rolle **Zeugwart** den Personen, die das Material verwalten. Nur sie sehen im Menü zusätzlich „Material verwalten“.
3. Dort „Beispielmaterial anlegen“ antippen und anpassen oder gleich eigenes Material anlegen: Name, Bild, Stückzahl, Ort.

## Benutzen

- **Ausleihen:** ersten Tag antippen, bei mehreren Tagen auch den letzten, dann „Leihen“. Beim ersten Mal fragt clubforge, ob das Plugin den Namen erfahren darf.
- **Vergeben?** Der Knopf nennt den nächsten freien Tag und verschiebt den Zeitraum dorthin.
- **Zurückgeben:** unter „Meine Ausleihen“. Danach ist das Stück sofort wieder frei. Der Zeugwart kann das auch, unter „Ausgeliehen“.
- **Überfällig:** Was niemand zurückgegeben hat, gilt auf der Seite heute weiter als vergeben, auch wenn die Zeit um ist. Eine Erinnerung verschickt das Plugin nicht.

## Grenzen

Jede Person hat höchstens zehn Ausleihen gleichzeitig; die Zahl steht im Manifest unter `limits`. Wie lange eine Ausleihe dauert, begrenzt nur die Seite: Wer die Schnittstelle direkt aufruft, kann ein Stück für Jahre eintragen. Den Namen zu einer Ausleihe schreibt ebenfalls die Seite der Person. Beides sieht der Zeugwart unter „Ausgeliehen“ und kann es dort zurücknehmen.

## Wer sieht was

| Sammlung | Inhalt | Lesen |
|---|---|---|
| `material` | Name, Bild, Stückzahl, Ort | alle, die das Plugin sehen |
| `ausleihen` | welches Stück, von, bis | alle, die das Plugin sehen |
| `namen` | Name zu einer Ausleihe | die Person selbst und der Zeugwart |

Eine Freigabe zum Lesen gilt immer für eine ganze Sammlung. Darum steht der Name getrennt von der Ausleihe. Zieht jemand die Zustimmung zurück, steht beim Zeugwart „ohne Namen“. Ganz anonym sind die Ausleihen nicht: clubforge liefert zu jeder eine Kennung mit. Die Seite zeigt sie nicht, wer technisch nachsieht, erkennt aber, welche Ausleihen von derselben Person sind.

## Für Entwickler:innen

| Datei | Zweck |
|---|---|
| `plugin/clubforge-plugin.json` | Rolle, Seiten, Sammlungen; `limits` verhindert die Doppelbuchung auf dem Server, auch wenn zwei gleichzeitig tippen |
| `plugin/belegung.js` | rechnet, was wann frei ist, ohne Seite und Brücke |
| `plugin/app.js` | Laden, Buchen, Zeichnen, Bedienung |
| `plugin/texte.js` | alle Texte und das Beispielmaterial, je Sprache ein Block |
| `plugin/index.html` | Aufbau und die Zeichnungen als `<symbol>`; ihre Farben kommen aus `style.css` |

**Eigenes Bild:** ein `<symbol id="…" viewBox="0 0 96 64">` in `index.html`, die Kennung in `bild.enum` im Manifest und eine Beschriftung unter `pictures` in `texte.js`.

Ausprobieren: `python3 scripts/plugin.py serve plugins/beispiele/materialausleihe/plugin`. Mia ist dort Zeugwart.

Tests, der zweite mit `playwright-core` und Chrome:

```bash
node --test plugins/beispiele/materialausleihe/test/belegung.test.mjs
node plugins/beispiele/materialausleihe/test/bedienung.mjs . 8791
```

Eine schlichtere Seite mit derselben Regel gegen Doppelbuchung erklärt das Rezept [Buchen mit Belegung](../../../docs/plugins/rezepte/buchen-mit-belegung.md).
