# Assistenten im Verein verwalten

Für Vereins-Admins. Du entscheidest, ob Assistenten zugelassen sind, wer sie nutzen darf und welche Anbieter infrage kommen.

## Einschalten in fünf Schritten

1. **Verstehen, was hinausgeht.** Lies [Sicherheit und Datenschutz](sicherheit.md). Der Verein sollte wissen, dass der Anbieter eines
   Assistenten verarbeitet, was dieser liest, auch Namen anderer, wenn du das Recht dafür freigibst.
2. **Modul einschalten:** **Verwaltung › Module › Zugriff für Programme**.
3. **Rechte freigeben:** **Verwaltung › Zugriff für Programme**. Am Anfang dürfen nur Vereins-Admins lesen, sonst niemand etwas.
4. **Anbieter prüfen:** Unter **Zugelassene Assistenten** steht am Anfang nur `claude.ai`.
5. **Selbst ausprobieren:** [Einrichten](einrichten.md).

## Rechte

<!-- erzeugt: rechte-persoenlich -->

| Recht | Name in der App | Funktionen |
|---|---|---|
| `read` | Lesen | `my_agenda`, `list_events`, `get_event`, `list_groups`, `list_news`, `get_news` |
| `write` | Schreiben | `respond_to_event`, `create_event`, `update_event`, `cancel_occurrence`, `create_news_draft` |
| `people` | Mitglieder und Teilnehmende | `list_participants`, `search_members` |
| `publish` | Neuigkeiten veröffentlichen | `publish_news` |

<!-- Ende erzeugt -->

Für jedes Recht wählst du, wer es nutzen darf: alle, Vereins-Admins, bestimmte Vereinsrollen, Gruppen oder einzelne Personen. Keine
Auswahl heißt niemand, auch kein Vereins-Admin.

- Ein Recht freizugeben gibt noch niemandem Zugriff. Jede Person legt selbst einen Key an oder verbindet einen Assistenten und wählt dabei
  aus.
- Das Recht **Schreiben** erweitert nichts: Wer in der App keine Termine anlegen darf, kann es auch über einen Assistenten nicht.
- Nimmst du ein Recht zurück, wirkt das ab der nächsten Anfrage. Keys und Verbindungen bleiben bestehen, können dann aber weniger.

**Empfehlung für den Anfang:** Lesen für alle, die es wollen. Schreiben für wenige, die Termine pflegen. **Mitglieder und Teilnehmende** nur,
wenn es einen Grund gibt, denn dabei gehen Namen anderer an den Anbieter.

## Welche Assistenten dürfen sich verbinden?

**Zugelassene Assistenten** gilt für die Anmeldeseite. Eingetragen wird der Name des Servers, etwa `claude.ai`, ohne `https://` und Pfad.

- Versucht jemand einen anderen, steht auf der Seite „Assistent nicht zugelassen“ und darunter sein Server. Diesen Namen kannst du
  eintragen, wenn du dem Anbieter vertraust.
- **Entfernen beendet** alle Verbindungen dieses Anbieters. Die Seite nennt vorher ihre Zahl. Lässt du ihn später wieder zu, müssen sich
  alle neu verbinden.
- Die Liste gilt nicht für Keys: Einen Key kann ein Mitglied in jedes Programm eintragen.

**Programme auf dem eigenen Gerät zulassen** ist ein eigener Schalter und am Anfang aus. Er betrifft Programme wie Claude Code. Auf einem
Gerät kann sich jedes Programm unter diesem Namen melden; die Zustimmungsseite warnt davor. Ausschalten beendet auch diese Verbindungen.

## Alles anhalten

| Schalter | Wirkung |
|---|---|
| **Assistenten dürfen sich verbinden (MCP)** aus | Assistenten kommen nicht mehr hinein, auch nicht mit Key. Verbindungen ruhen. Keys gelten weiter für eigene Programme |
| Modul **Zugriff für Programme** aus | Keys und Verbindungen ruhen alle, auch der Zugriff von [Apps](../betrieb/apps.md#apps-die-für-mitglieder-handeln) im Namen von Mitgliedern. Eigene Keys und Verbindungen beenden Mitglieder weiter unter „Ich“ |

Beides beendet nichts endgültig. Nach dem Einschalten geht es weiter, solange Keys und Verbindungen nicht abgelaufen sind.

## Einzelne beenden

Auf derselben Seite stehen **Schlüssel der Mitglieder** (die Keys) und **Verbindungen der Mitglieder**. **Widerrufen** und **Trennen** wirken sofort und
endgültig. Dasselbe geschieht mit **Alle Sitzungen beenden** bei einem Mitglied, beim Austritt, bei der App-Sperre und beim Löschen des
App-Kontos. Mach das zuerst, wenn ein Gerät oder ein Key verloren ging.

Den Key selbst siehst du nie, nur seinen Namen, die Person und die letzte Benutzung, bei Verbindungen dazu den Server des Anbieters.

## Nachsehen, was geschehen ist

**Verwaltung › Protokoll** enthält neue und beendete Keys und Verbindungen, Änderungen an der Freigabe und **jede Änderung** durch ein Programm oder einen
Assistenten, mit seinem Namen. Was nur gelesen wurde, steht dort nicht; auf dieser Seite siehst du, wann ein Zugang zuletzt benutzt wurde.

## Voraussetzungen des Servers

Für die Anmeldeseite muss

- der Anbieter den Verein aus dem Internet erreichen, bei Claude auf Port 443, und
- der Server von clubforge die Angaben des Assistenten abrufen können, also ausgehend `https`.

In einem abgeschotteten Netz bleibt der Weg mit Key für Programme, die selbst in diesem Netz laufen.
