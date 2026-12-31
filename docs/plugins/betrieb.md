# Plugins betreiben

Für Vereins-Admins und alle, die Plugins betreuen: hochladen, prüfen, freigeben, aktualisieren und entfernen. Am Ende steht, was du brauchst, wenn du selbst den Dienst eines
Plugins betreibst.

Alles hier findest du im Browser unter **Verwaltung › Plugins**. Ein installiertes Plugin ist dort eine Zeile; tippe darauf, dann klappen seine Einstellungen und Knöpfe auf. Hochladen sowie Daten sichern und einlesen gehen nur dort, alles andere auch in der Handy-App. Fehlt der Punkt, schalte
unter **Verwaltung › Module** das Modul **Integrationen** ein.

## Vor dem Hochladen

Für ein Plugin, seine Pflege, Sicherheit und den Datenschutz sind die **Autor:innen und euer Verein** verantwortlich, nicht clubforge. Meist schreiben es ein paar Leute aus dem
eigenen Verein, und wer es freigibt, kennt sie oder gehört selbst dazu. Kläre vorher:

1. **Wer pflegt es?** Wer behebt Fehler, und wer übernimmt Code, Server und Zugänge, wenn jemand aufhört? Findet sich niemand mehr, schaltet das Plugin ab.
2. **Läuft ein Dienst außerhalb?** Dann verlassen Daten euren Server. Wer betreibt ihn, wo, und braucht ihr einen Vertrag dafür? Siehe
   [Datenschutz](datenschutz.md).
3. **Gibt es einen Testverein?** Probiere es dort zuerst.

Kommt ein Plugin ausnahmsweise von außerhalb: Den Namen des Herausgebers trägt der Autor selbst ein, clubforge prüft ihn nicht. Nimm die Datei nur aus einer Quelle, der du vertraust.

## Hochladen und freigeben

**Plugin hochladen** nimmt ein ZIP-Paket oder ein einzelnes Manifest (JSON). Danach steht das Plugin unter **Installiert** mit dem Hinweis **Freigabe nötig**.
Bis du es freigibst, läuft nichts.

| Abschnitt | Worauf du achtest |
|---|---|
| **Was das Plugin tut** | Erkennt es Mitglieder? Schickt es Daten nach draußen? Was speichert es, und wer liest das? |
| **Für wen ist es?** | nur bei einem Plugin für eine einzelne Gruppe: Wähle sie. Nur ihre Mitglieder sehen es. Private Gruppen stehen zur Wahl, wenn du selbst Mitglied bist. Wechseln geht nur, solange das Plugin keine Daten hat |
| **Wer darf es nutzen?** | **Alle** oder **Auswahl**: Vereins-Admins, Vereinsrollen, Gruppen, einzelne Personen |
| **Rechte** | **Pflicht** gehört dazu, sonst läuft es nicht. **Freiwillig** ist bei der ersten Freigabe nicht angehakt: Hake an, was du erlauben willst, oder ergänze es später. Was es lesen darf, kann es auch weitergeben |
| **Nur für ausgewählte Gruppen** oder **Im ganzen Verein** | siehe unten. Ohne Wahl bleibt der Knopf gesperrt |
| **Verbindungen der Plugin-Seiten** | fremde Server, die die Seiten ansprechen möchten |
| **Rollen** | wer im Plugin welche Aufgabe hat, etwa „Auswertung“. Ohne Zuordnung sieht diese Daten oft niemand |
| **Adresse des Dienstes** | nur bei einem Dienst außerhalb; nennt dir der Herausgeber. Ein Dienst neben clubforge braucht keine, ihn richtet ein, wer den Server betreibt ([unten](#dienst-neben-clubforge)) |

**Freigeben und aktivieren** schaltet es ein. Bei einem Dienst erscheinen dann einmalig **Neues Token des Dienstes** und **Neues Geheimnis für Webhooks**. Gib
beides dem Betreiber auf sicherem Weg, nicht per Chat oder Mail.

### Im ganzen Verein oder nur für Gruppen?

Die Wahl begrenzt, wo das Plugin etwas **anlegt oder ändert**. Heißen Gruppen bei euch anders, steht dort euer Wort.

- **Im ganzen Verein:** überall. Nötig, wenn Einträge oder Karten am Verein selbst hängen, etwa ein Schwarzes Brett.
- **Nur für ausgewählte Gruppen:** nur dort und an deren Terminen. Ohne ausgewählte Gruppe nirgends.

Beim **Lesen** hilft die Auswahl kaum: Termine und Mitglieder, für die es ein Recht hat, sieht das Plugin im ganzen Verein. Nur für ausgewählte Gruppen liest es, wer
zusagt und wer da war. Private Gruppen und Termine nur für sie sieht es nie, außer es gehört zu genau dieser Gruppe (**Für wen ist es?**).

Sieh dir nach der Freigabe die Karten und Mitteilungen des Plugins an: Steht auf einer Karte für alle ein Termin, der nur für eine Gruppe gedacht ist, melde es den Autor:innen und schalte
das Plugin so lange ab. clubforge kann das nicht verhindern ([Regel](datenschutz.md#nicht-mehr-zeigen-als-die-app)).

### Termine des Plugins

Mit dem Recht „Eigene Termine anlegen und ändern“ trägt ein Plugin Termine in den Kalender ein; am Termin steht „über ‹Name›“. Was ihr daran von
Hand ändert, bleibt. Trägt es Verantwortliche ein, dürfen diese den Termin bearbeiten und sehen, wer teilnimmt.

- **Gesperrt nach zu vielen Änderungen:** Sagt es binnen einer Stunde sehr viele Termine ab oder verlegt sie, hält clubforge es an und meldet
  es allen Vereins-Admins. Prüft erst, was geschah, dann **Wieder freigeben** (für eine Stunde).
- **Entfernen:** Ihr wählt, ob die Termine stehen bleiben oder die künftigen entfallen. Installiert ihr dasselbe Plugin später wieder, bietet clubforge
  an, die früheren Termine zu übernehmen. Ohne das legt es sie ein zweites Mal an.

### Plugins im Chat

Mit dem Recht „In Kanälen schreiben“ schreibt ein Plugin unter seinem Namen in die Kanäle der Gruppen, die ihr auswählt, nie in Direktnachrichten. Darf es auch Nachrichten lesen, die es ansprechen,
antwortet es auf `@Name`. Den übrigen Verlauf sieht es nicht. Seine Nachrichten lassen sich melden und entfernen wie alle anderen.

### Dokumente

Mit dem Recht „Dokumente ablegen“ baut clubforge aus den Angaben des Plugins PDFs. In einem Ordner landen sie erst, wenn du unter **Verwaltung › Google Drive** einen
wählst. Wer den Ordner öffnen kann, liest sie, auch ohne das Plugin nutzen zu dürfen. Einrichten: [Google Drive](../betrieb/google-drive.md).

### Alter und Geschlecht prüfen

Fragt ein Plugin, ob jemand eine Bedingung erfüllt (etwa für eine Frauenliga), kommt immer „unbekannt“, solange unter **Verwaltung › Mitgliederquelle** nicht **Jahrgang und Geschlecht übernehmen**
an ist. Jedes Mitglied muss außerdem selbst zustimmen.

### Wer darf es nutzen?

Wer nicht dazugehört, kann keine Seite des Plugins öffnen und liest „Diese Seite gibt es nicht, das Plugin ist abgeschaltet oder nicht für dich freigegeben.“
Eine Ausnahme: Karten und offline verfügbare Daten liegen auf den Geräten **aller** Mitglieder, die App blendet sie nur aus.

## Wer darf Plugins betreuen?

Wer sich mit Technik auskennt, kann Plugins pflegen, ohne Vereins-Admin zu sein. Das vergibst du an Vereinsrollen oder einzelne Personen:

- **Ein Plugin:** am Plugin unter **Wer darf es betreuen?**
- **Alle Plugins:** unter der Liste bei **Wer darf Plugins betreuen?** Das gilt auch für künftige, und nur damit lassen sich neue hochladen.

| | Betreuer | Vereins-Admin |
|---|---|---|
| Neue Fassung ohne zusätzliche Rechte | sofort aktiv | sofort aktiv |
| Neue Fassung, die mehr darf, oder neues Plugin | lädt hoch, dann wartet sie | gibt frei |
| Zurückdrehen, abschalten, Einstellungen, nach Updates suchen | ja | ja |
| Wieder einschalten | nur, was kein Vereins-Admin abgeschaltet hat | ja |
| Rechte, Freigabe, Gruppen, Rollen, Ziele, öffentlich | nein | ja |
| Token, Webhook-Geheimnis, Daten sichern, entfernen | nein | ja |

Hat ein Vereins-Admin ein Plugin abgeschaltet, bleibt es für Betreuer aus, auch nach einer neuen Fassung oder dem Zurückdrehen. Was vor dem Update auf diese Version schon
abgeschaltet war, gilt als von einem Vereins-Admin abgeschaltet.

Betreuer finden die Seite unter **Verein › Plugins betreuen**, am Rechner in der Seitenleiste. Sie sehen nur ihre Plugins und sonst nichts von der Verwaltung. Wartet eine
Fassung, bekommen alle Vereins-Admins eine Benachrichtigung. Was Betreuer tun, steht unter ihrem Namen im Protokoll.

Eine neue Fassung ändert den Code, der bei allen läuft, die das Plugin nutzen, und zwar mit den Rechten, die es schon hat. Vergib die Betreuung deshalb nur an Leute, denen du das zutraust. Sie brauchen wie
Vereins-Admins einen [zweiten Schritt beim Anmelden](../betrieb/anmeldung.md#zweiter-schritt-passkey-oder-code).

## Mitgliedern den Weg zeigen

Bringt ein Plugin Menüeinträge mit, stehen seine Seiten unter **Apps**: am großen Bildschirm in der Seitenleiste, am Handy unter **Verein** und
unter **Ich › Dein Verein**. Manche Plugins zeigen dazu eine Karte unter „Verein“ oder im Termin. Zu sehen bekommt das nur, wer die Seite öffnen darf.

Stört ein Eintrag, schalte am Plugin **Einträge in der App zeigen** aus. Die Seiten bleiben über ihre Adresse erreichbar. Karten, die der Dienst des
Plugins schreibt, sind davon nicht betroffen.

Ohne Menüeintrag führst du über die Adresse zur Seite:

`https://app.example.org/plugin/<plugin>/<seite>`

`<plugin>` und `<seite>` nennt der Herausgeber; im Manifest sind es die `id` und die `id` unter `pages`. Trage sie unter **Verwaltung › Info-Seiten und Links** mit
**Link hinzufügen** ein und wähle **Links speichern**. Der Link steht dann bei allen unter **Ich › Dein Verein** und in der Seitenleiste, auch bei Personen, die das Plugin nicht
nutzen dürfen. Alternativ setzt du ihn in eine Neuigkeit. Hat das
Plugin einen Dienst, kann er selbst einen [Menüpunkt](referenz/stellen-und-bloecke.md#uimenu) oder eine Karte mit Link anlegen.

Seiten von Plugins laufen im **Browser**. In der Handy- und Desktop-App steht deshalb **Im Browser öffnen**. Der Knopf öffnet die Seite im Browser des
Geräts, eine neue Anmeldung ist nicht nötig. Der Link dahinter gilt einmal und zwei Minuten lang und gehört der Person, die getippt hat: nicht weitergeben.

## Einstellungen

Viele Plugins haben **Einstellungen**. Fehlt etwas Nötiges, steht am Plugin „Pflichtangaben fehlen“ und unter **Verwaltung** ein Hinweis unter „Wartet auf dich“. Trage die Angaben ein und wähle **Einstellungen speichern**.

- „Auch für alle sichtbar, die das Plugin öffnen.“ heißt: Nichts Vertrauliches eintragen.
- Geheimnisse zeigt clubforge nie wieder an. Lass das Feld leer, wenn du nichts ändern willst.

## Rechte und Rollen später ändern

Unter **Rechte und Zuordnung**, dann **Rechte und Zuordnung speichern**. Das wirkt sofort. Pflichtrechte lassen sich nicht einzeln entziehen; schalte das Plugin dann ab.

## Aktualisieren

Lade die neue Fassung genauso hoch wie die erste. Nennt das Plugin eine Adresse für Updates, geht es auch unter **Updates**: **Jetzt suchen** oder **Täglich nach Updates suchen**
einschalten. Gibt es etwas Neues, steht am Plugin **Update**, und **Version … holen** lädt es. clubforge prüft dabei die Prüfsumme und installiert nichts von allein. Beim Suchen sieht der Anbieter die
Adresse eures Servers, deshalb ist die tägliche Suche zunächst aus. Wechselt eine neue Fassung die Adresse, schaltet sie sich wieder aus.

- **Darf sie nicht mehr als vorher,** ist sie sofort aktiv.
- **Darf sie mehr,** steht am Plugin **Freigabe nötig** und darunter, was neu ist. Die bisherige Fassung läuft weiter, bis du **Freigeben und aktivieren** wählst. Mit
  **Nicht übernehmen** und **Wartende Fassung verwerfen** bleibt alles beim Alten.
- **Adresse des Dienstes:** Hast du sie geändert, bleibt deine beim Update. Nennt das neue Manifest eine andere als das bisherige, fragt die Freigabe.
- **Kein Dienst mehr:** Der bisherige bekommt noch offene Löschhinweise, danach keine Ereignisse mehr. Seine Daten behält er; bitte den Betreiber, sie zu löschen. Kommt vorher wieder
  ein Dienst unter derselben Adresse, erhält er die Hinweise noch. Unter einer anderen zeigt die Verwaltung sie als gescheitert.

## Zurückdrehen

Macht eine neue Fassung Ärger: **Zurück zu …**, dann **Fassung zurückdrehen**. Daten bleiben, wie sie sind. Darf die alte Fassung mehr als die aktive, fragt clubforge erst.

## Token und Geheimnis erneuern

Unter **Dienst**:

| Knopf | Wirkung | Wann |
|---|---|---|
| **Neues Token** | das bisherige gilt noch 24 Stunden | regelmäßig. Ein Token gilt ein Jahr; 30 Tage vorher erinnert dich die Glocke |
| **Neues Token, altes sofort sperren** | der Dienst steht, bis das neue eingetragen ist | das alte ist in falsche Hände geraten |
| **Neues Webhook-Geheimnis** | das alte gilt sofort nicht mehr; Ereignisse kommen verspätet, bis das neue eingetragen ist | wie oben |
| **Ereignisse wieder senden** | nimmt die Zustellung wieder auf | erscheint nach 20 Fehlversuchen in Folge. Erst den Dienst reparieren |

Das Dienstkonto eines Plugins steht auch unter **Integrationen**, ändern lässt es sich aber nur hier beim Plugin.

## Abschalten

**Abschalten** hält das Plugin sofort an, Daten und Einstellungen bleiben. **Einschalten** macht weiter. Bei einem Plugin, das niemanden erkennt, gilt ein bereits ausgegebener
Zugang beim Dienst noch bis zu zwei Stunden. Die App blendet Karten des Plugins aus; wer dort noch einen Knopf erwischt, bekommt eine Ablehnung (`409 plugin_disabled`). Löschhinweise bekommt der Dienst auch, solange das Plugin abgeschaltet ist.

## Daten sichern und einlesen

Unter **Daten** steht jede Sammlung des Plugins, solange es eingeschaltet ist. **CSV** ist für die Tabellenkalkulation, **JSON** als Sicherung gedacht. Ab 2000 Einträgen oder bei großen Einträgen
bekommst du mehrere Dateien.

- **Du bekommst nur, was du auch in der App lesen darfst.** Fehlen Einträge, steht die Zahl dabei. Darf nur eine Rolle des Plugins sie lesen, muss ein Vereins-Admin mit dieser Rolle sie sichern.
- **Einlesen prüft zuerst** und zeigt, wie viele Einträge neu sind oder sich ändern. Erst **Jetzt einlesen** schreibt. Passt ein Eintrag nicht, ändert sich nichts.
- Eine bekannte `id` ersetzt den Eintrag, ohne `id` entsteht ein neuer. Weggelassene Einträge bleiben, wie sie sind.
- **Neue Einträge stehen unter deinem Namen**, und du brauchst das Recht, sie anzulegen. Persönliche Einträge anderer lassen sich deshalb nicht wiederherstellen.
- Der Dienst des Plugins erfährt von jedem eingelesenen Eintrag.
- Beides steht im Protokoll, ohne Inhalte.

Eine eigene CSV-Datei braucht in der ersten Zeile die Feldnamen der Sammlung, zum Beispiel `titel;ort`. Heißt ein Feld wie eine feste Spalte (`id`, `author`, `version` …), schreibe `data.` davor.
Bei Sammlungen an Gruppen oder Terminen gehört deren ID in die Spalte `owner_id`. Beginnt ein Text mit `=`, `+`, `-` oder `@`, setzt die Ausfuhr ein `'` davor, damit die Tabellenkalkulation
keine Formel daraus macht; beim Einlesen verschwindet es wieder.

## Entfernen

**Entfernen**, dann **Samt allen Daten entfernen**. Das lässt sich **nicht rückgängig machen**: Alles, was das Plugin in clubforge gespeichert hat, ist sofort weg. [Sichere die Daten](#daten-sichern-und-einlesen)
vorher oder schalte nur ab.

Der Dienst bekommt die Nachricht, dass er seine Daten löschen soll. Ob er es tut, kann clubforge nicht prüfen. Lass es dir vom Betreiber bestätigen. Links unter
**Info-Seiten und Links** entfernst du selbst.

## Wenn Löschhinweise nicht ankommen

Steht am Plugin „… Löschhinweis kam nicht an und wird nicht mehr zugestellt“, weiß der Dienst nicht, dass er Daten einer Person löschen muss. Schreibe den Betreiber direkt an.

## Assistenten

Bietet ein Plugin Werkzeuge an, steht dort der Schalter **Assistenten dürfen lesen**, zunächst aus. Ist er an, kann der [Assistent](../mcp/README.md), den ein Mitglied verbunden hat, Einträge des Plugins lesen, nie ändern:
was alle lesen dürfen, sonst nur, was das Mitglied selbst angelegt hat. Die Daten gehen damit an den Anbieter des Assistenten. Lies vorher, welche Sammlungen das Plugin freigibt.

## Öffentlich

Den Schalter **Öffentlich** gibt es nur bei Plugins, die niemanden erkennen. **Lass ihn aus,** wenn nur Mitglieder das Plugin nutzen sollen. Ist er an, öffnet
jede Person mit dem Link die Seite ohne Anmeldung und kann dem Dienst schreiben, auch wer kein Mitglied ist. Den Link zum Weitergeben zeigt clubforge unter dem Schalter.
Hat das Plugin keine eigene Seite, steht dort ein Hinweis: Der Schalter öffnet dann nur die Schnittstelle.

## Öffentliche Formulare

Bringt ein Plugin [Formulare für Leute ohne Konto](referenz/oeffentlich.md) mit, stehen sie am Plugin unter **Formulare für Leute ohne Konto**. Alle sind zu, bis du sie
einschaltest. Vorher:

- Schau an, welche Angaben das Formular verlangt, und ob ihr sie wirklich braucht.
- Gib mindestens einer Person eine der Rollen, die prüfen. Ohne sie liest niemand die Einsendungen, und sie verfallen.

Den Link kopierst du unter dem Schalter. Ausschalten wirkt sofort; was schon wartet, bleibt zum Prüfen da. Ändert eine neue Fassung das Formular oder seine
Sammlung, ist es wieder zu und du entscheidest neu.

---

## Dienst betreiben

Dieser Teil ist für alle, die das Programm hinter einem Plugin auf einem eigenen Server laufen lassen. Eine lauffähige Vorlage samt Anleitung:
[Schnellstart Dienst](schnellstart/dienst.md).

**Voraussetzungen**

- Öffentliche Adresse mit gültigem Zertifikat, `https` auf Port 443. Adressen im Heimnetz, andere Ports und Weiterleitungen lehnt clubforge ab.
- Ein Webserver davor (Caddy, nginx), der Dienst selbst lauscht nur auf `127.0.0.1`.
- Token und Geheimnis in einer Datei, die nur der Dienst lesen kann.
- Die Uhr geht richtig. Ereignisse und Tokens sind nur wenige Minuten gültig.

**Dauerhaft laufen lassen**, Beispiel für systemd, `/etc/systemd/system/merkzettel.service`:

```ini
[Unit]
Description=Merkzettel (Plugin fuer clubforge)
After=network-online.target
Wants=network-online.target

[Service]
DynamicUser=yes
StateDirectory=merkzettel
WorkingDirectory=/opt/merkzettel
EnvironmentFile=/etc/merkzettel.env
Environment=DATENBANK=/var/lib/merkzettel/merkzettel.db
ExecStart=/usr/bin/python3 dienst.py start
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

```sh
sudo chmod 600 /etc/merkzettel.env
sudo systemctl daemon-reload
sudo systemctl enable --now merkzettel
systemctl status merkzettel
```

**Im Betrieb beachten**

- **Token rechtzeitig wechseln.** `GET /api/v1/integration/plugin` nennt es unter `token_expires_at`. Nach dem Wechsel laufen altes und neues 24 Stunden nebeneinander.
- **Nicht zu viel fragen.** 120 Anfragen je Minute, danach `429` mit `Retry-After`. Viele Ereignisse zusammenfassen, wie es die Vorlage tut.
- **Schnell antworten.** Nach 15 Sekunden gilt ein Ereignis als nicht zugestellt. clubforge versucht es noch sechsmal, nach 1, 5 und 30 Minuten, dann nach 2, 6 und 12 Stunden.
- **Sicherungen** der eigenen Datenbank löschen gelöschte Personen nicht mit. Halte sie kurz und schreibe die Dauer in eure Datenschutzhinweise.
- **Umzug auf einen anderen Host:** Der Vereins-Admin ändert die **Adresse des Dienstes** und bekommt dabei neues Token und Geheimnis. Der alte Server erfährt nichts davon, dort löschst du
  selbst.

## Dienst neben clubforge

Mit `"service": { "mode": "proxied" }` im Manifest läuft der Dienst als Container auf dem Server von clubforge. Er braucht keinen eigenen Namen, kein
Zertifikat und keinen offenen Port. Einrichten kann ihn nur, wer sich auf dem Server anmeldet; in der Verwaltung geht das mit Absicht nicht.

**Voraussetzungen:** Docker ab Version 28 und ein Image des Dienstes, aus einer Registry oder auf dem Server gebaut.

### Einrichten

1. Plugin in **Verwaltung › Plugins** hochladen und freigeben. Token und Geheimnis erscheinen einmalig. Unter **Dienst** steht, dass er auf dem Server noch fehlt.
2. Auf dem Server, im Verzeichnis der Installation:

   ```sh
   deploy/plugin.sh add merkzettel --image registry.example.org/merkzettel:1.0.0
   ```

   Das Skript fragt Token und Geheimnis ab, ohne sie anzuzeigen, und startet den Dienst.
   **Erwartet:** „Der Dienst von 'merkzettel' läuft.“ Bricht er ab, zeigt das Skript seine letzten Zeilen.
3. Seite neu laden: Unter **Dienst** steht „Läuft als eigener Dienst neben clubforge auf diesem Server.“

| Befehl | Wirkung |
|---|---|
| `deploy/plugin.sh list` | alle Dienste mit Zustand, Image und freigegebenen Zielen |
| `deploy/plugin.sh update <id> --image …:1.1.0` | neue Fassung |
| `deploy/plugin.sh update <id> --token` | nach **Neues Token** oder **Neues Webhook-Geheimnis**: beide neu eingeben |
| `deploy/plugin.sh update <id> --memory 512m` | mehr Speicher, Standard sind 256 MB |
| `deploy/plugin.sh remove <id>` | anhalten und abmelden; die Daten bleiben, mit `--delete-data` sind sie weg |

### Ziele außerhalb freigeben

Der Dienst erreicht von sich aus nur clubforge, weder das Internet noch euer Netz: die Schnittstelle für Dienste und die öffentliche
Adresse, die auch jeder Browser sieht. Braucht er eine fremde Schnittstelle, nennt das Manifest sie unter
`egress_hosts`, und ihr entscheidet:

```sh
deploy/plugin.sh update merkzettel --allow-host api.example.org
```

Es gilt genau dieser Name, nur `https` auf Port 443. `--allow-host` ersetzt die bisherigen Ziele, `--no-hosts` nimmt alle zurück. Die Verbindungen laufen über einen kleinen
Proxy, der Ziel und Menge ins Log schreibt; was übertragen wird, sieht er nicht. **Ein freigegebenes Ziel kann alles bekommen, was der Dienst weiß.** Verschicken Dienste an
große Anbieter, unter deren Namen auch Fremde Daten ablegen können, schützt die Liste kaum.

### Was der Container vorfindet

| | |
|---|---|
| Lauschen | auf `HOST`:`PORT`, immer `0.0.0.0:8080` |
| `CLUBFORGE_API` | Adresse für Aufrufe von `/api/v1/integration/…` und `/api/v1/auth/jwks.json` |
| `CLUBFORGE_URL` | Adresse, unter der Mitglieder clubforge öffnen: für Links und als erwarteter Aussteller (`iss`) der Token |
| `CLUBFORGE_TOKEN`, `CLUBFORGE_SECRET` | Zugang und Geheimnis für Webhooks |
| `DATA_DIR` | `/data`, bleibt bei Updates erhalten und ist im Backup von clubforge |
| `HTTPS_PROXY` | Weg nach draußen, leer ohne freigegebene Ziele. Die meisten Bibliotheken beachten die Variable von selbst, `fetch` in Node erst ab Version 24 mit `NODE_USE_ENV_PROXY=1` |

Der Container läuft als Benutzer 10010 ohne besondere Rechte. Schreiben kann er nur in `/data` und `/tmp`. Weitere Einstellungen trägst du als Zeilen `NAME=Wert` in
`deploy/plugins/<id>/dienst.env` ein, danach `deploy/plugin.sh update <id>`.

### Seite und Dienst

Die Seite des Plugins ruft den Dienst unter der Adresse von clubforge auf. In einer Datei neben `index.html`:

```js
const service = new URL('../api', import.meta.url).href; // …/plugins/merkzettel/api
await fetch(`${service}/zettel`, { headers: { Authorization: `Bearer ${token}` } });
```

- Beim Dienst kommt das als `/api/zettel` an. Webhooks kommen wie sonst als `POST /webhook`; von außen ist dieser Weg nicht erreichbar.
- **Wer fragt, sagt nur das [Token](referenz/dienst.md).** Cookie, IP-Adresse und Browser der Person bekommt der Dienst nicht zu sehen.
- Von den Kopfzeilen der Antwort kommen `Content-Type`, `Content-Disposition` und `Retry-After` durch, alle anderen verwirft clubforge. Antworten werden nie zwischengespeichert.
- Weiterleitungen (3xx) werden zu `502`, WebSockets gehen nicht. Anfragen sind höchstens 5 MB groß, nach 30 Sekunden ohne Antwort ist Schluss.
- Als eigene Seite im Browser lässt sich nichts davon öffnen (`403`).

Die Vorlage `plugins/vorlagen/dienst` läuft auch so: Im Manifest `"mode": "proxied"` eintragen, die Einstellung `dienst` streichen, in `app.js` `service` wie oben setzen und das Image mit dem
beiliegenden `Dockerfile` bauen.

### Updates und Backup

`deploy/update.sh` lässt die Dienste in Ruhe, sie laufen weiter. `deploy/backup.sh` sichert Einrichtung, Zugang und `/data` mit (bis 2 GB je Dienst, `BACKUP_PLUGIN_MAX_MB`; Speicher, CPU und Prozesse eines Dienstes sind begrenzt, der Platz für `/data` nicht, also die Platte im Blick behalten), `deploy/restore.sh` spielt sie zurück und startet sie. Eine Datenbank in
`/data` sichert es im laufenden Betrieb; wer sicher gehen will, legt dort selbst regelmäßig eine fertige Kopie ab.
