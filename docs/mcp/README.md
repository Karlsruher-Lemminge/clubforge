# MCP-Server: Assistenten für den Verein

Assistenten wie Claude können mit clubforge sprechen: „Wann ist diese Woche Training?“, „Sag für Dienstag zu“, „Sag den Lauftreff am
Samstag ab, der Weg ist gesperrt“. Dafür hat jede Instanz einen Server für das **Model Context Protocol** (MCP).

```text
https://verein.example.org/mcp
```

Der Assistent handelt **im Namen eines Mitglieds**. Er sieht und darf nie mehr als diese Person, und nie etwas aus privaten Bereichen.

## Das Wichtigste in Kürze

- **Am Anfang ist alles aus.** Vereins-Admins schalten das Modul **Zugriff für Programme** ein und legen fest, wer welche Rechte nutzen
  darf.
- **Zwei Wege zum Verbinden:** über die Anmeldeseite, ohne dass jemand etwas kopiert, oder mit einem persönlichen Key.
- **Vier Rechte:** Lesen, Schreiben, Mitglieder und Teilnehmende, Neuigkeiten veröffentlichen. Jede Person wählt selbst, wie viel davon
  ihr Assistent bekommt.
- **Was andere betrifft, kommt erst als Vorschau.** Ausgeführt wird es mit einem zweiten Aufruf.
- **Was der Assistent liest, verarbeitet sein Anbieter.** Das gehört vorher in die Köpfe aller, die ihn benutzen.

## Welche Seite brauchst du?

| Du bist … | Lies |
|---|---|
| Mitglied und willst deinen Assistenten verbinden | [Einrichten](einrichten.md) |
| Vereins-Admin und entscheidest, wer das darf | [Verwalten](verwalten.md) und [Sicherheit und Datenschutz](sicherheit.md) |
| neugierig, was der Assistent kann | [Werkzeuge](werkzeuge.md) |
| dabei, einen Client oder Assistenten anzubinden | [Protokoll](protokoll.md) |
| gerade vor einem Fehler | [Fehlersuche](fehlersuche.md) |

Für ein eigenes Programm ohne Sprachmodell ist die [persönliche API](../api/persoenlich.md) einfacher. Sie hat dieselben Funktionen und
Rechte.

## Was der Assistent nicht kann

Löschen, Chats lesen oder schreiben, Meldungen bearbeiten, den Verein verwalten, an private Gruppen oder einzelne Personen senden und
Neuigkeiten als „Wichtig“ kennzeichnen. Das gibt es dort nicht, auch nicht für Vereins-Admins.
