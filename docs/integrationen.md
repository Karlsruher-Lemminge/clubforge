# Integrationen

Diese Seite ist umgezogen. Werkzeuge des Vereins arbeiten über Dienstkonten, Webhooks und eigene Karten mit clubforge zusammen; das Modul
**Integrationen** ist am Anfang aus.

| Du suchst … | Jetzt hier |
|---|---|
| Dienstkonto, Token, Rechte, private Gruppen | [Anmeldung und Rechte](api/anmeldung.md#dienstkonto-und-token) |
| Endpunkte, Erweiterungsdaten, Karten, Benachrichtigungen | [Integrations-API](api/integration.md) |
| Webhooks: Katalog, Signatur, Wiederholung, erlaubte Adressen | [Webhooks](api/webhooks.md) |
| Plugins mit eigenen Seiten, Daten oder Dienst | [Plugins](plugins/README.md) |
| Beispielprogramm Hallenbelegung | [`beispiele/hallenbelegung.py`](beispiele/hallenbelegung.py) |

Alle Schnittstellen im Überblick: [docs/api](api/README.md).

Die folgenden Abschnitte zu Plugins ziehen in die [Dokumentation der Plugins](plugins/README.md) um und stehen so lange noch hier.

## Plugins

Ein Plugin ist mehr als ein Dienstkonto: Es bringt ein Manifest mit und auf Wunsch eigene Seiten, Daten und einen Dienst
([ADR 0004](adr/0004-plugin-system.md)). Vereins-Admins verwalten es unter **Verwaltung › Plugins**.

- **Hochladen:** ein ZIP mit `clubforge-plugin.json` in der obersten Ebene oder, ohne eigene Seiten, nur das Manifest. Es läuft
  erst nach der Freigabe. Eine neue Fassung wird sofort aktiv, wenn sie nichts zusätzlich darf; sonst läuft die alte weiter,
  bis ein Admin zustimmt oder ablehnt. Auch ein anderer Name oder Herausgeber wartet. ZIPs aus dem Finder enthalten `__MACOSX` und werden abgelehnt; `zip -r -X paket.zip .` geht.
- **Dienst:** Die Freigabe zeigt Token (`cfi_…`, 365 Tage) und Webhook-Geheimnis einmal an. Der Dienst nimmt Webhooks unter
  `‹Adresse›/webhook` an. Ein neues Token lässt das alte noch 24 Stunden gelten, außer es wird sofort gesperrt. 30 Tage vor
  dem Ablauf erinnert die Glocke die Vereins-Admins.
  Eine vom Admin geänderte Adresse bleibt beim Update; nennt das Manifest eine neue, fragt die Freigabe. Auf
  einem anderen Host gelten Token und Webhook-Geheimnis sofort nicht mehr, die Antwort enthält neue. Hat eine Fassung
  keinen Dienst mehr, bekommt der bisherige noch offene Löschhinweise, dann endet das Abo. Seine Daten behält er.
  Kommt vorher wieder ein Dienst unter derselben Adresse, erhält er die Hinweise noch; unter einer anderen zeigt die
  Verwaltung sie als gescheitert.
- **Weitergabe:** Was ein Plugin lesen darf, kann es auch weitergeben, über seinen Dienst oder aus dem Browser (WebRTC). Die Liste
  der erlaubten Server ist kein Beweis für das Gegenteil.
- **Erkennbar ohne Zustimmung:** Die eigene Seite eines Plugins sieht, was die jeweilige Person darf und welche Termine sie sieht.
  Wer eine seltene Rolle oder eine ungewöhnliche Kombination von Gruppen hat, kann daran auch ohne Zustimmung erkennbar sein.
- **Gruppen:** Ein neues Plugin ist beschränkt, ohne ausgewählte Gruppe heißt das nirgends. Die Auswahl begrenzt, wo das Plugin etwas
  anlegt oder ändert, wessen Zusagen es liest und welche Chats. Alles andere, für das du ihm das Lesen erlaubst, etwa Termine und
  Mitglieder, sieht es im ganzen Verein. Private Gruppen und Termine nur für sie sieht es nie; wer nur in einer privaten Gruppe
  ist, steht mit `members:read` trotzdem in der Mitgliederliste, ohne die Gruppe. Vorhandene Datensätze bleiben lesbar und
  löschbar. Die erste Freigabe fragt nach der Wahl (`422 restriction_choice`), sobald sie etwas ausmacht: bei
  Rechten für einzelne Gruppen, bei Sammlungen und bei jedem Plugin mit Dienst, auch wenn er nur Karten schreibt. Für Karten über
  `/ext/…` gilt dieselbe Beschränkung wie für Datensätze. Nur ein Vereins-Admin hebt die Beschränkung auf. Eine Sammlung am ganzen Verein nimmt dann nichts mehr an. Wird eine ausgewählte Gruppe privat, bleibt die Beschränkung.
- **`sync` einer Sammlung** geht nie von `true` auf `false` (`409 sync_fixed`), auch nicht beim Zurückdrehen: Die Daten liegen schon
  auf den Geräten. Dafür eine neue Sammlung anlegen.
- **Name, Herausgeber und Kurzname:** „clubforge“ darf nicht vorkommen, auch nicht mit ähnlichen Zeichen.
- **Dienstkonto:** Das Konto eines Plugins steht unter Integrationen, lässt sich aber nur beim Plugin ändern (`409 plugin_account`).
- **Abschalten:** Knöpfe in Karten antworten `409 plugin_disabled`, die App blendet die Karten aus (`GET /api/v1/plugins/off`).
- **Freigabe:** „Wer darf es nutzen?“ steht am Anfang auf „Alle“. Ausgewählt werden Vereins-Admins, Vereinsrollen, nicht private Gruppen und
  einzelne Personen. Vereins-Admins ohne Freigabe verwalten das Plugin weiter, nutzen es aber nicht. Wer keine Freigabe hat, bekommt
  an den Endpunkten des Plugins `404 plugin_not_found`, als wäre es nicht installiert, und bei `ext.submit`, `ext.delete` und
  `ext.action` `403 plugin_forbidden`. Seine Rollen im Plugin und Mitteilungen des Plugins gelten für diese Person nicht. Eine
  bereits erteilte Zustimmung ruht: Der Dienst bekommt zu dieser Person keine Kennung mehr (`null`), auch nicht aus früheren
  Formularen oder Knöpfen, und ihre Kennung gilt als unbekannt. Kommt die Freigabe zurück, gilt die Zustimmung ohne neue Frage;
  bis dahin lässt sie sich unter Ich › Plugins widerrufen. `MemberDeactivated`, `MemberAnonymized`, `ConsentRevoked` und
  `ExtensionDeleted` gehen weiter an den Dienst.
  Karten und Sammlungen mit `sync: true` liegen auch auf den Geräten von Mitgliedern ohne Freigabe, die App blendet sie dort
  nur aus: Vertrauliches gehört in Sammlungen mit `sync: false`. Dafür nennt `GET /api/v1/plugins/off` jedem Mitglied die
  Kurznamen aller abgeschalteten und ihm nicht freigegebenen Plugins, sonst nichts über sie. „Öffentlich“ geht nur mit „Alle“ (`422 public_restricted`).
- **`visible_to` einer Seite** prüft auch der Server: Wer sie nicht sehen darf, kann sie nicht öffnen und bekommt für sie kein Token
  (`404 page_not_found`). Daten schützt es nicht, das tun die Rechte der Sammlung und der Dienst anhand der Rollen im Token.
- **Entfernen** löscht die Daten des Plugins sofort. Das Konto verschwindet, sobald der Dienst `PluginUninstalled` bekommen hat
  oder die Versuche erschöpft sind.
- **Ohne Identität** (`identity: none`): Ein ausgegebener Zugang gilt beim Dienst bis zu zwei Stunden weiter, auch nach einer
  App-Sperre oder dem Entzug der Freigabe, und lässt sich so lange weitergeben. Öffentlich geschaltet kann jede Person mit dem Link schreiben.

## Datensätze eines Plugins

Nennt das Manifest Sammlungen, liest und schreibt der Dienst sie hier, soweit `plugin` in `read` oder `write` der Sammlung steht.
`/ext/…` nimmt Namen von Sammlungen nicht an (`422 use_records`).

| Methode und Pfad | Zweck |
|---|---|
| `GET /plugin/records/{collection}?limit=&cursor=&owner_type=&owner_id=` | Liste, neueste zuerst: `{records, next_cursor}` |
| `GET /plugin/records/{collection}/{id}` | ein Datensatz |
| `PUT /plugin/records/{collection}/{id}` | ersetzen (`{data, version?}`) oder unter einer neuen UUIDv7 anlegen (`{owner, data}`) |
| `DELETE /plugin/records/{collection}/{id}?version=` | löschen |

Personen stehen als Kennung da, auch in `data`, aber nur, wenn sie zugestimmt haben; sonst steht dort `null`. Wer selbst ein
Formular der App abschickt, nennt damit sich, nicht andere. Schickt der Dienst dieses `null` beim Ändern zurück, bleibt die
Person stehen; leer wird das Feld, wenn es in `data` fehlt. Felder, die ein Formular des Plugins als `member` führt, nehmen
eine Kennung an. Mit `version` ändert der Dienst nur die Fassung, die er kennt (sonst `409 version_conflict`). Grenzen: 64 KB je
Datensatz, 50.000 Datensätze und 100 MB je Plugin; mit `sync: true` 16 KB, 5000 Datensätze, 2 MB und 50 an derselben Stelle
(von Mitgliedern gelöschte zählen 30 Tage lang zu den 5000). Eine Person hat höchstens 500 Einträge je Plugin, solche
gelöschten mitgezählt. Was sie in einer Sammlung über eine Rolle des Plugins oder als Admin (`editors`) anlegt, zählt dazu
nie, auch nicht, wenn sie die Rolle später abgibt; dafür gelten nur die Grenzen je Plugin. Eine einzige Person mit Rolle
kann ein Plugin mit `sync: true` deshalb füllen, danach legt dort niemand mehr etwas an. Große Bestände (Buchungen,
Messwerte, Archive) gehören in eine Sammlung mit `sync: false`. Seiten des Plugins, denen die Person nicht zugestimmt hat,
zählen nicht je Person: Sie dürfen zusammen höchstens die Hälfte des Plugins füllen. „An mir selbst“ legen
sie nichts an (`403 consent_required`). Ein Mitglied ohne Rolle belegt höchstens ein Viertel der Bytes (500 KB mit
`sync: true`, sonst 25 MB); wer einen fremden Eintrag vergrößert, dem zählt er.
Schreibt eine Person, kommt der Webhook `ExtensionSubmitted` mit `record_id` und `collection`; `person` ist nur gesetzt, wenn
der Dienst die Sammlung lesen darf und die Person ein Formular der App abgeschickt oder zugestimmt hat, sonst `null`.

Kennungen, die der Dienst schickt (Filter, Besitzer, Personenfelder), gelten nur, solange er die Person so kennt: weil sie
zugestimmt, selbst ein Formular in eine Sammlung geschickt hat, die er liest, oder einen Knopf in einem seiner Bausteine
gedrückt hat. Sonst, auch nach einem Widerruf, antwortet clubforge wie bei einer erfundenen Kennung mit `422`.

Löscht eine Person einen Datensatz, kommt `ExtensionDeleted` mit `record_id` und `collection`, `person` nach denselben Regeln.
Der Dienst dieses Plugins bekommt ihn, auch ohne ihn zu abonnieren, und löscht dann seine Kopie; andere Dienste nie.

Ein neues Plugin ist auf Gruppen beschränkt, bis ein Vereins-Admin das ausdrücklich aufhebt; ohne freigegebene Gruppe legt
es nirgends etwas an. Mit freigegebenen Gruppen legt es nur an diesen Gruppen, an deren Terminen, an Terminen des
ganzen Vereins und an ihren Mitgliedern etwas an oder ändert es, nicht am Verein. Was schon da ist, bleibt lesbar und
löschbar. Private Gruppen sind immer ausgeschlossen. Dasselbe gilt für Karten und andere Erweiterungsdaten, die der Dienst
eines Plugins über `/ext/…` anlegt oder ändert. **Lesen** begrenzt die Freigabe nicht: Termine, Mitglieder und Webhooks bekommt
der Dienst im Rahmen seiner Rechte aus dem ganzen Verein. `GET /plugin` nennt die Gruppen in `groups`: `null` heißt
unbeschränkt, `[]` nirgends.

Eine Plugin-Seite erfährt ohne Zustimmung der Person nicht, welche Datensätze von ihr sind: `mine` ist `null`, Eigenes verhält
sich wie Fremdes, und wo nur Eigenes zu lesen wäre, kommt `403 consent_required`. Wiederholt sie ein Anlegen mit derselben
`id`, heißt `409 record_id_taken`: Der erste Versuch ist angekommen.

Freie Texte, die ein Mitglied in eine Sammlung mit `viewers` unter `read` schreibt, prüft der Wortfilter des Vereins
(`422 blocked_word`; eine Plugin-Seite erfährt das Wort nicht). Ungeprüft bleibt, was der Dienst schreibt, was an einer Person
hängt und was nur `editors` oder eine Rolle lesen: Dafür ist das Plugin verantwortlich.

## Webhooks an Dienste von Plugins

**Dienste von Plugins** bekommen statt der Mitglieds-ID eine Kennung `person`, die nur für dieses Plugin gilt
(`RudelMember…`, `ExtensionAction`), und nur mit Zustimmung der Person oder wenn sie das Ereignis selbst an das Plugin
geschickt hat (Formular, Knopf), und nur solange sie das Plugin nutzen darf; sonst `null`. Das prüft clubforge vor jedem Versuch neu. Zu Zusagen bekommen sie nur die Zählung. Diese Ereignisse kommen bei ihnen dazu, immer und ohne eigenes Recht:

| Typ | `data` | Pflicht des Dienstes |
|---|---|---|
| `MemberDeactivated` | `person` | nichts mehr im Namen der Person tun |
| `MemberAnonymized` | `person` | alles zu dieser Kennung löschen |
| `ConsentRevoked` | `person`, `kind`, `scope` | die Zustimmung nicht mehr nutzen; `kind = actions`: die Kennung aus Formularen und Knöpfen nicht mehr benutzen |
| `PluginUninstalled` | `slug` | alle Daten löschen |
| `PluginSettingsChanged` | – | Einstellungen mit `GET /plugin` neu holen |

Sie gehen auch hinaus, wenn das Plugin, sein Abo oder das Modul abgeschaltet ist, und zu Personen nur, wenn das Plugin
sie kennt. Ein Plugin mit `identity: none` bekommt nie eine Kennung.

- `MemberAnonymized` und `ConsentRevoked` an Plugins versucht clubforge **sieben Tage** lang. Diese Versuche schalten das
  Abo nicht ab; kommt der Hinweis nie an, zeigt es die Verwaltung beim Plugin.

## Endpunkte nur für Dienste von Plugins

| Methode und Pfad | Recht | Zweck |
|---|---|---|
| `GET /groups` | `groups:read` | Namen und IDs der nicht privaten, nicht archivierten Gruppen |
| `GET /plugin` | – (nur das Konto eines Plugins) | Eigene Fassung, Rechte, Rollen, Einstellungen, freigegebene Gruppen (`groups`: `null` = nicht beschränkt, `[]` = nirgends), Ablauf des Tokens. `persons` je Rolle nennt nur, wer zugestimmt hat; `unnamed` sagt, wie viele fehlen (`null`: 1 bis 4) |
