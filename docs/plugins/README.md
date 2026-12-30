# Plugins für clubforge

Ein Plugin erweitert clubforge für einen Verein, ohne dass jemand clubforge selbst ändert: eine Umfrage mit Auswertung, eine
Materialliste, ein Kummerkasten, eine Karte mit dem Hallenplan. Es besteht aus einer Beschreibung (dem **Manifest**), auf Wunsch
eigenen Webseiten und auf Wunsch einem eigenen Server. Ein Vereins-Admin schaltet
einmal **Verwaltung › Module › Integrationen** ein, lädt das Plugin unter **Verwaltung › Plugins** hoch, sieht dort, was es darf, und gibt es frei.

Meist gehört ein Plugin genau einem Verein: Ein paar Leute schreiben, was ihnen fehlt, und laden es im eigenen Verein hoch. Einen Marktplatz gibt es nicht,
und du musst nichts veröffentlichen.

Diese Seite hilft bei der Entscheidung, zeigt das kleinste vollständige Plugin und sagt, wo was steht.

## Wer verantwortlich ist

Für ein Plugin sind die verantwortlich, die es schreiben, und der Verein, der es einsetzt, nicht clubforge. Das betrifft Pflege, Sicherheit und Datenschutz.
clubforge begrenzt, was ein Plugin darf, prüft aber weder seinen Code noch, was es mit Daten macht. Klärt deshalb vor dem Einsatz:

- **Wer pflegt es?** Mindestens zwei Personen sollten an Code und Zugänge kommen, auch wenn jemand aufhört.
- **Wer probiert es nach einem Update** von clubforge im Testverein aus?
- **Wer betreibt den Dienst,** falls es einen gibt, und sichert und löscht dessen Daten?
- **Wer beantwortet Fragen zum Datenschutz?** Siehe [Datenschutz](datenschutz.md).

## Was heute geht

| Du willst … | Geht | Womit |
|---|---|---|
| eigene Seiten, in den Apps über den Browser des Geräts | ja | [Web-Paket](#bauarten) |
| Menüeintrag, der eine Seite öffnet, auf allen Geräten | ja | [`slots`](referenz/stellen-und-bloecke.md#stellen) |
| feste Karte unter „Verein“, am Termin, in einer Gruppe oder im eigenen Profil, mit Link zur Seite | ja | [`slots`](referenz/stellen-und-bloecke.md#stellen) |
| Formular und Liste ohne Programmieren, auf allen Geräten | ja | [Blöcke](rezepte/formular-ohne-code.md) |
| Eingaben speichern und wieder anzeigen, mit Rechten je Rolle | ja | [Sammlungen](referenz/sammlungen.md) |
| Termine, Gruppen und Mitglieder lesen | ja | [Brücke](referenz/bruecke.md) oder [Dienst](referenz/dienst.md) |
| eine Karte mit eigenem, veränderlichem Inhalt, auf allen Geräten | ja, mit Dienst | [Anzeige-Bausteine](referenz/stellen-und-bloecke.md#anzeige-bausteine-des-dienstes) |
| auf Termine, Zusagen und Knöpfe reagieren | ja, mit Dienst | [Webhooks](referenz/webhooks.md) |
| eigene Termine anlegen und pflegen | ja, mit Dienst | [`PUT /events/{key}`](referenz/dienst.md#eigene-termine) |
| den Verein oder Gruppen benachrichtigen | ja, mit Dienst | [`POST /notify`](referenz/dienst.md#benachrichtigung-senden) |
| Pläne und Listen als PDF bauen und im Google Drive des Vereins ablegen | ja, ab 0.9.2 | [Plan als PDF ablegen](rezepte/plan-als-pdf.md) |
| ein Plugin nur für eine einzelne, auch private Gruppe, dessen Einträge Termine und Zusagen der Gruppe pflegen | ja | [`private_group`](konzepte.md#plugin-für-eine-einzelne-gruppe), [verknüpfte Sammlungen](referenz/sammlungen.md#verknüpfte-sammlungen) |
| einzelne Personen oder eine Rolle benachrichtigen | ja, von einer Seite nur mit festem Text | [`notify.send`](referenz/bruecke.md#notifysend), [`POST /notify`](referenz/dienst.md#an-personen-oder-eine-rolle) |
| im Kanal einer Gruppe schreiben und auf @Name antworten | ja, mit Dienst | [`POST /messages`](referenz/dienst.md#im-kanal-einer-gruppe-schreiben) |
| zu festen Zeiten etwas tun | ja, mit Dienst | [Zeitplan](referenz/manifest.md#schedule) |
| Statistik über Zu- und Absagen zeigen | ja, ohne Namen | [`stats.series`](referenz/bruecke.md#statsseries) |
| Assistenten wie Claude Fragen zu den Daten des Plugins beantworten | ja, nur lesend | [`AssistantTool`](referenz/manifest.md#assistanttool) |
| die Mitgliederliste aus einer anderen Verwaltung liefern | ja, mit Dienst | [Mitgliederliste](referenz/dienst.md#mitgliederliste-liefern) |
| Daten des Plugins sichern oder aus einer Tabelle einlesen | ja, als Vereins-Admin | [Daten sichern und einlesen](betrieb.md#daten-sichern-und-einlesen) |
| neue Fassungen anbieten, die der Verein auf Knopfdruck holt | ja | [`update_url`](referenz/manifest.md#neue-fassungen-melden) |
| den Dienst direkt neben clubforge laufen lassen | ja, als Container | [Dienst neben clubforge](betrieb.md#dienst-neben-clubforge) |
| lesen, wer zu- oder absagt | ja, mit Dienst und nur mit Zustimmung | [`GET /commitments`](referenz/dienst.md#zusagen-lesen) |
| lesen, wer beim Termin war | ja, mit Dienst und nur mit Zustimmung | [`GET /attendance`](referenz/dienst.md#anwesenheit-lesen) |
| Fotos und PDFs annehmen | ja | [Dateien](referenz/sammlungen.md#dateien) |
| ein Formular für Leute ohne Konto | ja, mit Prüfung jeder Einsendung | [Öffentliche Formulare](referenz/oeffentlich.md) |
| anonyme Rückmeldungen | ja, mit Dienst | `identity: none`, siehe [Identitätsarten](konzepte.md#identitätsarten) |

## Noch nicht verfügbar

Manches steht schon im Manifest-Schema, hat aber noch keine Funktion. Der Prüfer nimmt es an, die App tut damit nichts. Plane damit nicht.

Was davon in welcher App ankommt:

| Baustein | Server nimmt an | Web | iOS, Android | Desktop |
|---|---|---|---|---|
| Karten und Menüeinträge des Dienstes (`PUT /ext`: `ui.card`, `ui.section`, `ui.menu`) | ja | ja | ja | ja |
| Seite `kind: app` | ja | ja | ja, Knopf zum Browser | ja, Knopf zum Browser |
| Seite `kind: link` | ja | ja, als Knopf | ja, als Knopf | ja, als Knopf |
| Seite `kind: blocks` | ja | ja | ja | ja |
| Seite `kind: external_app` | ja | nur Hinweis | nur Hinweis | nur Hinweis |
| `slots`: `nav.sidebar`, `nav.more`, `admin.page` | ja | ja | ja | ja |
| `slots`: `home.card`, `event.section`, `event.aside`, `event.form`, `group.section`, `profile.section` | ja | ja | ja | ja |
| Blöcke im Manifest: feste Karte, `ui.form`, `ui.table` | ja | ja | ja | ja |

„Nur Hinweis“: Die Adresse öffnet sich, statt des Inhalts steht dort ein Satz. Formulare und
Tabellen aus dem Manifest gibt es ab clubforge 0.8.7: [Rezept ohne Programmieren](rezepte/formular-ohne-code.md).

Diese Funktionen fehlen noch:

- **Handeln im Namen einer Person** (`act.run` und die Rechte `act:…`), etwa für sie zusagen. Eine eigene App mit
  clubforge-Anmeldung kann das schon: [Im Namen der Person handeln](../apps/README.md#im-namen-der-person-handeln).
- **Eigene Neuigkeiten** (`news:write`).
- **Eingebettete fremde Anwendungen** (`kind: external_app`). Nimm `kind: link` oder eine [eigene App](../apps/README.md).

Das ist Absicht und bleibt so:

- **In den Apps für iOS, Android und Desktop laufen keine Plugin-Seiten.** Dort öffnet ein Knopf sie im [Browser des Geräts](#am-handy).
- **Menschen ohne Konto** sehen nur [öffentliche Plugins ohne Identität](betrieb.md#öffentlich) und
  [öffentliche Formulare](referenz/oeffentlich.md).
- **Mails sendet clubforge nicht für Plugins.** Nimm [Benachrichtigungen](referenz/dienst.md#benachrichtigung-senden).

Rechte ohne Funktion:

<!-- erzeugt: rechte-ohne-funktion -->
| Recht | Vorgesehen für |
| --- | --- |
| `news:write` | Eigene Neuigkeiten veröffentlichen |
| `act:commitment.set` | Im Namen der Person zu- oder absagen |
| `act:event.create` | Im Namen der Person Termine anlegen |
| `act:event.update` | Im Namen der Person Termine ändern |
| `act:occurrence.update` | Im Namen der Person Einzeltermine ändern |
| `act:occurrence.cancel` | Im Namen der Person Einzeltermine absagen |
| `act:occurrence.set_responsibles` | Im Namen der Person Verantwortliche festlegen |
| `act:news.create` | Im Namen der Person Neuigkeiten anlegen |
| `act:news.publish` | Im Namen der Person Neuigkeiten veröffentlichen |
<!-- Ende erzeugt -->

Methoden der Brücke, die mit `unavailable` antworten:

<!-- erzeugt: methoden-ohne-funktion -->
| Methode | Recht |
| --- | --- |
| `act.run` | `act:<command>` |
<!-- Ende erzeugt -->

## Bauarten

| Bauart | Was du lieferst | Nimm sie, wenn |
|---|---|---|
| **Web-Paket** | ZIP mit Manifest, HTML, CSS und JavaScript | Mitglieder etwas eingeben, ansehen oder auswerten. Kein Server nötig |
| **Nur Dienst** | Manifest und ein Programm auf deinem Server | du Karten zeigst, benachrichtigst oder auf Ereignisse reagierst, aber keine eigene Seite brauchst |
| **Web-Paket und Dienst** | beides | Geheimnisse, fremde Schnittstellen, eigene Datenbank oder Arbeit ohne offene Seite dazukommen |

Drei Fragen genügen meist:

1. **Muss etwas geschehen, wenn niemand die Seite offen hat?** Ja: Dienst.
2. **Brauchst du einen Schlüssel, den niemand sehen darf?** Ja: Dienst. Alles im Web-Paket ist öffentlich lesbar.
3. **Sollen Eingaben anonym sein?** Ja: `identity: none` und Dienst. Sammlungen gibt es dann nicht.

Reicht eine Karte oder ein Skript ohne eigene Seite, Rollen und Einstellungen, genügt auch ein [Dienstkonto ohne Plugin](../api/integration.md).

## Kleinstes vollständiges Plugin

Drei Dateien in einem Ordner `hallo/`, dazu das SDK als vierte. Die Seite begrüßt die Person und zählt ihre Besuche.

`clubforge-plugin.json`:

```json
{
  "manifest": 1,
  "id": "hallo",
  "version": "1.0.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Hallo" },
  "description": { "de": "Zählt, wie oft du diese Seite geöffnet hast." },
  "publisher": { "name": "Beispielverein" },
  "pages": [
    { "id": "start", "title": { "de": "Hallo" }, "kind": "app", "path": "index.html" }
  ],
  "slots": [{ "slot": "nav.more", "page": "start" }],
  "collections": {
    "besuche": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["anzahl"],
        "properties": { "anzahl": { "type": "integer", "minimum": 1 } }
      },
      "owner": "member",
      "read": ["author"],
      "write": ["author"]
    }
  }
}
```

`index.html`:

```html
<!doctype html>
<html lang="de">
  <meta charset="utf-8">
  <title>Hallo</title>
  <p id="text">Lädt …</p>
  <button id="ok" hidden>Zählen</button>
  <script type="module" src="app.js"></script>
</html>
```

`app.js`:

```js
import { BridgeError, connect } from './clubforge-plugin.js';

const text = document.getElementById('text');
const button = document.getElementById('ok');
const bridge = await connect();

async function count() {
  const { records } = await bridge.call('records.list', { collection: 'besuche', mine: true });
  const old = records[0];
  const data = { anzahl: old ? Number(old.data.anzahl) + 1 : 1 };
  if (old) await bridge.call('records.put', { collection: 'besuche', id: old.id, owner: old.owner, version: old.version, data });
  else await bridge.call('records.put', { collection: 'besuche', owner: { type: 'member' }, data });
  text.textContent = `Besuche: ${data.anzahl}`;
}

button.addEventListener('click', async () => {
  try {
    await bridge.call('identity.token', {}); // fragt beim ersten Mal nach der Zustimmung
    button.hidden = true;
    await count();
  } catch (e) {
    text.textContent = e instanceof BridgeError && e.code === 'consent_denied' ? 'Ohne Zustimmung zähle ich nicht.' : 'Das hat nicht geklappt.';
  }
});

try {
  await count();
} catch (e) {
  if (!(e instanceof BridgeError) || e.code !== 'consent_required') throw e;
  text.textContent = 'Darf ich deine Besuche zählen?';
  button.hidden = false;
}
```

Dann das SDK dazulegen, prüfen und packen:

```sh
cp docs/plugins/sdk/clubforge-plugin.js hallo/
python3 scripts/plugin.py serve hallo       # ausprobieren unter http://127.0.0.1:8400/
python3 scripts/plugin.py check hallo
python3 scripts/plugin.py pack hallo        # schreibt hallo-1.0.0.zip
```

`check` braucht Docker und das [Server-Image](#was-du-brauchst); ohne geht `--quick` mit weniger Prüfungen. `pack` nennt alle Dateien im
Paket. Sie sind nach dem Hochladen öffentlich: Tokens und Passwörter gehören nicht hinein. Hochladen und freigeben zeigt der
[Schnellstart](schnellstart/README.md).

## So kommen Mitglieder auf die Seite

Nenne die Seite unter `slots`, dann hat sie einen Menüeintrag: am großen Bildschirm in der Seitenleiste, am Handy unter **Verein › Apps** und unter
**Ich › Dein Verein**. Ihn sieht nur, wer die Seite öffnen darf. Alle Stellen: [Stellen und Blöcke](referenz/stellen-und-bloecke.md#stellen).

Jede Seite hat außerdem eine feste Adresse, `https://verein.example.org/plugin/<id>/<seite>`, hier `/plugin/hallo/start`. Verlinke sie zum
Beispiel in einer Neuigkeit, in einer Benachrichtigung des Dienstes (`url`) oder in einer Karte. Mit `?target=…` öffnest du etwas Bestimmtes; die Seite liest
den Wert aus [`context.get`](referenz/bruecke.md#contextget) als `target`. In einem Chat erscheint die Adresse als Karte mit dem Namen der App. Oben rechts
hat jede Seite ein Symbol zum Teilen, einen eigenen Knopf mit fertigem Text baust du mit [`ui.share`](referenz/bruecke.md#uishare).

### Am Handy

Die Apps für iOS, Android und Desktop führen keinen fremden Code aus. Statt der Seite steht dort **Im Browser öffnen**. Der Knopf öffnet sie im
Browser des Geräts, ohne dass sich jemand noch einmal anmeldet: Der Link gilt einmal und zwei Minuten lang. Im Browser steht zuerst, für wen
die Seite geöffnet wird, dann startet sie mit derselben Brücke und demselben `target`. Für dein Plugin ändert sich nichts, außer:

- Nach 60 Minuten, nach dem Neuladen oder wenn sich die Person in der App abmeldet, ist Schluss. Die Meldung führt zurück in die App.
- `ui.navigate` wechselt nur zwischen Seiten deines Plugins. Andere Seiten von clubforge gibt es dort nicht.
- `ui.share` antwortet mit `unavailable`. Teilen geht in der App über das Symbol neben dem Namen der Seite.
- Ohne Netz bleibt der Menüeintrag stehen, die Seite öffnet sich nicht.

## Was du brauchst

Den Quellcode von clubforge brauchst du nicht. Es genügen `docs/plugins/` mit dem SDK, `scripts/plugin.py` mit `plugin_serve.py` und `plugin_serve.html`, eine Vorlage aus `plugins/vorlagen/` und Python ab 3.9.

| Prüfung | Braucht | Sagt |
|---|---|---|
| `check` und `pack` | Docker und das Server-Image `clubforgeapp/clubforge`, einmal mit `docker pull` geladen; `check` nennt den genauen Namen | ob der Server das Paket annimmt, mit jeder Fehlerstelle |
| `check --quick` und `pack --quick` | nur Python | die häufigsten Fehler; ein Plugin mit falschem Schema fällt erst beim Hochladen auf |
| `serve` | nur Python und einen Browser | wie die Seiten aussehen und sich verhalten, in einem [Nachbau](referenz/bruecke.md#ohne-testverein-ausprobieren); endgültig zählt der Testverein |

Fehlt Docker oder das Image, endet die volle Prüfung mit Rückgabewert 3 und packt nichts. Nimm dann `--quick`: Beim Hochladen prüft der Server ohnehin noch einmal
und nennt jeden Fehler.

## Das SDK

Das SDK liegt auf keiner Paket-Registry. Du brauchst nur eine Datei: [`sdk/clubforge-plugin.js`](sdk/clubforge-plugin.js), ein ES-Modul ohne
Abhängigkeiten. Kopiere sie in dein Paket und importiere sie mit `./clubforge-plugin.js`. Für Hilfe im Editor und Prüfung mit TypeScript lege
[`clubforge-plugin.d.ts`](sdk/clubforge-plugin.d.ts) daneben. Ein Bundler ist nicht nötig, stört aber auch nicht.

## Wegweiser

| Du suchst | Hier |
|---|---|
| Schritt für Schritt bis zum laufenden Plugin | [Schnellstart](schnellstart/README.md) |
| Fertige Lösungen für häufige Aufgaben | [Rezepte](rezepte/README.md) |
| Ein ganzes Plugin zum Ansehen und Kopieren | [Materialausleihe](../../plugins/beispiele/materialausleihe/README.md), [weitere Beispiele](../../plugins/beispiele/README.md) |
| Wie die Teile zusammenspielen: Rechte, Zustimmung, Abschottung, Updates | [Konzepte](konzepte.md) |
| Jedes Feld, jede Methode, jede Grenze | [Referenz](referenz/README.md) |
| Installieren, freigeben, aktualisieren, entfernen | [Betrieb](betrieb.md) |
| Was Verein und Herausgeber beachten müssen | [Datenschutz](datenschutz.md) |
| Fehlermeldungen und ihre Ursachen | [Fehlersuche](fehlersuche.md) |
| Regeln für Coding-Agenten | [AGENTS.md](AGENTS.md), dazu [llms.txt](llms.txt) und [llms-full.txt](llms-full.txt) |
| Werkzeug ohne Plugin, nur mit Dienstkonto | [Integrations-API](../api/integration.md), [Webhooks](../api/webhooks.md) |
