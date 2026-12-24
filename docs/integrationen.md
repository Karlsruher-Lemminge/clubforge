# Integrationen: Dienstkonten, Webhooks und eigene Karten

Externe Werkzeuge des Vereins (Hallenbelegung, Kassenbuch, Wettkampfmeldung, ein kleines Skript auf dem Vereins-PC)
können mit clubforge zusammenarbeiten, ohne die App zu verändern:

- **Lesen** über die Integrations-API: Termine, Mitglieder (nur freigegebene Felder).
- **Schreiben** von Erweiterungsdaten: eigene Daten an Verein, Gruppe, Termin oder Person, darunter **Anzeige-Bausteine**,
  die die App als Karte auf der Startseite „Heute“ (höchstens drei, alle unter „Verein“ › Apps), als Abschnitt im Termin oder als Menüeintrag zeigt.
- **Benachrichtigen**: Glocke und Push an Mitglieder, Absender „Integration ‹Name›“.
- **Ereignisse empfangen** per Webhook: signiert, mit Wiederholung, nur an öffentliche https-Adressen.

Grundlage ist SPEC-plattform § 4.4. Das Modul ist **standardmäßig aus**: Vereins-Admins schalten es unter
**Verwaltung › Module › Integrationen** ein und richten danach alles unter **Verwaltung › Integrationen**
ein. Ausgeschaltet antworten Integrations-API und Verwaltung mit 404, Webhooks gehen nicht
mehr raus und die App blendet Karten, Abschnitte und Menüeinträge aus; gespeicherte Daten und Dienstkonten bleiben.

## Dienstkonten und Tokens

Ein Dienstkonto steht für ein Werkzeug. Es hat einen Namen, Rechte und optional eine **Beschränkung auf eine Gruppe** (`rudel_id`):
Dann sieht es nur Termine dieser Gruppe (und vereinsweite), schreibt Erweiterungsdaten nur an diese Gruppe, ihre Termine
und ihre Mitglieder und benachrichtigt nur diese Gruppe. Bei Plugins ist das anders: Dort begrenzt die Auswahl der Gruppen
das meiste Lesen nicht (siehe „Plugins“).

**Private Gruppen sieht kein Dienstkonto** (wie auch Vereins-Admins sie nicht sehen): keine Termine, die nur an private
Gruppen gehen, keine Mitglieder, Beitritte oder Austritte, keine Erweiterungsdaten und keine Benachrichtigungen dorthin,
und private Gruppen tauchen in `rudel_ids` nicht auf. Auf eine private Gruppe lässt sich ein Konto nicht beschränken;
wird die Gruppe eines beschränkten Kontos später privat, sieht das Konto nur noch Vereinstermine.

| Recht | Erlaubt |
|---|---|
| `events:read` | Termine lesen (an den Verein und an nicht private Gruppen, nie private Termine), Webhooks zu Terminen und Zusagen |
| `members:read` | Mitglieder lesen, nur Felder mit Freigabe „alle Mitglieder“, ohne App-gesperrte Personen; Webhooks zu Gruppen-Mitgliedschaften |
| `news:read` | Webhook „Neuigkeit veröffentlicht“ |
| `notify:send` | Benachrichtigungen senden (`POST /notify`) |
| `ext:write:<namespace>` | Erweiterungsdaten im eigenen Namespace schreiben, lesen und löschen |

Ein **Token** (`cfi_…`) wird nur einmal angezeigt. Gespeichert wird nur sein SHA-256-Hash; wer es verliert, erzeugt ein
neues und widerruft das alte. Tokens laufen ab (die Admin-Seite bietet 30, 90 oder 365 Tage an, die API höchstens 730), lassen sich einzeln widerrufen,
und ein abgeschaltetes Dienstkonto sperrt alle seine Tokens. Die Admin-Seite zeigt je Token „zuletzt benutzt“ und die
Zahl der Anfragen.

- **Rate-Limit**: 120 Anfragen pro Minute und Token (Betrieb: `CF_INTEGRATION_RATE_LIMIT`). Darüber antwortet die API
  mit `429` und `Retry-After: 60`.
- **Audit-Log**: Anlegen, Ändern und Löschen von Konten, Tokens und Abos, jedes Schreiben und Löschen von
  Erweiterungsdaten, jede Benachrichtigung und jeder Knopfdruck. Lesende Anfragen zählen nur „zuletzt benutzt“ hoch.

## API

Basis: `https://app.‹verein›/api/v1/integration`, Anmeldung mit `Authorization: Bearer cfi_…`. Die vollständige
Beschreibung als OpenAPI liegt unter `/api/v1/integration/openapi.json`, lesbar unter `/api/v1/integration/docs`.
Fehler kommen als Problem-JSON (`{"code": "...", "detail": "..."}`).

| Methode und Pfad | Recht | Zweck |
|---|---|---|
| `GET /me` | – | Eigenes Dienstkonto (Name, Rechte, Gruppe) |
| `GET /events?from=…&to=…` | `events:read` | Einzeltermine im Zeitraum (ISO mit Zeitzone, höchstens 400 Tage; Standard: 30 Tage ab jetzt), mit Zusagezahlen |
| `GET /members` | `members:read` | Mitglieder mit Anzeigename, Name, Eintrittsjahr und den Feldern für alle Mitglieder |
| `PUT /ext/{namespace}/{type}/{key}` | `ext:write:<ns>` | Eintrag anlegen oder ersetzen |
| `DELETE /ext/{namespace}/{type}/{key}` | `ext:write:<ns>` | Eintrag löschen |
| `GET /ext/{namespace}?type=…` | `ext:write:<ns>` | Eigene Einträge auflisten |
| `POST /notify` | `notify:send` | Benachrichtigung an den Verein oder an Gruppen |
| `GET /groups` | `groups:read` | Namen und IDs der nicht privaten, nicht archivierten Gruppen |
| `GET /plugin` | – (nur das Konto eines Plugins) | Eigene Fassung, Rechte, Rollen, Einstellungen, freigegebene Gruppen (`groups`: `null` = nicht beschränkt, `[]` = nirgends), Ablauf des Tokens. `persons` je Rolle nennt nur, wer zugestimmt hat; `unnamed` sagt, wie viele fehlen (`null`: 1 bis 4) |

Fehlercodes: `401` (`unauthenticated`, `invalid_token`, `token_expired`, `token_revoked`), `403` (`missing_scope`,
`forbidden`), `422` (`invalid_record`, `invalid_owner`, `too_many_records`, `invalid_query`), `429` (`rate_limited`).

### Erweiterungsdaten

Ein Eintrag ist eindeutig durch Namespace, Typ und Schlüssel; ein zweites `PUT` ersetzt ihn. Er hängt an einem
**Besitzer**, und wer den Besitzer sieht, sieht den Eintrag (per Sync auch offline):

| `owner_type` | `owner_id` | sichtbar für |
|---|---|---|
| `club` | – | alle Mitglieder |
| `rudel` | ID der Gruppe | Mitglieder der Gruppe |
| `event` | Termin-ID | wer den Termin sieht (nicht an private Termine) |
| `occurrence` | Einzeltermin-ID | wer den Einzeltermin sieht |
| `member` | Mitglieds-ID | nur diese Person |

```json
PUT /ext/halle/ui.card/heute
{"owner_type": "club", "data": {"v": 1, "title": "Hallenbelegung", "text": "**Halle 1** ist ab 18 Uhr frei."}}
```

Grenzen: `data` höchstens 16 KB, 50 Einträge je Namespace und Besitzer, je Namespace insgesamt höchstens 5000 Einträge
und 2 MB (sonst `422 namespace_full`), Namespace `^[a-z][a-z0-9-]{1,39}$`, Typ `^[a-z][a-z0-9_.-]{0,39}$`, Schlüssel bis
100 Zeichen. Löschen ist weich: Die Einträge verschwinden aus der App und werden beim nächsten Sync von den Geräten
entfernt; nach 30 Tagen löscht clubforge sie endgültig. Wird der Besitzer gelöscht (Termin, Einzeltermin), gehen seine
Einträge mit. Admins können unter **Integrationen › Erweiterungsdaten** alle Einträge eines Namespace löschen.

Als Herkunft zeigt die App unter Karten, Abschnitten und Menüeinträgen den Namen des Dienstkontos („Integration
„Hallenbelegung““). Wer den Eintrag sieht, sieht also auch diesen Namen; benennt ein Admin das Konto um, ändert er
sich in der App mit. Weitere Angaben des Kontos (Rechte, Gruppe, Tokens) kommen nicht aufs Gerät.

Eigene Typen (alles ohne `ui.`) speichert clubforge nur, die App zeigt sie nicht an.

### Datensätze eines Plugins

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

### Anzeige-Bausteine (Version 1)

Typen mit `ui.` haben ein festes Schema; unbekannte Felder, Typen und Versionen lehnt der Server ab. Es gibt keine
Ausdrücke, kein HTML und kein Skript. Ältere Apps blenden Bausteine einer neueren Version aus.

| Typ | Besitzer | Wo |
|---|---|---|
| `ui.card` | `club`, `rudel`, `member` | Karte auf der Startseite |
| `ui.section` | `event`, `occurrence` | Abschnitt im Termin (an der Serie: in jedem Einzeltermin) |
| `ui.menu` | `club`, `rudel`, `member` | Eintrag im Profil, öffnet einen Link im Browser |

`ui.card` und `ui.section`:

| Feld | Pflicht | Inhalt |
|---|---|---|
| `v` | ja | `1` |
| `title` | ja | bis 80 Zeichen |
| `text` | | Markdown-light, bis 2000 Zeichen: `*fett*` (auch `**fett**`), `_kursiv_`, `~durchgestrichen~`, `` `Code` ``, Listen (`- `, `1. `), Zitate (`> `), Überschriften (`# `), Links `[Text](https://…)` nur mit https |
| `metrics` | | bis 4 × `{"label": ≤ 40, "value": ≤ 20}`, groß dargestellte Kennzahlen |
| `items` | | bis 10 × `{"label": ≤ 80, "value": ≤ 40}` (value optional), eine kurze Liste |
| `link` | | `{"label": ≤ 40, "url": "https://…"}` |
| `button` | | `{"label": ≤ 40, "action": "^[a-z0-9_-]{1,40}$"}`, siehe unten |
| `order` | | 0 bis 1000, Standard 100; kleinere zuerst |

`ui.menu`: `{"v": 1, "title": ≤ 40, "url": "https://…", "order": …}`.

**Knopf**: Drückt ein Mitglied den Knopf, geht das als Command `ext.action` in die Warteschlange der App (auch
offline, wird später gesendet). Der Server prüft, dass die Person den Baustein sieht und die Aktion dort steht, und
schickt dem Dienstkonto, dem der Baustein gehört, den Webhook `ExtensionAction` (das Konto muss ihn abonniert haben).
Ein Knopfdruck, der mehrfach gesendet wird, zählt einmal. Je Person und Baustein höchstens 10 Knopfdrücke pro Minute;
darüber lehnt der Server ab (`429 rate_limited` im Ergebnis des Commands).

Links im `text` eines Bausteins sind nur mit `https` klickbar, andere bleiben Text; neben dem Linktext zeigt die App den
Host (wie bei `ui.menu`), damit niemand einem harmlos benannten Link auf eine fremde Seite folgt.

### Benachrichtigungen

```json
POST /notify
{"title": "Halle 1 gesperrt", "body": "Wasserschaden, Training in Halle 2", "audience": "rudel",
 "rudel_ids": ["‹rudel-id›"], "url": "/rudel"}
```

Titel bis 80, Text bis 300 Zeichen, `url` ist ein Pfad in der App (`/…`, nie `//host`). Die Glocke zeigt
„Integration ‹Name›: ‹Titel›“; Push gibt es je nach Einstellung der Person (Ereignis „Hinweis einer Integration“,
abschaltbar). Mit Beschränkung nur an die eigene Gruppe, nie an private Gruppen (`422 invalid_rudel`).

Eigenes **Kontingent** je Dienstkonto, unabhängig vom Rate-Limit der API: höchstens 6 Benachrichtigungen je Stunde, an
den ganzen Verein (`audience: club`) höchstens 2 am Tag. Darüber antwortet die API mit `429 notify_limit` und
`Retry-After`. Gleicher Titel und Text binnen einer Stunde gilt als **Dublette** (etwa eine Wiederholung nach einem
Netzfehler): Antwort `200` mit `{"id": "‹ID der ersten›", "duplicate": true}`, es geht nichts ein zweites Mal hinaus.

## Webhooks

Ein Abo gehört zu einem Dienstkonto: eine Adresse und eine Auswahl aus dem Katalog. Beim Anlegen zeigt die Admin-Seite
das **Geheimnis** (`whsec_…`) einmal an; damit prüft der Empfänger die Signatur.

### Katalog

Jede Zustellung ist ein `POST` mit JSON:

```json
{"id": "‹Ereignis-ID›", "type": "CommitmentChanged", "data": {…}, "delivery_id": "‹Zustell-ID›",
 "created_at": "2026-10-15T10:00:00+00:00"}
```

| Typ | Recht | `data` |
|---|---|---|
| `EventCreated`, `EventUpdated`, `EventDeleted` | `events:read` | `event_id` |
| `OccurrenceChanged`, `OccurrenceRescheduled`, `OccurrenceCancelled`, `OccurrenceUncancelled`, `OccurrenceDeleted` | `events:read` | `occurrence_id`, `event_id` |
| `CommitmentChanged` | `events:read` | `occurrence_id`, `event_id`, `member_id`, `status` (`going`, `maybe`, `declined`, `waitlist`), `previous`, `guests`; bei eingeschränkter Teilnehmerliste nur `occurrence_id`, `event_id`, `counts` (`going`, `maybe`, `waitlist`, `guests`) |
| `NewsPublished` | `news:read` | `news_post_id`, `audience`, `rudel_ids` |
| `RudelMemberJoined`, `RudelMemberAdded`, `RudelMemberLeft` | `members:read` | `rudel_id`, `member_id` |
| `ExtensionAction` | – (nur das besitzende Konto) | `record_id`, `namespace`, `type`, `key`, `owner_type`, `owner_id`, `action`, `member_id` |

Die Nutzlast enthält bewusst nur IDs und Zustände; Einzelheiten holt das Werkzeug über die API mit seinen Rechten.
Private Termine, Termine und Neuigkeiten nur an private Gruppen, Kommentare zu Zusagen und Mitgliedschaften in privaten
Gruppen gehen nie hinaus. Sieht die Teilnehmerliste eines Termins nur die Verantwortlichen, enthält `CommitmentChanged`
keine Person, nur die Zählung. Ein Konto mit Beschränkung auf eine Gruppe bekommt nur Ereignisse dieser Gruppe (und vereinsweite
Termine).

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

### Kopfzeilen und Signatur

| Kopfzeile | Inhalt |
|---|---|
| `X-Clubforge-Event` | Typ, z. B. `CommitmentChanged` |
| `X-Clubforge-Delivery` | Zustell-ID; bei einer Wiederholung dieselbe (zum Erkennen doppelter Zustellungen) |
| `X-Clubforge-Signature` | `t=‹Unix-Zeit›,v1=‹hex(HMAC-SHA256(Geheimnis, "‹t›.‹Rohtext›"))›` |

Der Empfänger rechnet die Signatur über den **unveränderten Rohtext** nach, vergleicht in konstanter Zeit und lehnt
Zustellungen ab, deren `t` mehr als fünf Minuten abweicht (gegen Wiedereinspielen).

Python:

```python
import hashlib, hmac, time

def verify(secret: str, header: str, body: bytes, tolerance: int = 300) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(","))
    t = int(parts["t"])
    if abs(time.time() - t) > tolerance:
        return False
    mac = hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(mac, parts.get("v1", ""))
```

Shell (zum Nachrechnen einer gespeicherten Zustellung, `body.json` ist der Rohtext):

```sh
t=1760522400   # aus der Kopfzeile
printf '%s.' "$t" | cat - body.json | openssl dgst -sha256 -hmac "$WHSEC" -r | cut -d' ' -f1
# muss dem v1-Wert der Kopfzeile entsprechen
```

Eigenen Empfänger mit einer signierten Testzustellung prüfen:

```sh
body='{"id":"test","type":"EventCreated","data":{"event_id":"test"}}'
t=$(date +%s)
sig=$(printf '%s.%s' "$t" "$body" | openssl dgst -sha256 -hmac "$WHSEC" -r | cut -d' ' -f1)
curl -sS https://hooks.example.org/clubforge -H 'Content-Type: application/json' \
  -H 'X-Clubforge-Event: EventCreated' -H "X-Clubforge-Signature: t=$t,v1=$sig" -d "$body"
```

### Zustellung, Wiederholung, Abschalten

- Erfolg ist jede Antwort `2xx`. Jede Zustellung hat **15 Sekunden insgesamt** (Verbinden, TLS, Senden, Lesen), auch
  wenn der Empfänger die Antwort langsam tröpfeln lässt. Bis zu 4 Zustellungen laufen gleichzeitig; ein langsamer
  Empfänger hält die anderen nicht auf. Weiterleitungen (`3xx`) werden **nicht** verfolgt und zählen als Fehler.
- Vor jeder Zustellung prüft clubforge erneut, ob Abo und Konto noch bestehen, die Ereignisart noch abonniert ist und
  das Konto das nötige Recht noch hat; sonst wird die Zustellung **abgebrochen** (`cancelled`) statt gesendet.
- Wiederholung nach 1 min, 5 min, 30 min, 2 h, 6 h und 12 h; nach 7 Versuchen gilt die Zustellung als fehlgeschlagen.
- `MemberAnonymized` und `ConsentRevoked` an Plugins versucht clubforge **sieben Tage** lang. Diese Versuche schalten das
  Abo nicht ab; kommt der Hinweis nie an, zeigt es die Verwaltung beim Plugin.
- Nach 20 Fehlversuchen in Folge schaltet clubforge das Abo ab; die Admin-Seite zeigt den Grund und schaltet es
  wieder ein. Ein Erfolg setzt den Zähler zurück.
- Das **Zustell-Log** unter Integrationen zeigt die letzten Zustellungen mit Versuchen, HTTP-Status und Fehler.
  Erledigte Einträge werden nach 30 Tagen gelöscht.

### Erlaubte Adressen

Nur `https` auf Port 443, ohne Zugangsdaten in der Adresse. Ziele im eigenen Netz sind gesperrt: `localhost`, Namen
ohne Punkt, `.local`, `.internal`, private, Loopback-, Link-local-, CGNAT- und Multicast-Adressen, auch als
IPv4-in-IPv6. Bei NAT64 (`64:ff9b::/96`) zählt die eingebettete IPv4; `64:ff9b:1::/48`, 6to4 (`2002::/16`) und Teredo
(`2001::/32`) sind gesperrt. clubforge löst den Namen bei jeder Zustellung selbst auf, prüft alle Adressen und verbindet
sich mit einer geprüften (kein Umweg über DNS-Rebinding). Proxy-Variablen der Umgebung werden ignoriert.

`CF_WEBHOOK_EXTRA_HOSTS` (`host:port`, durch Komma getrennt) erlaubt zusätzliche Ziele auch per http. Das ist **nur für
Tests** mit einem eigenen Empfänger gedacht und darf **nie in Produktion** gesetzt werden: es hebelt den Schutz vor
internen Zielen aus. `CF_PUSH_EXTRA_HOSTS` gilt nur für Push, nicht für Webhooks.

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

## Beispiel

[`beispiele/hallenbelegung.py`](beispiele/hallenbelegung.py) legt eine Karte „Hallenbelegung“ auf die Startseite und
nimmt als kleiner Empfänger die Knopfdrücke entgegen (fiktive Daten, nur Python-Standardbibliothek).
