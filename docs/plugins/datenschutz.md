# Plugins und Datenschutz

Was ein Plugin über Mitglieder erfährt, wer wofür zuständig ist und wie Daten wieder verschwinden. Das ist eine technische Beschreibung und **keine Rechtsberatung**. Was clubforge selbst
speichert, steht unter [Datenschutz im Betrieb](../betrieb/datenschutz.md).

**Verantwortlich für ein Plugin sind seine Autor:innen und euer Verein**, nicht clubforge. Das gilt auch, wenn ein paar Leute aus dem Verein es für euch schreiben. Legt fest, wer Fragen und
Löschwünsche beantwortet und wer das übernimmt, wenn jemand aufhört.

## Drei Wege, auf denen Daten fließen

| Weg | Wer entscheidet | Was fließt |
|---|---|---|
| **Seite** des Plugins im Browser | der Verein (Rechte), für die Kennung auch die Person | was diese Person ohnehin sehen darf, soweit das Plugin das Recht dazu hat |
| **Dienst** über die Schnittstelle | der Verein bei der Freigabe | was die erteilten Rechte erlauben, auch ohne dass jemand die Seite öffnet |
| **Dienst** über Ereignisse | der Verein bei der Freigabe | IDs und Zustände, keine Texte |

**Der Merksatz:** Was ein Plugin lesen darf, kann es weitergeben. clubforge sperrt Verbindungen der Seiten zu Servern, die das Manifest nicht nennt, aber nicht lückenlos.

## Was ein Plugin über eine Person weiß

| Angabe | Voraussetzung |
|---|---|
| nichts | solange die Person nicht zustimmt und kein Recht etwas anderes sagt |
| **Kennung**: eine zufällige Nummer, bei jedem Plugin eine andere | Zustimmung der Person, oder sie schickt dem Dienst selbst ein Formular oder drückt einen seiner Knöpfe |
| Name | Recht `identity:name` und Zustimmung |
| Name bei einer Eintragung | nur in Plugins für eine einzelne Gruppe mit [verknüpften Sammlungen](referenz/sammlungen.md#verknüpfte-sammlungen), **ohne** Zustimmung: Wer das Plugin öffnen kann, sieht die Namen auch am Termin der Gruppe |
| Rollen im Plugin, nicht private Gruppen | Recht `identity:roles` und Zustimmung |
| Mitgliederliste: Namen, Mitglieds-ID, Eintrittsjahr und Profilfelder, die jemand für „alle Mitglieder“ freigegeben hat | Recht `members:read`. Der **Dienst** liest sie nach der Freigabe durch den Verein **ohne** Zustimmung der einzelnen Personen |
| Adressen für die Anmeldung | gibt clubforge Plugins nicht |
| Nummer aus der Mitgliederverwaltung | Recht `members:external_id` und Zustimmung |
| ob jemand eine Bedingung zu Alter oder Geschlecht erfüllt (ja, nein, unbekannt), etwa für eine Frauenliga | Recht `members:checks`, Zustimmung und die eingeschaltete Übernahme in der Mitgliederquelle. Geburtsdatum und Geschlecht selbst nie; ein Ja kann sie aber verraten |
| wer zu- oder absagt | Recht `commitments:read`, eine freigegebene Gruppe und eine eigene Zustimmung der Person, die höchstens ein Jahr gilt. Nur der Dienst; nie bei Terminen, deren Teilnehmerliste nur Verantwortliche sehen oder die auch an eine private Gruppe gehen |
| wer beim Termin war | Recht `attendance:read` und eine eigene Zustimmung; sonst wie bei den Zusagen. In der App sehen das nur die Person selbst, Verantwortliche und Vereins-Admins |
| Zeitpunkt und Art jeder Zu- und Absage, ohne Namen | Recht `stats:pseudonymous`, **ohne** Zustimmung der Personen. Sehen können es die Rollen, die das Manifest nennt; die Kennung gilt nur für die Statistik |

Mit `members:sync` **liefert** ein Dienst die Mitgliederliste, gelesen wird damit nichts. Er kennt Namen und Adressen dann aus der anderen Verwaltung.

**Assistenten:** Erlaubt der Verein es am Plugin, kann ein Assistent, den ein Mitglied verbunden hat, Einträge des Plugins lesen: was alle sehen, sonst nur Eigenes. Damit gehen sie an dessen Anbieter. Der Dienst erfährt nichts davon.

**Benachrichtigungen:** Einzelne Personen erreicht ein Plugin nur nach ihrer Zustimmung, eine Rolle auch ohne. Wer etwas bekommen hat, erfährt es nicht. Jede Person kann ein
Plugin unter „Ich › Plugins“ stummschalten; auch das erfährt es nicht. Wen ein Plugin benachrichtigt hat, merkt sich clubforge zwei Tage lang, um die Grenzen zu zählen.

**Dokumente:** Mit `documents:write` übergibt ein Plugin Pläne und Listen, auch mit Namen. Wählt ein Vereins-Admin dafür einen Ordner im Google Drive, liegt dort eine Kopie: Google verarbeitet sie, und
lesen kann sie, wer den Ordner öffnen kann. Wer anonymisiert wird, verschwindet beim nächsten Ablegen aus dem PDF. Dateien mit Datum und ältere Fassungen bei Google löscht der Verein selbst
([Google Drive](../betrieb/google-drive.md#was-dabei-gilt)).

Die Kennung ist ein **Pseudonym**, keine Anonymität: Sie bleibt gleich, und mit einem weiteren Recht oder aus dem Inhalt eines Formulars lässt sie sich oft einer Person zuordnen. Auch ohne
Kennung kann jemand erkennbar sein, etwa an einer seltenen Rolle.

Die technische Adresse (IP) sieht jeder Server, den der Browser anspricht, also auch der Dienst des Plugins.

## Nicht mehr zeigen als die App

Ein Dienst sieht mit `events:read` auch Termine, die nur für einzelne Gruppen sind. Was er daraus macht, sehen vielleicht andere: Eine Karte am ganzen Verein lesen alle. clubforge
kann das nicht verhindern, darauf achtet das Plugin.

**Die Regel:** Wer etwas sieht, muss auch die Quelle in der App sehen dürfen.

| Wohin | Welche Termine |
|---|---|
| Karte, Benachrichtigung oder Sammlung für den ganzen Verein | nur mit leerem `rudel_ids` |
| Karte oder Benachrichtigung für eine Gruppe | mit leerem `rudel_ids` oder mit dieser Gruppe darin |
| Abschnitt am Termin selbst (`owner_type` `occurrence` oder `event`) | jeder; ihn sieht nur, wer den Termin sieht |
| Seite, die `events.list` aufruft | jeder; clubforge liefert nur, was diese Person sieht |

Dasselbe gilt für Neuigkeiten aus `NewsPublished` und für alles, was der Dienst auf eigenen Seiten, in Mails oder Kalendern ausgibt.

## Im Chat

Ein Plugin mit `chat:mentions` liest nur Nachrichten, die es mit `@Name` ansprechen oder auf seine antworten. Es weiß daraus, was jemand gefragt hat, und kennt die Person nur unter
ihrer Kennung. Speichere Fragen nicht länger als für die Antwort nötig: Löscht die Person ihre Nachricht, erfährt der Dienst das nicht.
Was das Plugin antwortet, lesen alle im Kanal. Gib dort nichts Persönliches aus.

## Plugins ohne Identität

Steht im Manifest `"identity": "none"`, erfährt das Plugin nie, wer es benutzt. Das gilt gegenüber dem Plugin, **nicht** gegenüber dem Betrieb: Protokolle der Webserver können zeigen, welche
IP-Adresse wann zugegriffen hat. Und dürfen nur wenige das Plugin nutzen, lässt sich leicht raten. Versprich deshalb nicht mehr als: „Das Vertrauensteam erfährt nicht, wer geschrieben hat.“

## Anfragen von außen

Über ein [öffentliches Formular](referenz/oeffentlich.md) schreiben Leute, die kein Konto haben. clubforge speichert ihre Angaben, bis jemand prüft, höchstens die
Tage aus `keep_days`. Zum Schutz vor Missbrauch zählt es Einsendungen je Anschluss und merkt sich dafür die IP-Adresse nur als Prüfwert.

Übernommene Einträge hängen an der Person, die übernommen hat. Will jemand von außen Auskunft oder Löschung, sucht ihr den Eintrag selbst.
Legt fest, wer das tut und wann alte Anfragen weg sind.

## Was Autorinnen und Autoren tun

- **So wenig Rechte wie möglich.** Rechte für Zusatzfunktionen unter `optional_scopes`.
- **`description` ehrlich schreiben:** was gespeichert wird, wo, wer es liest. Diesen Text sieht der Verein vor der Freigabe.
- **`read` eng halten.** `viewers` heißt: alle, die den Eintrag dazu sehen. Vertrauliches nur mit `author` und einer Rolle, und nie mit `"sync": true`.
- **Löschen umsetzen,** sobald ein Dienst etwas zu Personen speichert: [Daten bei Widerruf und Austritt löschen](rezepte/daten-loeschen.md).
- **Keine Kennungen und Inhalte protokollieren.** Protokolle und Sicherungen kurz halten.
- **Keine fremden Schriften, Bilder oder Zähler einbinden.** Sie verraten Dritten, wer die Seite öffnet.
- **Auskunft möglich machen:** eine Kontaktadresse nennen und auf Anfrage herausgeben, was zu einer Kennung gespeichert ist.

## Was der Verein tut

- Vor der Freigabe prüfen, ob es das Plugin braucht und wer Herausgeber und Betreiber des Dienstes sind.
- Betreibt jemand anderes den Dienst, klären, ob ein Vertrag zur Auftragsverarbeitung nötig ist und in welchem Land die Daten liegen.
- Das Plugin in den eigenen Datenschutzhinweisen und im Verzeichnis der Verarbeitungstätigkeiten nennen.
- Bei besonders schützenswerten Angaben (Gesundheit, Daten von Kindern, Beschwerden über Personen) vorher fachlichen Rat holen.
- Von Zeit zu Zeit nachsehen, ob das Plugin noch gebraucht wird und wer die Rollen hat.

## Zustimmen und widerrufen

Braucht eine Seite die Kennung, fragt clubforge die Person selbst: „… möchte wissen, wer du bist“. Wer **Nicht zustimmen** wählt, kann die Seite offen lassen; das Plugin muss damit zurechtkommen.

Unter **Ich › Plugins** sieht jede Person, was sie freigegeben hat, und kann

- einzelne Angaben **Widerrufen**,
- **Alles widerrufen**: Der Dienst bekommt den Auftrag, ihre Daten zu löschen,
- **Formulare und Knöpfe vergessen**: Der Dienst kennt sie aus früheren Formularen nicht mehr. Ihre Einträge bleiben.

**Der Widerruf löscht keine Einträge in clubforge.** Eigene Einträge löscht man vorher auf der Seite des Plugins, sofern sie das anbietet.

## Wann Daten verschwinden

| Anlass | In clubforge | Beim Dienst |
|---|---|---|
| Alles widerrufen | Einträge bleiben, das Plugin sieht keine Kennung mehr dazu | Hinweis `ConsentRevoked`, er muss löschen |
| Austritt | 30 Tage später mit der Anonymisierung: Einträge von der Person und zu ihr | Hinweis `MemberAnonymized`, er muss löschen |
| Datei gestrichen oder ihr Eintrag gelöscht | die Datei sofort, aus dem Objektspeicher binnen einer Stunde | je nach Plugin |
| Einsendung abgelehnt oder nicht geprüft | sofort, sonst nach `keep_days` Tagen | erfährt nichts davon |
| Termin oder Gruppe gelöscht | Einträge, die daran hängen | je nach Plugin |
| Plugin entfernt | alles sofort; abgelegte PDFs bleiben im Google Drive | Hinweis `PluginUninstalled`, er muss löschen |

Ist der Dienst nicht erreichbar, versucht es clubforge rund sieben Tage. Danach steht am Plugin, dass ein Löschhinweis nicht ankam. Sicherungen von clubforge enthalten gelöschte Daten noch bis zu 30 Tage.

**clubforge kann nicht prüfen, ob ein Dienst wirklich löscht.** Das muss der Verein mit dem Betreiber klären.

## Auskunft

Der Datenexport in clubforge enthält auch Plugins: `plugin_daten.json` mit den eigenen Einträgen, `dateien.json` mit einer Liste der hochgeladenen Dateien, `plugins.json` mit Kennungen, Rollen, Freigaben und Zustimmungen. Was ein Dienst selbst gespeichert hat, ist nicht dabei. Dafür
fragst du dessen Betreiber und nennst die Kennung aus `plugins.json`.
