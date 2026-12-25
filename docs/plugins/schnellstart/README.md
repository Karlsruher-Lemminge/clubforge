# Schnellstart

Drei Wege vom leeren Ordner zum laufenden Plugin im eigenen Testverein. Jeder dauert unter 30 Minuten.

| Weg | Ergebnis | Vorkenntnisse |
|---|---|---|
| [Formular](formular.md) | Mitglieder antworten, ein Team wertet aus | JSON-Dateien bearbeiten |
| [Web-App](web-app.md) | eigene Seite mit gemeinsamer Liste | etwas HTML und JavaScript |
| [Dienst](dienst.md) | Karte auf der Startseite, eigener Server, Ereignisse | dazu Python und die Kommandozeile |

Fang mit dem Formular an, wenn du unsicher bist.

## Was du für alle Wege brauchst

- **Einen Testverein**, also ein clubforge, in dem du **Vereins-Admin** bist, auf dem Stand dieses Repos. Noch keiner da? Den startest du mit Docker auf
  deinem Rechner, siehe [README des Projekts](../../../README.md). Probiere Plugins nicht zuerst im echten Verein aus.
- **Einen Browser.** Seiten von Plugins öffnen sich heute nur im Browser, nicht in der Handy- und Desktop-App.
- **Dieses Repo** auf deinem Rechner und **Python 3.9** oder neuer (für den Dienst 3.10).
- Ein **zweites Konto** ohne Admin-Rechte, damit du siehst, was Mitglieder sehen.

## Einmal vorbereiten: Integrationen einschalten

1. Melde dich als Vereins-Admin im Browser an und öffne **Verwaltung › Module**. **Verwaltung** steht am großen Bildschirm in der Seitenleiste, am Handy unter **Verein**.
2. Schalte **Integrationen** ein.

**Erwartet:** Unter **Verwaltung** gibt es jetzt den Punkt **Plugins**.
