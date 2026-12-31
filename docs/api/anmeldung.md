# Anmeldung und Rechte

Jede Anfrage trägt ihren Zugang in der Kopfzeile, nie in der Adresse:

```http
Authorization: Bearer cfk_…
```

Am Anfang erkennst du die Art. Keine gilt an der Stelle einer anderen.

| Zugang | Beginnt mit | Gilt für | Legt an |
|---|---|---|---|
| Persönlicher Key | `cfk_` | `/api/v1/personal/…` und `/mcp` | jedes Mitglied für sich, wenn der Verein es freigibt |
| Token eines Assistenten | `cfo_` | nur `/mcp` | die Anmeldeseite, siehe [Protokoll](../mcp/protokoll.md) |
| Token einer App | `cfa_` | `/api/v1/personal/…`, wenn die Person es erlaubt hat | die Anmeldung bei der App, siehe [Apps](../apps/README.md#im-namen-der-person-handeln) |
| Geheimnis einer App | `cfs_` | nur am Token-Endpunkt der [App-Anmeldung](../apps/README.md) | Vereins-Admins |
| Token eines Dienstkontos | `cfi_` | `/api/v1/integration/…` | Vereins-Admins |
| Webhook-Geheimnis | `whsec_` | zum Prüfen der [Signatur](webhooks.md#signatur-prüfen), nicht zum Anmelden | Vereins-Admins |

Das Cookie der Web-App zählt an keiner dieser Schnittstellen. Behandle alle wie ein Passwort: nicht in Quelltext,
Chats, Bildschirmfotos oder Adressen, sondern in einer Umgebungsvariable oder einem Geheimnisspeicher. clubforge speichert
Keys und Token nur als Hash, das Webhook-Geheimnis verschlüsselt. Verlorene kann niemand wieder anzeigen, nur widerrufen und neu
anlegen.

## Persönlicher Key

Das Programm handelt **im Namen der Person**: Es sieht und darf nie mehr als sie, und nie etwas aus privaten Bereichen.

**Anlegen** unter **Ich › Zugriff für Programme** (die App nennt ihn dort „Schlüssel“): Name, Rechte und Gültigkeit (30, 90 oder
365 Tage) wählen. Den Eintrag gibt es, solange das Modul an ist oder du noch Keys oder Verbindungen hast: Ist es aus, ruhen sie, und du kannst sie nur beenden. Der Key erscheint genau einmal. Über jeden neuen Key kommen eine Mail und ein Eintrag in der Glocke; wer keine Mailadresse hinterlegt
hat, bekommt nur die Glocke. Jede Person hat höchstens 10 gültige Keys. Nimm für jedes Programm einen eigenen, dann kannst du
ihn einzeln widerrufen.

**Ausprobieren:**

```bash
curl -H "Authorization: Bearer $CLUBFORGE_KEY" "https://verein.example.org/api/v1/personal/my_agenda?days=7"
```

### Rechte

<!-- erzeugt: rechte-persoenlich -->

| Recht | Name in der App | Funktionen |
|---|---|---|
| `read` | Lesen | `my_agenda`, `list_events`, `get_event`, `list_groups`, `list_news`, `get_news` |
| `write` | Schreiben | `respond_to_event`, `create_event`, `update_event`, `cancel_occurrence`, `create_news_draft` |
| `people` | Mitglieder und Teilnehmende | `list_participants`, `search_members` |
| `publish` | Neuigkeiten veröffentlichen | `publish_news` |

<!-- Ende erzeugt -->

Bei jeder Anfrage gilt nur, was alle vier Bedingungen erfüllt:

1. Der Key hat das Recht.
2. Der Verein gibt dieses Recht der Person frei (**Verwaltung › Zugriff für Programme**). Am Anfang dürfen nur Vereins-Admins
   lesen, sonst niemand etwas.
3. Das Modul **Zugriff für Programme** ist an, ebenso das Modul der Funktion, etwa Neuigkeiten.
4. Die Person darf es in der App selbst. Wer dort keinen Termin anlegen darf, kann es auch mit dem Recht **Schreiben** nicht.

Ein Entzug wirkt ab der nächsten Anfrage.

### Wann ein Key endet

Mit dem Ablauf, dem Widerruf durch die Person oder einen Vereins-Admin, mit **Alle Sitzungen beenden** durch einen
Vereins-Admin, dem Austritt, der App-Sperre und dem Löschen des App-Kontos. Schaltet der Verein das Modul aus, ruhen alle Keys
nur: Nach dem Einschalten gelten sie wieder, solange sie nicht abgelaufen sind.

### Warum clubforge dich vorher neu anmelden lässt

Für einen neuen Key darf deine Anmeldung höchstens 10 Minuten alt sein. Sonst könnte jede Person an einem offenen Gerät einen
Zugang anlegen, der noch lange gilt. Dieselbe Regel gilt, wenn du einen Assistenten verbindest oder unter **Ich ›
Anmeldewege** ein weiteres Konto verknüpfst.

Läuft deine Anmeldung über einen Anbieter (Google, Microsoft, eigener Server), bittet clubforge ihn, neu zu fragen (`max_age`,
dazu `prompt=login`, wenn der Anmeldeweg kein eigenes `prompt` hat). **Ob er dann wirklich nach dem Passwort fragt, entscheidet
der Anbieter;** mit den Vorlagen für Google und Microsoft erscheint nur die Kontoauswahl.

- Sagt der Anbieter, wann er dich zuletzt selbst angemeldet hat (`auth_time`), prüft clubforge auch das: Beides darf höchstens
  10 Minuten her sein. Hat er nicht neu gefragt, hilft es, sich dort abzumelden oder den Link per Mail zu nehmen.
- Sagt er es nicht, zählt nur eine Anmeldung, bei der clubforge um neues Fragen gebeten hat, also die über **Neu anmelden** an
  dieser Stelle. Ob der Anbieter der Bitte gefolgt ist, bleibt offen: An einem fremden, offenen Gerät schützt das nur so weit
  wie die Sitzung beim Anbieter ([Einzelheiten](../betrieb/anmeldung.md)).

## Dienstkonto und Token

Ein Dienstkonto steht für ein Werkzeug des Vereins, nicht für eine Person. Vereins-Admins legen es unter **Verwaltung ›
Integrationen** an: Name, Rechte und auf Wunsch die Beschränkung auf eine Gruppe. Danach erzeugen sie ein Token.

- Das Token erscheint genau einmal. Die Seite bietet 30, 90 oder 365 Tage an.
- Ein Konto kann mehrere Token haben. So tauschst du eines ohne Lücke: neues erzeugen, im Werkzeug eintragen, altes widerrufen.
- Ein abgeschaltetes Konto sperrt alle seine Token. Sie melden dann `token_revoked`, bis es wieder an ist.
- Die Seite zeigt je Token, wann es zuletzt benutzt wurde, und die Zahl der Anfragen.

### Rechte

<!-- erzeugt: rechte-dienstkonto -->

| Recht | Erlaubt |
|---|---|
| `events:read` | Termine an den Verein und an nicht private Gruppen lesen; Webhooks zu Terminen und Zusagen |
| `members:read` | Mitglieder lesen, nur Felder mit Freigabe „alle Mitglieder“, ohne App-gesperrte Personen; Webhooks zu Gruppen-Mitgliedschaften und dazu, wer in der Mitgliederliste erscheint oder verschwindet |
| `groups:read` | Namen und IDs der nicht privaten Gruppen; mit `members:read` auch, wer dazugehört |
| `news:read` | Webhook, dass eine Neuigkeit veröffentlicht wurde, ohne ihren Text |
| `news:read:text` | Veröffentlichte Neuigkeiten an den Verein und an nicht private Gruppen mit Text lesen |
| `notify:send` | Benachrichtigungen an den Verein oder an Gruppen senden |
| `events:write` | Eigene Termine in nicht privaten Gruppen anlegen und pflegen; Verantwortliche nur zusammen mit `members:read` |
| `events:write:club` | Eigene Termine auch an den ganzen Verein richten; braucht `events:write` |
| `members:sync` | Die ganze Mitgliederliste liefern; wirkt erst, wenn das Konto als Mitgliederquelle ausgewählt ist |
| `ext:write:<namespace>` | Erweiterungsdaten im eigenen Namespace schreiben, lesen und löschen |

<!-- Ende erzeugt -->

`<namespace>` ist ein frei gewählter Name wie `hallenplan`: Kleinbuchstaben, Ziffern und Bindestrich, 2 bis 40 Zeichen, am Anfang
ein Buchstabe. Er gehört dem Konto, das ihn zuerst beschreibt.

### Beschränkung auf eine Gruppe

Ein beschränktes Konto

- liest Termine dieser Gruppe und des ganzen Vereins, und nur Mitglieder dieser Gruppe,
- schreibt Erweiterungsdaten nur an diese Gruppe, ihre Termine und ihre Mitglieder,
- benachrichtigt nur diese Gruppe und bekommt nur ihre Webhooks, dazu die zu vereinsweiten Terminen und Neuigkeiten.

### Privates bleibt draußen

**Private Gruppen sieht kein Dienstkonto:** keine Termine, die nur an sie gehen, keine Beitritte und Austritte, keine
Erweiterungsdaten, keine Benachrichtigungen dorthin, und in `rudel_ids` tauchen sie nicht auf. Wer nur in einer privaten Gruppe
ist, steht mit `members:read` trotzdem in der Mitgliederliste, ohne diese Gruppe. Auf eine private Gruppe lässt sich ein Konto
nicht beschränken. Wird die Gruppe eines beschränkten Kontos später privat, sieht es nur noch, was an den ganzen Verein geht.

### Was im Protokoll steht

Anlegen, Ändern und Löschen von Konten, Token und Abos, jedes Schreiben und Löschen von Erweiterungsdaten, jede Änderung an
eigenen Terminen und jede Benachrichtigung stehen unter **Verwaltung › Protokoll**. Lesende Anfragen zählen nur bei „zuletzt benutzt“ mit.

## Plugins

Der Dienst eines Plugins hat ein eigenes Dienstkonto. Rechte, Token und Webhooks folgen dort dem Manifest und der Freigabe, und
Personen kennt er nur unter einer eigenen Kennung. Wie das geht, steht in der [Dokumentation der Plugins](../plugins/README.md).
