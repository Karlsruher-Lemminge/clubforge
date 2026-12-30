# Rechte

Rechte stehen im Manifest unter `scopes` (ohne sie läuft das Plugin nicht) oder `optional_scopes` (der Admin darf sie ablehnen). Es gilt nur, was der Admin erteilt hat **und** die
aktive Fassung verlangt.

```json
"scopes": ["events:read"],
"optional_scopes": ["members:read"]
```

Freiwillige Rechte sind bei der Freigabe **nicht** angehakt. Rechne damit, dass der Admin sie übersieht: Bitte in der Übergabe ausdrücklich darum, und zeige auf der Seite, was ohne sie fehlt. Die Seite
merkt es an `missing_scope`, der Dienst an `scopes` in `GET /plugin`.

## Verfügbare Rechte

<!-- erzeugt: rechte -->
| Recht | Bezeichnung in der App | Was es erlaubt | Braucht |
| --- | --- | --- | --- |
| `events:read` | Termine lesen | Termine an den Verein und an nicht private Gruppen mit Zusagezahlen und Absagegrund, dazu Ereignisse zu Terminen und Zusagen. Verantwortliche nur zusammen mit „Mitglieder lesen“. | – |
| `events:read:club` | Termine des ganzen Vereins zeigen | Wer das Plugin nutzen darf, sieht darin auch Termine nicht privater Gruppen, zu denen die Person nicht gehört. Gilt nur, solange das Plugin nicht für alle freigegeben ist. | `events:read` |
| `commitments:read` | Lesen, wer zu- oder abgesagt hat | Aktueller Stand je Person und Termin mit einer Kennung je Plugin statt des Namens, nur für Mitglieder freigegebener Gruppen, die dem Plugin eine dauerhafte Nutzung erlaubt haben. Ohne private Termine und ohne Termine, deren Teilnehmerliste nur Verantwortliche sehen. | `events:read`, Dienst, `identity: required` |
| `attendance:read` | Lesen, wer beim Termin war | Eingetragene Anwesenheit je Person und Termin mit einer Kennung je Plugin statt des Namens, nur für Mitglieder freigegebener Gruppen, die genau dem zugestimmt haben. Ohne private Termine und ohne Termine, deren Teilnehmerliste nur Verantwortliche sehen. | `events:read`, Dienst, `identity: required`, Modul `attendance` |
| `members:read` | Mitglieder lesen | Das Plugin kann die Namen aus dem Mitgliederverzeichnis lesen, dazu Felder mit Freigabe „alle Mitglieder“ und die Mitglieds-ID, ohne App-gesperrte Personen. | – |
| `members:external_id` | Kennung aus der Mitgliederverwaltung lesen | Die ID der Person in der Mitgliederquelle, um sie dort eindeutig zuzuordnen. | `identity: required` |
| `members:checks` | Bedingungen zu Alter und Geschlecht prüfen | Das Plugin fragt je Person, ob sie eine feste Bedingung aus seinem Manifest erfüllt, etwa für eine Frauen- oder Mastersliga. Antwort ist ja, nein oder unbekannt, nur für Personen, die zugestimmt haben. Geburtsdatum und Geschlecht selbst bekommt es nicht; ein Ja kann sie trotzdem verraten. | `identity: required` |
| `groups:read` | Gruppen lesen | Namen und IDs der nicht privaten Gruppen. Zusammen mit „Mitglieder lesen“ auch, wer dazugehört. | – |
| `news:read` | Ereignisse zu Neuigkeiten empfangen | Meldung, dass eine Neuigkeit veröffentlicht wurde, ohne deren Text. | Dienst, Modul `news` |
| `news:read:text` | Neuigkeiten lesen | Veröffentlichte Neuigkeiten an den Verein und an nicht private Gruppen mit Titel und Text, ohne die verfassende Person, Anhänge und Kommentare. | Dienst, Modul `news` |
| `notify:send` | Benachrichtigungen an den Verein oder an Gruppen senden | Glocke und Push mit dem Namen des Plugins; höchstens 6 je Stunde, an den ganzen Verein 2 je Tag. | Dienst |
| `notify:member` | Einzelne Personen benachrichtigen | Glocke und Push an Personen, die dem Plugin zugestimmt haben, oder an die Person, die es gerade benutzt; eigenes Kontingent, je Person abschaltbar. | `identity: required` |
| `notify:roles` | Rollen des Plugins benachrichtigen | Glocke und Push an alle mit einer Rolle, die der Admin zugeordnet hat. Das Plugin erfährt nicht, wer das ist; eigenes Kontingent, je Person abschaltbar. | – |
| `documents:write` | Dokumente ablegen | Übergibt Pläne und Listen, clubforge macht daraus PDFs. Sie lassen sich in der App öffnen und kommen in den Ordner, den ein Vereins-Admin unter „Google Drive“ wählt. Das Plugin sieht nur den Link und wer den Ordner öffnen kann, nie den Zugang zu Google. | `identity: required` |
| `events:write` | Eigene Termine anlegen und ändern | Unter dem Namen des Plugins, nur in freigegebenen Gruppen und nur selbst angelegte Termine. Was jemand von Hand ändert, bleibt. Es kann Personen als Verantwortliche eintragen, die ihm ihre Kennung gegeben haben: Sie dürfen den Termin bearbeiten und sehen, wer teilnimmt. | Dienst |
| `events:write:club` | Eigene Termine für den ganzen Verein | Auch Termine an alle Mitglieder statt nur an freigegebene Gruppen. | `events:write`, Dienst |
| `chat:write` | In Kanälen schreiben | Unter dem Namen des Plugins, nur in Kanälen freigegebener Gruppen, nie in Direktnachrichten. | Dienst |
| `chat:mentions` | Nachrichten lesen, die das Plugin ansprechen | Nur Nachrichten mit @Name oder Antworten auf das Plugin, nicht den übrigen Verlauf. | `chat:write`, Dienst |
| `members:sync` | Mitgliederliste liefern | Name, Status, Mailadressen und Abteilungen aller Mitglieder aus einer anderen Vereinsverwaltung. Wirkt erst, wenn ihr das Plugin unter Mitgliederquelle auswählt; gelesen wird damit nichts. | Dienst |
| `identity:name` | Den Namen der Person erfahren | Der Anzeigename der Person, die das Plugin öffnet. | `identity: required` |
| `identity:roles` | Rollen und Gruppen der Person erfahren | Rollen, die der Admin im Plugin zugeordnet hat, und die nicht privaten Gruppen der Person. | `identity: required` |
| `stats:read` | Zusammengefasste Statistik lesen | Zählungen je Terminserie und Zeitraum; Werte aus weniger als fünf Personen fehlen. Keine Namen. | – |
| `stats:pseudonymous` | Einzelne Zu- und Absagen ohne Namen lesen | Zeitpunkt und Art jeder Zu- und Absage mit einer eigenen Kennung nur für die Statistik statt des Namens. Ohne Termine, deren Teilnehmerliste nur Verantwortliche sehen. | – |
<!-- Ende erzeugt -->

„Dienst“ heißt: Das Recht nützt nur mit `service`. Rechte ohne diesen Vermerk gelten für Seite und Dienst gemeinsam.

## Wo ein Recht wirkt

| Recht | Brücke | Dienst | Plugin-Token |
|---|---|---|---|
| `events:read` | [`events.list`](bruecke.md#eventslist) | `GET /events`, Webhooks zu Terminen und Zusagen | – |
| `events:read:club` | [`events.list`](bruecke.md#eventslist) mit `club: true` | – | – |
| `events:write` | – | [`PUT /events/{key}`](dienst.md#eigene-termine) | – |
| `events:write:club` | – | dasselbe mit Terminen an alle | – |
| `commitments:read` | – | [`GET /commitments`](dienst.md#zusagen-lesen) | – |
| `attendance:read` | – | [`GET /attendance`](dienst.md#anwesenheit-lesen) | – |
| `members:read` | [`members.search`](bruecke.md#memberssearch), Verantwortliche in [`events.list`](bruecke.md#eventslist) | `GET /members`, Verantwortliche in `GET /events`, Webhooks zu Gruppen | `member_id` |
| `members:external_id` | – | – | `external_id` |
| `members:checks` | [`members.check`](bruecke.md#memberscheck) | – | – |
| `members:sync` | – | [`PUT /member-source`](dienst.md#mitgliederliste-liefern) | – |
| `groups:read` | [`groups.list`](bruecke.md#groupslist) | `GET /groups`, mit `members:read` auch `GET /groups/{id}/members` | – |
| `news:read` | – | Webhook `NewsPublished` | – |
| `news:read:text` | – | `GET /news` | – |
| `chat:write` | – | [`POST /plugin/messages`](dienst.md#im-kanal-einer-gruppe-schreiben) | – |
| `chat:mentions` | – | Webhook `BotMentioned`, `GET /plugin/messages/{id}` | – |
| `notify:send` | – | `POST /notify` | – |
| `notify:member` | [`notify.send`](bruecke.md#notifysend) an die Person selbst | `POST /notify` mit `to.persons` | – |
| `notify:roles` | [`notify.send`](bruecke.md#notifysend) an eine Rolle | `POST /notify` mit `to.role` | – |
| `documents:write` | [`documents.put`](bruecke.md#documentsput), [`documents.status`](bruecke.md#documentsstatus), [`documents.read`](bruecke.md#documentsread) | – | – |
| `stats:read` | [`stats.series`](bruecke.md#statsseries) | – | – |
| `stats:pseudonymous` | [`stats.commitments`](bruecke.md#statscommitments) | – | – |
| `identity:name` | – | – | `name` |
| `identity:roles` | – | – | `roles`, `groups` |

`members:checks` braucht außerdem `checks` im Manifest, `documents:write` braucht `documents`, und ein Recht `stats:…` braucht bei einem Web-Paket [`stats.visible_to`](manifest.md#stats).

Wie eine Seite Namen zeigt, steht im Rezept [Namen anzeigen](../rezepte/namen-anzeigen.md).

Was ins Plugin-Token kommt, erfährt nur dein Dienst sicher: Die Seite kann das Token lesen, aber nur der Dienst prüft die Unterschrift. Jede dieser Angaben nennt der Dialog, dem die Person zustimmt.

`stats:pseudonymous` geht nicht zusammen mit `commitments:read` und `attendance:read`, auch nicht nacheinander: Hat das Plugin eines davon je bekommen, lehnt die Freigabe das andere mit `scope_conflict` ab. Sonst ließen sich die Einträge Personen zuordnen.

Mit `commitments:read`, `attendance:read`, `events:write`, `chat:write` und `chat:mentions` muss der Admin das Plugin auf Gruppen beschränken (`restriction_required`).

`members:read` hebt den Schutz durch die Kennung auf, denn der Dienst bekommt damit Mitglieds-IDs und Namen. Verlange es nur, wenn das Plugin ohne Namensliste nicht funktioniert.

## Ohne eigenes Recht

- Eigene [Sammlungen](sammlungen.md): Es gelten `read` und `write`.
- Karten und eigene Daten unter [`/ext/<id>/…`](dienst.md#karten-und-eigene-daten): Das Recht `ext:write:<id>` hat jeder Dienst eines Plugins.
- `identity.token`: braucht statt eines Rechts die Zustimmung der Person.

## Noch nicht verfügbar

Der Prüfer nimmt diese Rechte an, aber nichts reagiert darauf. Verlange sie nicht: Der Admin müsste über etwas entscheiden, das keine Wirkung hat.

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
