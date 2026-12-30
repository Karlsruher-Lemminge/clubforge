# Konzepte

Wie die Teile eines Plugins zusammenspielen, wer was darf und was der Schutz nicht leistet. Einzelne Felder und Methoden stehen in der
[Referenz](referenz/README.md), was noch keine Funktion hat, in der [Übersicht](README.md#noch-nicht-verfügbar).

## Bausteine und Datenfluss

```text
 Browser eines Mitglieds                         clubforge                       dein Server
┌───────────────────────────────┐   HTTPS   ┌──────────────────┐            ┌─────────────────┐
│ Web-App                       │──────────▶│ prüft Rechte,    │  Webhooks  │                 │
│  ┌─────────────────────────┐  │           │ speichert        │───────────▶│ Dienst          │
│  │ Rahmen: Seite des       │  │           │ Sammlungen       │            │ (freiwillig)    │
│  │ Plugins                 │◀─┼─ Brücke   │                  │◀───────────│                 │
│  └────────────┬────────────┘  │           └──────────────────┘  REST-API  └────────▲────────┘
└───────────────┼───────────────┘                                                    │
                └───────────────── fetch, mit Plugin-Token ──────────────────────────┘
```

- **Manifest:** die Datei `clubforge-plugin.json`. Sie nennt Name, Seiten, Sammlungen, Rechte und Dienst. Was dort nicht steht, gibt es nicht.
- **Web-Paket:** HTML, CSS und JavaScript im ZIP. clubforge liefert es aus und zeigt es in einem abgeschotteten Rahmen.
- **Brücke:** der einzige Weg der Seite zu clubforge, ein Nachrichtenkanal zwischen Rahmen und App. Die App ruft die API mit der Anmeldung des
  Mitglieds auf; Sitzung und Token der App bekommt die Seite nie zu sehen.
- **Sammlungen:** Datensätze des Plugins, gespeichert bei clubforge. Für viele Plugins ersetzen sie Server und Datenbank.
- **Dienst:** dein eigener Server. Er spricht mit der REST-API über ein Token, bekommt Webhooks und prüft Plugin-Token von der Seite.

## Wer etwas darf

Vier Fragen entscheiden nacheinander. Jede prüft der Server.

1. **Hat das Plugin das Recht?** Das Manifest nennt [Rechte](referenz/rechte.md), der Admin erteilt sie.
2. **Darf die Person das Plugin nutzen?** Das legt der Admin mit der [Freigabe](#freigabe-wer-darf-es-nutzen) fest.
3. **Hat die Person zugestimmt?** Nötig, sobald das Plugin sie wiedererkennt.
4. **Darf die Person das selbst?** Über die Brücke sieht eine Seite nie mehr als das Mitglied, das sie geöffnet hat. Bei Sammlungen gelten die
   [Lese- und Schreibkreise](referenz/sammlungen.md#wer-liest-und-schreibt).

Private Gruppen und Termine nur für sie sieht kein Plugin, auch nicht, wenn die Person Mitglied ist. Einzige Ausnahme ist ein
[Plugin für eine einzelne Gruppe](#plugin-für-eine-einzelne-gruppe).

### Rechte

`scopes` sind Pflicht: Lehnt der Admin eines ab, lässt sich das Plugin nicht freigeben. `optional_scopes` darf er einzeln weglassen; angehakt sind sie zunächst nicht. Fehlt der Seite ein
Recht, antwortet die Brücke mit `missing_scope`; dein Plugin soll dann ohne diese Funktion weiterlaufen.

Verlange nur, was du brauchst. Der Admin liest jede Zeile vor der Freigabe, und ein Update mit neuen Rechten wartet wieder auf ihn. Für eigene
Sammlungen und für Karten im eigenen Namespace brauchst du kein Recht zu nennen.

## Identitätsarten

`identity` im Manifest legt fest, ob das Plugin Personen je wiedererkennt.

| | `required` (Vorgabe) | `none` |
|---|---|---|
| Das Plugin kennt | eine Kennung je Person, nach Zustimmung | niemanden |
| Sammlungen | ja | nein |
| Termine, Mitglieder, Gruppen über die Brücke | mit Recht | nein |
| Nachweis für den Dienst | `identity.token` | `access.token`: „jemand aus dem Verein“ |
| Beispiel | Umfrage mit Auswertung je Rolle | Kummerkasten |

**Die Kennung** ist eine UUID, die nur für dieses Plugin gilt. Zwei Plugins können ihre Daten darüber nicht zusammenführen. Sie ist keine Mitglieds-ID: Echte
IDs und Namen bekommt das Plugin nur mit `members:read`, den Namen der Person selbst mit `identity:name`.

**Wirklich anonym ist nur `none`.** Der Nachweis nennt Plugin und Ablauf, sonst nichts, und ist für alle in derselben Stunde gleich. Dein Server sieht trotzdem
IP-Adresse und Uhrzeit. Speichere sie nicht, wenn du Anonymität versprichst.

## Zustimmung

Eine Seite mit `identity: required` darf sofort laufen und lesen, was die Person lesen darf, ohne zu erfahren, wer das ist. Wiedererkennen kann
sie die Person erst nach deren Zustimmung. Die holt [`identity.token`](referenz/bruecke.md#identitytoken): Beim ersten Aufruf zeigt die App einen eigenen Dialog und
nennt, was das Plugin erfährt.

Ohne Zustimmung gilt:

- `mine` ist überall `null`. Eigene Einträge sehen aus wie fremde.
- Was die Person nur als sie selbst liest, antwortet mit `consent_required`: der Filter `mine`, Sammlungen mit `read: ["author"]` und „an mir selbst“
  (`{type: 'member'}` ohne `id`). Rufe dann `identity.token` auf und wiederhole.
- Andere Personen, die nicht zugestimmt haben, stehen als `null` da, etwa in `author`.

Sagt die Person Nein, kommt `consent_denied`, und bis zum Neuladen der App fragt sie nicht wieder. Frage deshalb erst, wenn die Person etwas tut, das die Kennung braucht, und
erkläre vorher, wofür.

Unter **Ich › Plugins** widerruft jede Person ihre Zustimmung. Der Dienst bekommt dann [`ConsentRevoked`](referenz/webhooks.md#consentrevoked) und muss löschen, was er über
sie gespeichert hat. Datensätze in Sammlungen bleiben, nennen sie aber nicht mehr.

## Freigabe: wer darf es nutzen

Am Anfang darf jedes Mitglied das Plugin nutzen. Der Admin kann es auf Vereins-Admins, Vereinsrollen, nicht private Gruppen und einzelne Personen
beschränken. Alle anderen sehen es nicht in ihrer Liste, können keine Seite öffnen, und die API antwortet, als gäbe es das Plugin nicht. Das gilt auch
für Vereins-Admins ohne Freigabe; verwalten können sie es weiter.

Verliert eine Person die Freigabe, ruht ihre Zustimmung: Der Dienst bekommt für sie keine Kennung mehr, auch nicht aus früheren Knöpfen, und ihre Kennung
gilt als unbekannt. Löschhinweise zu ihr kommen weiter. Mit der Freigabe gilt auch die Zustimmung wieder, ohne neue Frage.

**Karten sind davon ausgenommen.** Was der Dienst als [Anzeige-Baustein](referenz/stellen-und-bloecke.md#anzeige-bausteine-des-dienstes) schreibt, und Sammlungen mit `sync: true`
liegen auf den Geräten aller, die den Besitzer sehen. Die App blendet sie ohne Freigabe nur aus. Schreibe dort nichts hinein, was nur Freigegebene wissen dürfen.

## Plugin für eine einzelne Gruppe

Mit `"private_group": true` im Manifest gehört das Plugin zu genau einer Gruppe, die auch privat sein darf. Der Admin wählt sie bei der Freigabe; private Gruppen stehen nur
zur Wahl, wenn der Admin selbst Mitglied ist. Danach gilt:

- Nur Mitglieder der Gruppe sehen und öffnen das Plugin. Wer sie verlässt, verliert den Zugang.
- Alle Sammlungen haben `owner: "rudel"`, sind nur online verfügbar und hängen an dieser Gruppe. Eine andere erreicht das Plugin nicht.
- Die Seite erfährt die Gruppe in [`context.get`](referenz/bruecke.md#contextget) als `group`, mit `admin` für ihre Admins und die Vereins-Admins.
- Einen Dienst, öffentliche Formulare, Werkzeuge für Assistenten und Statistik gibt es damit nicht, und als Rechte nur `identity:name`, `members:checks` und `documents:write`. Aus der Gruppe heraus kommt damit nur, was das Plugin als [Dokument](rezepte/plan-als-pdf.md) übergibt, und das erst, wenn ein Vereins-Admin dafür einen Ordner wählt.
- Wechseln lässt sich die Gruppe nur, solange das Plugin keine Daten hat.

Dazu passen [verknüpfte Sammlungen](referenz/sammlungen.md#verknüpfte-sammlungen): Sie halten zu jeder Veranstaltung einen Termin in der Gruppe aktuell. Ein ganzes Plugin dafür
ist der [Helferplan](../../plugins/beispiele/helferplan/README.md).

## Rollen des Plugins

Unter `roles` erfindet dein Plugin eigene Rollen, etwa „Kasse“. Wer sie hat, bestimmt der Admin bei der Freigabe über Vereinsrollen oder Personen. Verwenden kannst du sie:

- als `role:<id>` in `read` und `write` einer Sammlung; das setzt der Server durch,
- in `visible_to` einer Stelle: Eine Seite, die nur an Stellen mit `visible_to` steht, öffnen nur diese Rollen,
- im Dienst, über `roles` im Plugin-Token (Recht `identity:roles`) oder über [`GET /plugin`](referenz/dienst.md#eigenes-plugin).

`club_admin` gibt es immer und meint die Vereins-Admins. Sie lesen eine Sammlung **nicht** von selbst; dafür muss `role:club_admin` in `read` stehen.

`visible_to` schützt keine Daten. Die Dateien des Pakets sind öffentlich, und wer die Adresse kennt, kann sie lesen. Vertrauliches gehört in eine Sammlung mit passendem `read`.

## Beschränkung auf Gruppen

Kann ein Plugin etwas anlegen, fragt die Verwaltung: **im ganzen Verein** oder **nur für ausgewählte Gruppen**. Mit Beschränkung lassen sich Datensätze und Karten nur noch
dort anlegen und ändern, wo eine ausgewählte Gruppe beteiligt ist:

| Besitzer | Erlaubt bei Beschränkung |
|---|---|
| `club` | nie, auch nicht mit Rolle; die Seite bekommt `rejected` mit `limited_to_groups` |
| `rudel` | ausgewählte Gruppen |
| `event`, `occurrence` | Termine mit mindestens einer ausgewählten Gruppe; vereinsweite Termine, sobald irgendeine Gruppe ausgewählt ist |
| `member` | an sich selbst: Mitglieder ausgewählter Gruppen, außerdem wer über eine Rolle schreibt. Der Dienst: an Mitgliedern ausgewählter Gruppen |

Lesen und Löschen beschränkt das nicht, ebenso wenig Benachrichtigungen: Termine, Mitglieder und Webhooks bekommt der Dienst im Rahmen seiner Rechte aus dem
ganzen Verein. Ausnahmen: Zusagen und Anwesenheit einzelner Personen, eigene Termine und der Chat gehen überhaupt nur mit ausgewählten Gruppen und nur dort. Wird eine ausgewählte Gruppe privat, bleibt die Beschränkung bestehen. Was erlaubt ist, liest der Dienst in `groups` von `GET /plugin`: `null` heißt ohne Beschränkung.

**Zeig nicht mehr als die App.** Mit `events:read` bekommt der Dienst auch Termine, die nur für einzelne, nicht private Gruppen sind; `rudel_ids` nennt sie. Schreibt er so
einen Termin in eine Karte für den ganzen Verein, lesen ihn alle. clubforge verhindert das nicht, der Dienst muss filtern:

- **Für den ganzen Verein** (Karte, Benachrichtigung, Sammlung): nur Termine mit leerem `rudel_ids`.
- **Für eine Gruppe:** dazu Termine, bei denen diese Gruppe in `rudel_ids` steht.

Unproblematisch sind Abschnitte am Termin selbst und `events.list` auf einer Seite: Dort sieht jede Person nur ihre Termine. Mehr dazu unter
[Datenschutz](datenschutz.md#nicht-mehr-zeigen-als-die-app).

## Abschottung

Der Rahmen einer Plugin-Seite hat keinen eigenen Ursprung (`sandbox` ohne `allow-same-origin`), und eine strenge Content-Security-Policy gilt für jede Datei. Für dich heißt das:

| Geht nicht | Stattdessen |
|---|---|
| Skript direkt im HTML, `onclick="…"`, `eval`, Web Worker | eigene `.js`-Dateien, `addEventListener` |
| Skripte, Schriften, Bilder von fremden Hosts | alles ins Paket legen |
| `fetch` irgendwohin | nur zum eigenen Dienst und zu bestätigten `connect_hosts` |
| Cookies, `localStorage`, IndexedDB | Sammlungen |
| Formular an eine Adresse abschicken | `submit` im Skript abfangen und die Brücke benutzen |
| `alert()`, `confirm()`, `prompt()`: tun nichts, `confirm()` liefert immer `false` | Hinweis und Rückfrage auf der Seite selbst, etwa mit `<dialog>`; kurze Meldung mit [`ui.toast`](referenz/bruecke.md#uitoast) |
| Links und Fenster nach außen | [`ui.openExternal`](referenz/bruecke.md#uiopenexternal), in die App [`ui.navigate`](referenz/bruecke.md#uinavigate), in einen Chat [`ui.share`](referenz/bruecke.md#uishare) |
| `focus()`, bevor jemand auf der Seite getippt oder geklickt hat: Chrome übergeht es mit einer Meldung in der Konsole | nur nach einer Bedienung, `if (navigator.userActivation?.hasBeenActive ?? true) …` |
| zu einer anderen Seite des Pakets weiterleiten | `ui.navigate` auf `/plugin/<id>/<seite>`; ein zweites Dokument im Rahmen beendet die Brücke |

Genau gilt für den Rahmen `sandbox="allow-scripts allow-forms allow-downloads"` und für jede Datei diese Policy. `<paket>` ist die Adresse deines Pakets, `<hosts>` sind Dienst und bestätigte `connect_hosts`:

```text
default-src 'none'; script-src <paket>; style-src <paket> 'unsafe-inline'; img-src <paket> data: blob:;
font-src <paket> data:; media-src <paket> blob:; connect-src <paket> <hosts>; worker-src 'none';
form-action 'none'; base-uri 'none'
```

Ob deine Seite damit zurechtkommt, zeigt [`plugin.py serve`](referenz/bruecke.md#ohne-testverein-ausprobieren) schon ohne Testverein.

ES-Module, Stylesheets (auch `style="…"`), Bilder, Schriften und Downloads aus dem eigenen Paket funktionieren. Verwende relative Adressen, denn der Pfad enthält die Version.

**Selbst erzeugte Dateien herunterladen** (CSV, Bericht) geht nach einem Klick auch, geprüft in Chrome und WebKit:

```js
function download(name, text, type) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
```

Beginnt eine Zelle einer CSV mit `=`, `+`, `-` oder `@`, rechnet Excel damit. Setz vor fremden Text ein `'`.

**Bibliotheken, die einen Web Worker starten,** laufen nur, wenn sie auch ohne auskommen. PDF.js etwa liest Text im Hauptthread, wenn du seinen Worker-Teil vorher als Modul lädst: `await import('./pdfjs/pdf.worker.min.mjs')`, dann `getDocument({ data, useWorkerFetch: false, useWasm: false })`.

Ein Dienst, den die Seite mit `fetch` erreicht, muss CORS erlauben: `Access-Control-Allow-Origin: *`, denn der Rahmen schickt `Origin: null`. Cookies kommen nie mit; weise die Person über das Plugin-Token nach.

## Sammlungen und Sync

Jede Sammlung hat ein Schema, einen Besitzer (woran jeder Datensatz hängt) und zwei Kreise: wer liest, wer schreibt. Mit `sync` entscheidest du, wo die Daten liegen.

| | `sync: false` (Vorgabe) | `sync: true` |
|---|---|---|
| Liegt | nur auf dem Server | zusätzlich auf den Geräten aller, die den Besitzer sehen |
| `read` | frei wählbar | nur `["viewers"]` |
| Ein Datensatz | bis 64 KiB | bis 16 KiB |
| Der Dienst liest | mit `plugin` in `read` | nie |
| Umstellen | auf `true` nach neuer Freigabe | nicht zurück; lege eine neue Sammlung an |

Nimm im Zweifel `sync: false`. `sync: true` lohnt sich für Formulare und Tabellen im Manifest: Die App zeigt sie auch ohne Netz und schickt Einträge später ab. Eigene Seiten lesen über die Brücke immer vom Server.

## Fassungen und Updates

`version` besteht aus drei Zahlen. Jedes geänderte Paket braucht eine höhere; dieselbe Version mit anderem Inhalt lehnt der Server mit `version_exists` ab.

Weitet ein Update nichts aus, ist es nach dem Hochladen sofort aktiv. Sonst wartet es auf eine neue Freigabe, und die alte Fassung läuft weiter. Eine Freigabe brauchen:

- neue Rechte, auch ein bisher freiwilliges, das Pflicht wird, und neue Webhooks,
- `identity` von `none` auf `required`, ein neuer Name oder Herausgeber,
- das erste Web-Paket, ein neuer, geänderter oder entfernter Dienst, neue `connect_hosts` oder `egress_hosts`,
- neue Sammlungen, ein anderer Besitzer, größere Lese- oder Schreibkreise, `sync` von `false` auf `true`,
- neue Einstellungen mit `page: true` und neue Rollen in `stats.visible_to`,
- ein geändertes `private_group`, eine neue oder geänderte Verknüpfung (`link`) einer Sammlung, neue oder geänderte `checks`,
- neue oder geänderte Werkzeuge für Assistenten (`tools`), auch wenn sich nur die Beschreibung ändert.

clubforge behält die aktive, die vorige und die wartende Fassung. Mit **Zurück zu …** dreht der Admin ein Update zurück; Daten ändert das nicht. Darf die vorige mehr als die aktive, braucht auch das eine Freigabe. Eine schon offene Seite
arbeitet bis zum Neuladen mit dem alten Code weiter.

**Daten älterer Fassungen bleiben, wie sie sind.** Ein neues Schema gilt erst beim nächsten Schreiben. Lies deshalb fehlertolerant und mache neue Felder freiwillig: [Sammlungsschema ändern](rezepte/schema-aendern.md).

## Lebenszyklus

| Schritt | Was geschieht |
|---|---|
| Hochladen | Der Server prüft Manifest und Paket. Beim ersten Mal wartet das Plugin immer auf Freigabe |
| Freigeben | Admin wählt Rechte, Personen, Rollen, Gruppen, Hosts und Adresse des Dienstes. Mit Dienst erscheinen Token und Webhook-Geheimnis genau einmal |
| Einstellen | Admin füllt `settings`; der Dienst bekommt `PluginSettingsChanged` |
| Betrieb | Mitglieder öffnen Seiten und stimmen zu. Das Token des Dienstes gilt ein Jahr |
| Abschalten | Seiten und API antworten nicht mehr, Daten bleiben |
| Mitglied tritt aus | Der Dienst bekommt `MemberDeactivated`, nach der Bedenkzeit `MemberAnonymized`, sofern er die Person kennt |
| Entfernen | Alle Datensätze, Karten, Zustimmungen und Kennungen werden **sofort und endgültig** gelöscht. Der Dienst bekommt `PluginUninstalled` und muss seine Kopien löschen |

## Grenzen des Schutzes

Die Abschottung hält ein Plugin von Sitzung, Daten und Oberfläche der App fern. Sie macht ein unbekanntes Plugin nicht vertrauenswürdig.

- **Was die Seite sieht, kann sie weitergeben.** Die Policy sperrt fremde Hosts für `fetch`, Bilder und Skripte. WebRTC sperrt sie in keinem Browser, `preconnect` nicht in Safari. Ein bösartiges Paket
  kann darüber Daten hinausschicken.
- **Eine Seite kann täuschen.** Sie darf aussehen wie die App und nach allem fragen. Name und Herausgeber stehen im Manifest; clubforge prüft nicht, ob sie stimmen.
- **Das Paket ist öffentlich.** Jede Datei lässt sich ohne Anmeldung laden. Keine Schlüssel, Namen oder internen Texte hineinlegen.
- **Der Dienst liegt außerhalb.** Was er gelesen hat, hat er. Widerruf und Entfernen lösen eine Meldung aus; ob er löscht, kann clubforge nicht prüfen.
- **Eine Kennung ist kein anonymer Datensatz.** Wer eine Person an ihren Antworten erkennt, kennt danach alle ihre Einträge.
- **Kleine Gruppen verraten sich.** Ein Datensatz mit Uhrzeit in einer Gruppe aus drei Personen ist auch ohne Namen zuzuordnen.

Was die Abschottung nicht leistet, müssen Autor:innen und Verein leisten: [Wer verantwortlich ist](README.md#wer-verantwortlich-ist). Beim Plugin aus dem eigenen Verein
heißt das vor allem, dass eine zweite Person den Code liest. Kommt es von außen, installiere es nur, wenn du dem Herausgeber traust, oder lies den Code: Er steht lesbar im ZIP,
sofern er nicht gebündelt ist.
