# Webhooks

clubforge meldet deinem [Dienst](dienst.md), wenn etwas geschieht. Dazu schickt es `POST <Adresse des Dienstes>/webhook`. Im Manifest nennst du die Ereignisse:

```json
"scopes": ["events:read"],
"service": { "mode": "external" },
"webhooks": ["CommitmentChanged", "ExtensionSubmitted"]
```

```json
{
  "id": "01990000-0000-7000-8000-000000000001",
  "type": "CommitmentChanged",
  "data": {
    "occurrence_id": "01990000-0000-7000-8000-000000000002",
    "event_id": "01990000-0000-7000-8000-000000000003",
    "counts": { "going": 12, "maybe": 2, "waitlist": 0, "guests": 1 }
  },
  "occurred_at": "2026-10-15T09:00:00.123+00:00",
  "delivery_id": "01990000-0000-7000-8000-000000000004",
  "created_at": "2026-10-15T09:00:00.345678+00:00"
}
```

`occurred_at` ist der Zeitpunkt des Ereignisses, `created_at` der, an dem clubforge die Zustellung angelegt hat. Beide bleiben bei einer Wiederholung gleich.

`data` enthält nur IDs und Zustände. Einzelheiten holst du über die [REST-API](dienst.md).

## Ereignisse

<!-- erzeugt: webhooks -->
| Ereignis | Wann | Recht | Kommt ohne Eintrag | `data` |
| --- | --- | --- | --- | --- |
| `EventCreated` | Termin angelegt | `events:read` | nein | `event_id` |
| `EventUpdated` | Termin geändert | `events:read` | nein | `event_id` |
| `EventDeleted` | Termin gelöscht | `events:read` | nein | `event_id` |
| `OccurrenceChanged` | einzelner Termin einer Serie geändert | `events:read` | nein | `occurrence_id`, `event_id` |
| `OccurrenceRescheduled` | einzelner Termin verschoben | `events:read` | nein | `occurrence_id`, `event_id` |
| `OccurrenceCancelled` | einzelner Termin abgesagt | `events:read` | nein | `occurrence_id`, `event_id` |
| `OccurrenceUncancelled` | Absage zurückgenommen | `events:read` | nein | `occurrence_id`, `event_id` |
| `OccurrenceDeleted` | einzelner Termin gelöscht | `events:read` | nein | `occurrence_id`, `event_id` |
| `CommitmentChanged` | Zusage oder Absage zu einem Termin | `events:read` | nein | `occurrence_id`, `event_id`, `counts` |
| `NewsPublished` | Neuigkeit veröffentlicht | `news:read` | nein | `news_post_id`, `audience`, `rudel_ids` |
| `RudelMemberJoined` | Mitglied einer Gruppe beigetreten | `members:read` | nein | `rudel_id`, `person` |
| `RudelMemberAdded` | Mitglied zu einer Gruppe hinzugefügt | `members:read` | nein | `rudel_id`, `person` |
| `RudelMemberLeft` | Mitglied hat eine Gruppe verlassen | `members:read` | nein | `rudel_id`, `person` |
| `ExtensionAction` | Knopf in einer Karte des Plugins gedrückt | – | nein | `record_id`, `namespace`, `type`, `key`, `owner_type`, `owner_id`, `action`, `person` |
| `ExtensionSubmitted` | Eintrag im Plugin angelegt oder geändert | – | nein | `record_id`, `collection`, `person` |
| `ExtensionDeleted` | Eintrag im Plugin gelöscht | – | ja | `record_id`, `collection`, `person` |
| `BotMentioned` | Plugin im Chat erwähnt | `chat:mentions` | nein | `message_id`, `conversation_id`, `rudel_id`, `person` |
| `MemberDeactivated` | Mitglied ausgetreten | – | ja | `person` |
| `MemberAnonymized` | Mitglied gelöscht | – | ja | `person` |
| `ConsentRevoked` | Zustimmung zum Plugin entzogen | – | ja | `person`, `kind`, `scope` |
| `PluginSettingsChanged` | Einstellungen des Plugins geändert | – | ja | `slug` |
| `PluginScheduled` | Feste Zeit aus dem Zeitplan des Plugins | – | nein | `slug`, `schedule`, `due_at` |
| `PluginUninstalled` | Plugin entfernt | – | ja | `slug` |
<!-- Ende erzeugt -->

„Kommt ohne Eintrag“ heißt: Der Dienst bekommt es immer, denn er muss darauf Daten löschen oder neu laden. `person` ist die Kennung oder `null`. Sie steht da, wenn die Person zugestimmt hat oder
dem Plugin mit diesem Ereignis selbst etwas geschickt hat: mit einem Knopf, einem Formular der App oder einer Frage im Chat. Nimmt sie das zurück oder darf sie das Plugin nicht mehr nutzen, ist es `null`.

Hat der Dienst die Änderung selbst ausgelöst, etwa mit [`PUT /events/{key}`](dienst.md#eigene-termine), steht in `data` zusätzlich `by_self: true`.
Übergehe diese Meldungen, sonst antwortet er endlos auf sich selbst.

### `CommitmentChanged`

Jemand hat zu- oder abgesagt. Wer, erfährt der Dienst nicht. Sehen nur Verantwortliche die Teilnehmerliste eines Termins, kommt gar nichts, denn auch Zahlen verrieten mit der Uhrzeit, wer es war.

### `ExtensionAction`

Jemand hat den Knopf einer [Karte](stellen-und-bloecke.md#anzeige-bausteine-des-dienstes) gedrückt. `action` ist der Name aus dem Knopf, `key` der Schlüssel der Karte. Wer drückt, wird mit Kennung genannt, auch ohne vorher zugestimmt zu haben:
Die Person hat dem Plugin damit selbst etwas geschickt.

### `ExtensionSubmitted`

Jemand hat einen Datensatz angelegt oder geändert. `person` steht nur da, wenn `plugin` in `read` der Sammlung steht und die Person zugestimmt oder ein Formular der App benutzt hat. Was der Dienst selbst schreibt, wird nicht gemeldet.

### `ExtensionDeleted`

Jemand hat einen Datensatz gelöscht. Lösche deine Kopie. Für `person` gilt dasselbe wie bei `ExtensionSubmitted`.

### `ConsentRevoked`

Jemand hat eine Zustimmung entzogen.

| `kind` | `scope` | Bedeutung |
|---|---|---|
| `null` | `null` | alles entzogen: alles über die Person löschen |
| `identity` | ein Recht, etwa `identity:name` | nur diese Angabe löschen |
| `actions` | `null` | was aus Knöpfen und Formularen bekannt ist, löschen |

Kommt etwas anderes, lösche alles über die Person.

### `PluginSettingsChanged`

Der Admin hat Einstellungen geändert. Welche und worauf, steht nicht dabei; lies [`GET /plugin`](dienst.md#eigenes-plugin) neu.

### `PluginScheduled`

Eine feste Zeit aus dem [Zeitplan](manifest.md#schedule) des Manifests ist da, zum Beispiel jeden Morgen um sechs:

```json
"service": { "mode": "external" },
"schedule": [{"id": "abgleich", "every": "day", "at": "06:00"}]
```

`schedule` nennt die `id`, `due_at` die vorgesehene Zeit. Du musst das Ereignis nicht unter `webhooks` eintragen. Rechne damit, dass es
ein bis zwei Minuten später kommt. War clubforge aus, kommt danach nur die letzte versäumte Zeit. Ein neuer oder geänderter Zeitplan
beginnt mit seiner nächsten Zeit. Antworte sofort mit `2xx` und arbeite danach: Die Zustellung wartet nicht auf lange Aufgaben.

### `PluginUninstalled`

Das Plugin wurde entfernt. Lösche alle Daten dieses Vereins. Das Token gilt dann nicht mehr.

## Löschhinweise

`MemberDeactivated`, `MemberAnonymized` und `ConsentRevoked` kommen nur für Personen, deren Kennung der Dienst schon kennen kann.

| Ereignis | Was zu tun ist |
|---|---|
| `MemberDeactivated` | Zugang beenden, nichts Neues mehr zur Person speichern |
| `MemberAnonymized` | alles über die Person löschen |
| `ConsentRevoked` | löschen, je nach `kind` und `scope` |
| `ExtensionDeleted` | Kopie des Datensatzes löschen |
| `PluginUninstalled` | alles löschen |

Diese Hinweise gehen auch hinaus, wenn das Plugin, seine Webhooks oder das Modul **Integrationen** abgeschaltet sind. Ein Plugin mit `identity: none` bekommt keine Hinweise zu Personen.

## Signatur prüfen

Jede Nachricht trägt drei Kopfzeilen:

| Kopfzeile | Inhalt |
|---|---|
| `X-Clubforge-Event` | Name des Ereignisses |
| `X-Clubforge-Delivery` | wie `delivery_id` |
| `X-Clubforge-Signature` | `t=<Unix-Zeit>,v1=<HMAC>` |

Der HMAC-SHA256 geht über `<t>.<Body>` mit dem ganzen Geheimnis samt `whsec_` als Schlüssel. Prüfe die **unveränderten Bytes** des Bodys, bevor du ihn als JSON liest, und lehne Zeiten ab, die mehr als fünf Minuten abweichen:

```python
import hashlib
import hmac
import time


def genuine(secret: str, header: str, body: bytes) -> bool:
    parts = dict(p.split("=", 1) for p in header.split(",") if "=" in p)
    t, given = parts.get("t", ""), parts.get("v1", "")
    if not t.isdigit() or abs(time.time() - int(t)) > 300:
        return False
    wanted = hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(wanted.encode(), given.encode())
```

## Zustellung

- Antworte binnen 15 Sekunden mit einem Status 2xx. Der Inhalt der Antwort ist egal. Dauert die Arbeit länger, erledige sie danach.
- Sonst wiederholt clubforge, die [Abstände](grenzwerte.md#webhooks) wachsen. Weiterleitungen gelten als Fehler.
- Nachrichten können **doppelt und in anderer Reihenfolge** ankommen. Merke dir `id` und übergehe Bekanntes, oder lies den aktuellen Stand über die API, statt dich auf die Reihenfolge zu verlassen.
- Nach 20 Fehlversuchen in Folge schaltet clubforge die Ereignisse ab. Löschhinweise gehen weiter hinaus. Der Admin sieht das unter **Verwaltung › Plugins** und schaltet dort wieder ein.
- Der Dienst muss unter einer öffentlichen Adresse mit `https` auf Port 443 erreichbar sein. Ein [Container neben clubforge](../betrieb.md#dienst-neben-clubforge) braucht das nicht.

Die Zustellung ist dieselbe wie bei Dienstkonten ohne Plugin: [Webhooks der Integrations-API](../../api/webhooks.md).
