# Entwurf 0.9: Wer ein Plugin nutzen darf, persönliche API-Keys, MCP

- Status: **freigegeben** am 2026-12-24
- Datum: 2026-12-24
- Bezug: [Plugin-System](2026-12-22-plugin-system-design.md), [Integrationen](../../integrationen.md), ADR 0003 (Anmeldung), ADR 0004 (Plugins)
- Kennzeichnung: **[N]** vom Auftraggeber entschieden, **[E]** Entscheidung dieses Entwurfs, **[?]** offen

## 1. Ziel

1. Der Verein legt je Plugin fest, wer es nutzen darf, zum Beispiel nur Vereins-Admins und Sportwarte. **[N]**
2. Mitglieder können eigene Programme mit einem persönlichen Key anbinden. **[N]**
3. KI-Assistenten sprechen über MCP mit clubforge; der Verein schaltet das für einzelne Rollen frei. **[N]**

**Nicht Ziel:** frei zusammenstellbare Verwaltungsrechte für Vereinsrollen (**[N]** zurückgestellt), Chat und Direktnachrichten über API
oder MCP, ein eigener KI-Assistent in clubforge, Verwaltung über MCP.

## 2. Ein Baustein für alle drei: die Freigabe

`access_grant` sagt, wer etwas nutzen darf. Dieselbe Tabelle, dieselbe Prüfung und dieselbe Auswahl in der Verwaltung gelten für Plugins, Keys
und MCP. **[E]**

| Spalte | Inhalt |
|---|---|
| `target` | `plugin`, `personal:read`, `personal:write`, `personal:people`, `personal:publish` |
| `plugin_id` | das Plugin, nur bei `target = plugin` |
| `subject_type` | `everyone`, `club_admins`, `club_role`, `rudel`, `member` |
| `club_role`, `rudel_id`, `member_id` | Vereinsrolle, Gruppe oder Person, je mit Fremdschlüssel; gefüllt ist nur die Spalte, die zu `subject_type` gehört |

- Es genügt, wenn **eine** Zeile passt. Keine Zeile heißt: niemand.
- „Vereins-Admin“ ist keine Vereinsrolle, sondern eine Eigenschaft der Person; deshalb ein eigener Eintrag. Vereins-Admins sind **nicht** von
  selbst dabei. Installieren und einstellen können sie ein Plugin trotzdem, und sie können sich jederzeit selbst eintragen.
- `cf_may_use(target, plugin, member)` (SECURITY DEFINER) ist die einzige Prüfung. Sie verlangt `status = 'active'`, keine App-Sperre und kein gelöschtes
  App-Konto. Geprüft wird bei **jeder** Anfrage: Wer die Rolle verliert, ist sofort draußen.
- Private Gruppen sind nicht auswählbar; wird eine Gruppe später privat oder archiviert, zählt ihre Zeile nicht mehr.
- Schreiben nur Vereins-Admins, mit Eintrag im Protokoll (`access.set`, vorher und nachher). Löscht jemand eine Vereinsrolle, fallen ihre Zeilen weg;
  der Dialog nennt die betroffenen Plugins.

## 3. Wer ein Plugin nutzen darf

**Verwaltung › Plugins › „Wer darf es nutzen?“**: Alle, oder eine Auswahl. Die Frage steht auch im Installationsdialog.

| Fall | Verhalten |
|---|---|
| Neu installiert | Vorauswahl „Alle“, sichtbar im Dialog |
| Bestehendes Plugin aus 0.8 | bekommt bei der Migration „Alle“, nichts ändert sich |
| Person ohne Freigabe | Plugin fehlt in `GET /api/v1/plugins`; jeder Endpunkt unter `/api/v1/plugins/<slug>/` antwortet `404 plugin_not_found`, auch über den direkten Link |
| Laufende Plugin-Sitzung (`cfp_…`) | endet mit der nächsten Anfrage |
| Plugin-Rolle ohne Freigabe | zählt nicht; `cf_plugin_member_roles` liefert leer |
| Benachrichtigung an Personen oder Rollen des Plugins | geht nur an Personen mit Freigabe |
| Knöpfe in Karten (`ext.action`), Formulare (`ext.submit`) | `403`, auch aus der Offline-Warteschlange |

- **Bleibt sichtbar:** Karten an einem Termin (`extension_record`, `sync: true`) reisen im Sync mit dem Termin. Wer den Termin sieht, hat die Daten auf
  dem Gerät. Bei beschränkten Plugins blendet die App sie aus; das Manifest darf `sync: true` dann nicht für Vertrauliches benutzen. Der
  Installationsdialog weist darauf hin. Vertrauliches gehört in Sammlungen mit `sync: false`. **[E]**
- **Paketdateien** (`/plugins/<slug>/<version>/…`) bleiben öffentlich, wie in ADR 0004 begründet: Sie enthalten Programm, keine Daten.
- **Plugins ohne Identität:** Die Freigabe wird beim Ausstellen des Zugangs geprüft, ohne Spur. Bei wenigen Freigegebenen ist die Person trotzdem
  leicht zu erraten; der Dialog warnt unter zehn Personen. `public` und eine Beschränkung schließen sich aus.
- **`visible_to`** regelt danach nur noch, wer innerhalb des Plugins welche Seite sieht. Neu prüft der Server es auch beim Öffnen: `pages` nennt
  nur sichtbare Seiten, `/open` und `/token` lehnen die übrigen ab. Eine Seite ohne Stelle gilt als sichtbar.

## 4. Persönliche API-Keys

Für Programme des Vereins gibt es Dienstkonten (`cfi_…`); daran ändert sich nichts. Neu ist ein Key, der **als die Person** handelt.

- **Ich › Zugriff für Programme:** Name, Rechte (Lesen, Schreiben, Mitglieder, Neuigkeiten veröffentlichen), Ablauf 30, 90 oder 365 Tage. Der Key (`cfk_…`) erscheint
  einmal; gespeichert ist nur sein SHA-256. Höchstens 10 je Person. Anlegen verlangt eine Anmeldung, die höchstens 10 Minuten alt ist.
- **Geltung:** nur `/api/v1/personal/…` und `/mcp`. `auth.current` kennt ihn nicht und lehnt ihn überall sonst ab, wie schon `cfp_…`. Ein
  Key kann also keine Keys anlegen, keine Einstellungen ändern und nichts verwalten.
- **Wirksam** ist die Schnittmenge aus Recht des Keys, Freigabe des Vereins (`personal:*`), Modul und dem, was die Person selbst darf (RLS, `authz`,
  Schreibsperre, Verhaltensregeln).
- **Grenzen:** 60 Anfragen je Minute und Key, 30 Änderungen je Stunde und Person.
- **Ende:** Widerruf durch die Person oder einen Vereins-Admin (sieht Name, Person, letzte Nutzung, nie den Inhalt), Ablauf, App-Sperre, Austritt,
  Löschen des App-Kontos. Eine Mail geht bei jedem neuen Key an die Person.

## 5. Was Programme und Assistenten können

**Eine Tabelle im Code** (`personal/operations.py`) beschreibt jede Funktion einmal: Name, Eingabe, Ausgabe, Recht, Text in beiden Sprachen. REST, MCP und
die Doku entstehen daraus und können nicht auseinanderlaufen. **[E]**

| Funktion | Recht | Zweck |
|---|---|---|
| `my_agenda` | `read` | eigene Termine mit eigener Antwort und offenen Antworten |
| `list_events`, `get_event` | `read` | sichtbare Termine, Zahlen der Zusagen |
| `list_groups` | `read` | nicht private Gruppen |
| `list_news`, `get_news` | `read` | veröffentlichte Neuigkeiten |
| `list_participants` | `people` | Namen der Zugesagten, wenn die Person die Liste sehen darf |
| `search_members` | `people` | Anzeigename und Gruppen, keine Kontaktdaten |
| `respond_to_event` | `write` | für sich selbst zu- oder absagen |
| `create_event`, `update_event`, `cancel_occurrence` | `write` | mit den Rechten der Person |
| `create_news_draft` | `write` | Neuigkeit als Entwurf |
| `publish_news` | `publish` | eigenen Entwurf veröffentlichen, nur wenn der Verein es freigibt **[N]**; nie als „Wichtig“ |

- **Schreiben** läuft über `commands.run`, mit einem Schlüssel je Aufruf gegen Doppelungen. Protokoll und Ereignis tragen „über Key ‹Name›“ bzw. „über ‹Assistent›“.
- **Kein Löschen, kein Chat, keine Direktnachrichten, keine Meldungen, keine Verwaltung.**
- **Private Gruppen und Termine bleiben draußen**, auch wenn die Person sie sieht: Ihre Inhalte gehören auch den anderen dort. Damit niemand eine unvollständige Woche
  für vollständig hält, nennt `my_agenda` die Zahl der ausgelassenen Termine. **[N]**
- Änderungen mit Wirkung auf andere (`create_event`, `update_event`, `cancel_occurrence`, `publish_news`) gehen in zwei Schritten: Der erste Aufruf ändert nichts und liefert eine Vorschau
  („sagt den Termin für 14 Personen ab“) samt Bestätigungscode, erst der zweite mit dem Code führt aus. Das schützt vor Versehen, nicht vor einem
  Assistenten, der beide Aufrufe ungefragt macht; darum bleibt Schreiben eine eigene Freigabe.

## 6. MCP

- **Adresse:** `https://<app-host>/mcp`, Streamable HTTP ohne Sitzung, nur POST. Spezifikation 2026-07-28 und zusätzlich 2025-11-25, weil Claude laut Doku noch die
  ältere Anmeldung spricht. `Origin` wird geprüft (403), jede Antwort `no-store`.
- **Modul `personal_api`, standardmäßig aus.** Es deckt Keys und MCP ab; ein eigener Schalter darin lässt nur MCP zu- oder abschalten.
- **Freigabe in der Verwaltung**, je Recht eine Auswahl:

  | Recht | Vorgabe nach dem Einschalten | Beispiel |
  |---|---|---|
  | Lesen | Vereins-Admins | Vereins-Admins, Sportwart, Trainer:in |
  | Schreiben | niemand | Vereins-Admins, Sportwart |
  | Mitglieder und Teilnehmende | niemand | Vereins-Admins |
  | Neuigkeiten veröffentlichen | niemand | Vorstand |

- `tools/list` nennt nur, was die Person wirklich darf. Wer keine Freigabe hat, bekommt 403 mit einem Satz, an wen man sich wendet.

### Anmeldung des Assistenten

| Weg | Für | Ablauf |
|---|---|---|
| Persönlicher Key | Claude Code, eigene Programme | `Authorization: Bearer cfk_…` |
| OAuth | Claude im Browser und in der App | „Verbinden“ öffnet clubforge, die Person meldet sich an (höchstens 10 Minuten alt, § 9) und stimmt zu |

- clubforge ist selbst der Autorisierungsserver: Metadaten nach RFC 9728 und RFC 8414, Authorization Code mit PKCE (S256), `resource` nach RFC 8707,
  Zugangstoken 1 Stunde, Erneuerungstoken 90 Tage und je Nutzung neu. Ein zweites Mal benutztes Erneuerungstoken beendet die Verbindung.
  Ausnahme für eine verlorene Antwort oder zwei gleichzeitige Anfragen: Binnen 30 Sekunden gilt es noch einmal, solange vom Nachfolger (Zugang wie Erneuerung) nichts benutzt ist; der wird dabei ungültig.
- Der Assistent weist sich mit einem **Client ID Metadata Document** aus. Dynamische Registrierung gilt seit der Spezifikation 2026-07-28 als veraltet und kommt nicht.
  Das Dokument holt der Server mit dem SSRF-Schutz der Webhooks (`GuardedBackend`), ohne Weiterleitungen, höchstens 16 KB.
- **Erlaubte Assistenten** wählt der Admin als Liste von Hosts; vorgeschlagen ist nur Claude. So kann niemand mit einem fremden, ähnlich benannten Dienst Zustimmungen
  einsammeln. Rückleitungen auf das eigene Gerät (Claude Code) sind ein eigener Schalter. **[E]**
- Die **Zustimmungsseite** rendert die API: Name und Host des Assistenten, Rechte in Klartext, Hinweis aus § 7. Nicht einbettbar, ohne Vorauswahl bei Schreiben, Veröffentlichen und
  Mitglieder, Bestätigen erst nach einer Sekunde (wie `AskDialog`).
- **Ich › Zugriff für Programme** zeigt Verbindungen neben den Keys, mit letzter Nutzung und „Trennen“.

## 7. Datenschutz und Sicherheit

- **Weitergabe:** Was ein Assistent liest, verarbeitet sein Anbieter. Das steht auf der Zustimmungsseite und in der Verwaltung beim Einschalten. Deshalb ist
  „Mitglieder und Teilnehmende“ ein eigenes Recht ohne Vorgabe. `docs/betrieb/datenschutz.md` bekommt einen Textvorschlag für die Datenschutzerklärung; ob der Verein
  einen Vertrag mit dem Anbieter braucht, klärt er selbst.
- **Eingeschleuste Anweisungen:** Ein Termintext kann Sätze enthalten, die den Assistenten steuern sollen. Texte von Mitgliedern kommen deshalb in eigenen Feldern, als
  Inhalt gekennzeichnet. Verhindern lässt sich das nicht ganz; es begrenzt sich dadurch, dass Schreiben getrennt freigegeben ist, es kein Löschen gibt und ein
  Assistent mit Schreibrecht nur tut, was die Person darf.
- **Protokoll:** Änderungen im Audit-Log, Lesen nur als Zähler und Zeitpunkt je Key. Eigene Tabellen kommen in `lifecycle.OWN_ROWS` und in den Datenexport (ohne Hash).

## 8. Umsetzung

| Paket | Inhalt | Braucht |
|---|---|---|
| Z0 | `access_grant`, `cf_may_use`, Auswahl in der Verwaltung | – |
| Z1 | Plugins: Freigabe, `visible_to` auf dem Server | Z0 |
| K1 | Funktionstabelle, REST unter `/api/v1/personal` (Lesen) | Z0 |
| K2 | Keys, Seite unter „Ich“, Verwaltung | Z0 |
| K3 | Schreiben mit Vorschau | K1 |
| M1 | MCP-Transport mit Keys | K1, K2 |
| M2 | OAuth, Zustimmungsseite, erlaubte Assistenten | M1 |
| D | Doku für Vereine und Mitglieder, E2E, Sicherheitsprüfung | alle |

Z1, K1 und K2 laufen nach Z0 nebeneinander, dazu unabhängig der zweite Teil der Plugins (Stellen in der App, `act`, Dienste, Statistik).
Alles baut auf 0.8 auf, ohne Bruch: Alte Apps kennen die neuen Seiten nur nicht.

**Tests, die nicht fehlen dürfen:** Rolle entzogen → nächste Anfrage abgelehnt (Plugin, Key, MCP); Key an jedem anderen Endpunkt 401 (alle Routen, aus der OpenAPI erzeugt);
private Gruppe in keiner Funktion; Token für eine andere `resource` abgelehnt; Rückleitung und Client-Dokument mit fremdem Host; Verbindung mit echtem Claude
gegen eine Testinstanz.

## 9. Entschieden am 2026-12-24

1. Neuigkeiten veröffentlichen: ja, als eigenes Recht, das der Verein einschaltet; Vorgabe niemand. **[N]**
2. Termine aus privaten Gruppen: nein, `my_agenda` nennt nur ihre Zahl. **[N]**
3. Vorgeschlagener Assistent: nur Claude, weitere trägt der Verein ein. **[N]**

Bei der Umsetzung von M2 entschieden:

4. **Zustimmen verlangt eine frische Anmeldung**, wie ein neuer Key: höchstens 10 Minuten alt, geprüft auf dem Server beim Öffnen und beim Zustimmen. Eine Verbindung ist genauso
   dauerhaft wie ein Key, sonst ließe sich dessen Hürde umgehen. Die Anfrage überlebt die Anmeldung und wird danach von vorn geprüft. Mail und Glocke kommen trotzdem bei jeder
   neuen Verbindung.
5. **`claude.ai` steht in der Liste, sobald das Modul an ist, und lässt sich entfernen.** Programme auf dem eigenen Gerät sind am Anfang aus. Kein weiterer Host wird vorgeschlagen.
6. **Einen Host entfernen oder „eigenes Gerät“ ausschalten beendet die betroffenen Verbindungen endgültig.** Die Verwaltung nennt vorher ihre Zahl, das Audit-Log hält sie fest.
   Modul und MCP-Schalter pausieren nur.
7. Die Adressen sind `/api/v1/oauth/authorize` und `/api/v1/oauth/token`: Ältere Service Worker lassen nur `/api/` durch. Zugangstoken gelten nur an `/mcp`. Bei Rückleitungen auf
   das eigene Gerät (`http` mit `localhost`, `127.0.0.1` oder `[::1]`) ist nur der Port frei, sonst zählt jedes Zeichen.
