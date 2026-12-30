# Schnellstart Web-App

Du baust ein Schwarzes Brett: eine eigene Seite, auf der alle im Verein lesen und etwas eintragen. Gespeichert wird in clubforge, einen Server
brauchst du nicht.

**Dauer:** etwa 20 Minuten. **Vorher:** [Integrationen einschalten](README.md#einmal-vorbereiten-integrationen-einschalten).

## 1. Vorlage kopieren

Im Ordner dieses Repos:

```sh
cp -R plugins/vorlagen/web-app ~/mein-brett
```

| Datei | Inhalt |
|---|---|
| `clubforge-plugin.json` | Manifest: Seite `start` und Sammlung `eintraege` |
| `index.html`, `app.js`, `style.css` | die Seite |
| `clubforge-plugin.js` | Verbindung zu clubforge (SDK), nicht ändern |
| `farben.js` | übernimmt die Farben des Vereins |

## 2. Verstehen, was passiert

Die Seite läuft abgeschottet in einem Rahmen. Sie kommt weder an die Anmeldung noch an die API heran, sondern fragt clubforge über die **Brücke**:

```js
import { connect } from './clubforge-plugin.js';

const bridge = await connect();
const { records } = await bridge.call('records.list', { collection: 'eintraege', limit: 50 });
await bridge.call('records.put', { collection: 'eintraege', owner: { type: 'club' }, data: { titel: 'Suche Fahrrad' } });
```

Was die Seite darf, steht im Manifest: `"read": ["viewers"]` heißt, alle mit Zugang zum Plugin lesen; `"write": ["author"]` heißt, ändern darf nur, wer
den Eintrag geschrieben hat. Das prüft der Server bei jedem Aufruf.

Drei Regeln, die viel Sucherei sparen:

- **Kein Skript im HTML** und kein `onclick="…"`. Der Browser blockiert beides. Skripte gehören in eigene Dateien.
- **Kein `localStorage` und keine Cookies.** Der Rahmen hat keinen eigenen Speicher.
- **Fremde Texte immer über `textContent`**, nie über `innerHTML`.

## 3. Packen

Vorher kannst du die Seite ohne Testverein ansehen: `python3 scripts/plugin.py serve ~/mein-brett` zeigt sie [im Browser](../referenz/bruecke.md#ohne-testverein-ausprobieren). Das ist ein Nachbau, endgültig zählt der Testverein.

```sh
python3 scripts/plugin.py pack ~/mein-brett
```

**Erwartet:** `Gepackt: …schwarzes-brett-1.0.0.zip`. Die Datei liegt im aktuellen Ordner. Ohne Docker auf deinem Rechner hänge `--quick` an.

## 4. Hochladen und freigeben

1. **Verwaltung › Plugins**, **Plugin hochladen**, die ZIP-Datei wählen.
2. **Erwartet:** „Schwarzes Brett 1.0.0 hochgeladen. Es wartet auf deine Freigabe.“
3. **Wer darf es nutzen?** bleibt auf **Alle**.
4. Wähle **Im ganzen Verein**. Die Einträge hängen am Verein, mit Beschränkung auf Gruppen könnte niemand etwas eintragen.
5. **Freigeben und aktivieren**.

**Erwartet:** „Schwarzes Brett ist aktiv.“

## 5. Ausprobieren

1. Lade clubforge neu und öffne **Schwarzes Brett** unter **Apps**: am großen Bildschirm in der Seitenleiste, am Handy unter **Verein** und unter **Ich › Dein Verein**.
   **Erwartet:** „Noch kein Eintrag.“ und ein leeres Formular in den Farben deines Vereins.
2. Titel eingeben und **Eintragen**.
   **Erwartet:** „Schwarzes Brett: Eingetragen“, der Eintrag steht in der Liste. Einen Knopf zum Löschen gibt es noch nicht: Die Seite weiß nicht, dass
   er von dir ist.
3. **Meine Einträge bearbeiten**. clubforge fragt „Schwarzes Brett möchte wissen, wer du bist“. **Zustimmen**.
   **Erwartet:** An deinem Eintrag steht **Löschen**.
4. Öffne die Seite mit dem zweiten Konto. **Erwartet:** Der Eintrag ist da, aber ohne **Löschen**.

Denselben Eintrag sehen alle, die das Plugin nutzen dürfen. Er kommt aus `slots` im Manifest.

## 6. Etwas ändern und neu hochladen

1. Ändere in `~/mein-brett/index.html` die Überschrift „Neuer Eintrag“ in „Was möchtest du anbieten?“.
2. Setze im Manifest `"version": "1.0.1"`.
3. Packen und hochladen wie oben.

**Erwartet:** „Schwarzes Brett 1.0.1 ist aktiv.“, ohne neue Freigabe, denn das Plugin darf nicht mehr als vorher. Lade die Seite neu. Die Einträge sind
noch da.

Mit derselben Versionsnummer lehnt clubforge geänderte Dateien ab (`version_exists`).

## Wie weiter?

- [Liste mit Bearbeiten](../rezepte/liste-bearbeiten.md), [Termine anzeigen](../rezepte/termine-anzeigen.md) und die anderen
  [Rezepte](../rezepte/README.md)
- Nachschlagen: [Brücke](../referenz/bruecke.md), [Sammlungen](../referenz/sammlungen.md), Typen für den Editor in
  [`clubforge-plugin.d.ts`](../sdk/clubforge-plugin.d.ts)
- Fehler der Seite stehen in der Konsole des Browsers. Was die Codes bedeuten: [Fehlersuche](../fehlersuche.md)
