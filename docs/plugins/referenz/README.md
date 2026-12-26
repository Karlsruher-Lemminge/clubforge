# Referenz

Zum Nachschlagen. Die Tabellen entstehen aus dem Code von clubforge und passen deshalb zur selben Fassung wie diese Dokumentation. Wie die Teile
zusammenhängen, steht in den [Konzepten](../konzepte.md).

| Seite | Inhalt |
|---|---|
| [Manifest](manifest.md) | jedes Feld von `clubforge-plugin.json`, Regeln zwischen Feldern, Aufbau des ZIP |
| [Rechte](rechte.md) | was jedes Recht erlaubt und was es voraussetzt |
| [Stellen und Blöcke](stellen-und-bloecke.md) | wo etwas erscheint, Formulare und Tabellen, Karten des Dienstes |
| [Brücke](bruecke.md) | jede Methode für deine Seiten mit Parametern, Ergebnis, Fehlern und Beispiel |
| [Sammlungen](sammlungen.md) | Schema, Besitzer, Lese- und Schreibkreise |
| [Öffentliche Formulare](oeffentlich.md) | Formulare für Leute ohne Konto: Weg, Regeln, Grenzen |
| [Dienst](dienst.md) | REST-API für deinen Server, Token prüfen |
| [Webhooks](webhooks.md) | Ereignisse, Inhalt, Signatur, Wiederholung |
| [Fehlercodes](fehlercodes.md) | alle Codes von Brücke, REST-API und Verwaltung |
| [Grenzwerte](grenzwerte.md) | Größen, Mengen, Fristen |

## Maschinenlesbar

| Datei | Inhalt |
|---|---|
| [`manifest.v1.json`](../schema/manifest.v1.json) | JSON-Schema des Manifests, auch für die Hilfe im Editor |
| [`scopes.v1.json`](../schema/scopes.v1.json) | Rechte mit Beschreibung auf Deutsch und Englisch, dazu die Ereignisse |
| [`referenz.v1.json`](../schema/referenz.v1.json) | Stellen, Webhooks, Endpunkte, Fehlercodes, Grenzwerte |
| [`bridge.v1.json`](../sdk/bridge.v1.json) | Methoden der Brücke mit Schema für Parameter und Ergebnis |

Das JSON-Schema prüft Felder und Grenzen, aber nicht die [Regeln zwischen Feldern](manifest.md#regeln-zwischen-feldern). Verlass dich auf
`python3 scripts/plugin.py check`.
