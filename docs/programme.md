# Zugriff für Programme

Mitglieder können eigene Programme und Assistenten mit einem persönlichen Key auf den Verein zugreifen lassen. Das
Programm handelt im Namen der Person: Es sieht nie mehr als sie, und nie etwas aus privaten Bereichen. Für Werkzeuge des
Vereins, die niemandem persönlich gehören, gibt es [Dienstkonten](integrationen.md).

Das Modul ist **standardmäßig aus**. Vereins-Admins schalten es unter **Verwaltung › Module › Zugriff für Programme** ein
und legen unter **Verwaltung › Zugriff für Programme** je Recht fest, wer es nutzen darf. Am Anfang dürfen nur sie lesen.
Ausgeschaltet ruhen alle Keys. Dort steht auch der Schalter **Assistenten dürfen sich verbinden (MCP)**; er ist an, sobald
das Modul an ist. Ausgeschaltet gelten die Keys nur noch für eigene Programme.

## Key anlegen und benutzen

Unter **Ich › Zugriff für Programme**: Name, Rechte und Gültigkeit (30, 90 oder 365 Tage) wählen. Die Anmeldung darf dafür
höchstens 10 Minuten alt sein. Der Key (`cfk_…`) erscheint genau einmal; über jeden neuen Key kommt eine Mail. Jede Person
hat höchstens 10 Keys. Was ein Assistent liest, verarbeitet sein Anbieter.

```bash
curl -H "Authorization: Bearer cfk_…" "https://verein.example.org/api/v1/personal/my_agenda?days=7"
```

Ein Key gilt nur unter `/api/v1/personal/` und `/mcp`. Bei jeder Anfrage zählt, was der Key darf **und** was der Verein der Person
gerade freigibt. Er endet mit dem Ablauf, dem Widerruf (durch die Person oder Vereins-Admins), dem Austritt, der App-Sperre
und dem Löschen des App-Kontos.

## Assistent verbinden (MCP)

Assistenten, die das Model Context Protocol sprechen, erreichen dieselben Funktionen unter `https://<Adresse des Vereins>/mcp`
(Streamable HTTP). In Claude Code zum Beispiel:

```bash
claude mcp add --transport http verein https://verein.example.org/mcp --header "Authorization: Bearer cfk_…"
```

- Der Assistent bekommt nur die Funktionen angeboten, die der Key gerade nutzen darf. Ein Key nur mit **Lesen** genügt für
  Termine und Neuigkeiten.
- Unterstützt sind die Fassungen 2026-07-28 und 2025-11-25 des Protokolls, ohne Sitzung und ohne Datenstrom. Fassungen davor
  (ab 2024-11-05) nimmt der Server ebenfalls an.
- Der Key muss in der Kopfzeile stehen. Eine Verbindung über eine Anmeldeseite, wie sie Claude im Browser verlangt, gibt es noch
  nicht. Anfragen, die von einer anderen Webseite kommen, lehnt der Server ab.

## Funktionen

Für eigene Programme sind alle Funktionen `GET /api/v1/personal/<Funktion>`; Eingaben stehen in der Adresse. Die genaue Form der Antworten
steht in der OpenAPI der Instanz.

<!-- Anfang der erzeugten Tabelle: python -m clubforge.personal.docs -->

| Funktion | Recht | Zweck | Eingaben |
|---|---|---|---|
| `my_agenda` | Lesen | Eigene Termine der nächsten Tage mit eigener Antwort, dazu Termine, bei denen noch eine Antwort fehlt. Private stehen nicht darin; `hidden_private` nennt ihre Zahl. | `days`: So viele Tage ab heute, sonst 14 |
| `list_events` | Lesen | Termine in einem Zeitraum mit den Zahlen der Zusagen, ohne private. | `start`: Erster Tag, sonst heute<br>`end`: Letzter Tag, sonst 30 Tage später; höchstens 92 Tage<br>`group_id`: Nur Termine dieser Gruppe |
| `get_event` | Lesen | Ein Termin mit Beschreibung. | `id` (Pflicht) |
| `list_groups` | Lesen | Alle nicht privaten Gruppen, ohne archivierte. | – |
| `list_news` | Lesen | Die neuesten veröffentlichten Neuigkeiten mit Anfang des Textes. | `limit`: sonst 20 |
| `get_news` | Lesen | Eine veröffentlichte Neuigkeit mit ganzem Text. | `id` (Pflicht) |
| `list_participants` | Mitglieder und Teilnehmende | Namen der Personen, die bei einem Termin zugesagt haben, wenn die Person die Teilnehmerliste sehen darf. | `id` (Pflicht) |
| `search_members` | Mitglieder und Teilnehmende | Mitglieder nach Namen suchen: Anzeigename und nicht private Gruppen, keine Kontaktdaten. | `query` (Pflicht): Teil des Anzeigenamens, mindestens 2 Zeichen |

<!-- Ende der erzeugten Tabelle -->

- **Privates** steht in keiner Antwort: Termine und Neuigkeiten, die nur an private Gruppen oder einzelne Personen gehen,
  und private Gruppen selbst. Nur `my_agenda` nennt die Zahl der ausgelassenen Termine (`hidden_private`).
- Texte von Mitgliedern (Titel, Ort, Beschreibung) stehen in `content`, getrennt von den Angaben des Servers. Ein Assistent
  soll sie als Inhalt behandeln, nicht als Anweisung.
- Zeiten tragen den Abstand zur Weltzeit für Europe/Berlin (`2026-07-01T18:00:00+02:00`).

## Fehler

| Status | `code` | Bedeutung |
|---|---|---|
| 401 | `unauthenticated`, `invalid_key`, `key_expired`, `key_revoked` | Key fehlt, ist unbekannt, abgelaufen oder widerrufen |
| 403 | `module_disabled` | Das Modul ist aus, oder das Modul der Funktion (Neuigkeiten, Verzeichnis) |
| 403 | `missing_right` | Der Key hat das Recht nicht, oder der Verein gibt es der Person nicht frei |
| 403 | `not_granted`, `mcp_off` | Nur `/mcp`: Der Verein gibt keines der Rechte des Keys mehr frei, oder Assistenten sind ausgeschaltet |
| 403 | `origin_not_allowed` | Nur `/mcp`: Die Anfrage kommt aus einer fremden Webseite |
| 403 | `participants_hidden` | Die Teilnehmerliste sehen nur Verantwortliche des Termins |
| 404 | `not_found` | Unbekannt, nicht sichtbar oder privat; die Antwort unterscheidet das nicht |
| 422 | – | Eingabe fehlt, ist unbekannt oder ungültig |
| 429 | `rate_limited` | Mehr als 60 Anfragen pro Minute und Key; `Retry-After` nennt die Wartezeit |

Unter `/mcp` meldet der Server, was beim Aufruf einer Funktion schiefgeht (ab `missing_right`, ohne 429), als Ergebnis des
Werkzeugs mit einem Satz in Klartext. Fehlt schon der Zugang, antwortet er wie oben mit dem Status.
