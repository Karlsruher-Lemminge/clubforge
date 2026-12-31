# Schnittstellen von clubforge

Programme, Skripte, Assistenten und Dienste können mit einem Verein auf clubforge arbeiten. Dafür gibt es sechs Wege. Diese
Seite hilft bei der Wahl, die übrigen beschreiben jeden Weg mit echten Beispielen.

## Welcher Weg passt?

| Du willst … | Weg | Handelt als | Zugang |
|---|---|---|---|
| deine eigenen Termine in ein Skript holen, zu- oder absagen, Termine per Programm anlegen | [Persönliche API](persoenlich.md) | du selbst | Key `cfk_…` |
| einen Assistenten wie Claude mit dem Verein sprechen lassen | [MCP-Server](../mcp/README.md) | du selbst | Anmeldeseite oder Key |
| ein Werkzeug des Vereins anbinden, das niemandem persönlich gehört (Hallenplan, Kasse, Anzeige im Vereinsheim) | [Integrations-API](integration.md) | Dienstkonto | Token `cfi_…` |
| sofort erfahren, wenn sich etwas ändert | [Webhooks](webhooks.md) | Dienstkonto | Geheimnis `whsec_…` |
| Mitglieder in einer eigenen App mit dem Vereinskonto anmelden, auf Wunsch mit Zugriff in ihrem Namen | [App](../apps/README.md) | die angemeldete Person | Client-ID und Geheimnis `cfs_…` |
| eigene Seiten, Formulare oder Daten in der App zeigen | [Plugin](../plugins/README.md), auf Wunsch mit eigenem Dienst | Plugin | Manifest, für den Dienst Token und Geheimnis |

Kurz gefragt:

1. **Geht es um dich oder um den Verein?** Um dich: persönliche API oder MCP. Um den Verein: Dienstkonto oder Plugin.
2. **Programm oder Sprachmodell?** Ein Programm nimmt die persönliche API, ein Assistent den MCP-Server. Die Funktionen
   und Rechte sind dieselben.
3. **Reicht eine Karte in der App?** Dann genügt ein Dienstkonto mit [Anzeige-Bausteinen](integration.md#anzeige-bausteine).
   Eigene Seiten, Formulare und Rollen gibt es nur mit einem Plugin.
4. **Fragen oder benachrichtigt werden?** Webhooks melden Änderungen, enthalten aber nur IDs. Einzelheiten holst du über die
   Integrations-API.

Alle Wege sind am Anfang **ausgeschaltet**. Vereins-Admins schalten sie unter **Verwaltung › Module** ein: **Zugriff für
Programme** für persönliche API und MCP, **Integrationen** für Dienstkonten, Webhooks und Plugins, **Apps** für die Anmeldung bei
eigenen Apps.

## Adressen

`https://verein.example.org` steht in allen Beispielen für die Adresse deines Vereins, also die der Web-App.

| Weg | Adresse | Maschinenlesbare Beschreibung |
|---|---|---|
| Persönliche API | `/api/v1/personal/<Funktion>` | `/api/openapi.json`, dort alles unter `/api/v1/personal/` |
| Integrations-API | `/api/v1/integration/…` | `/api/v1/integration/openapi.json` |
| MCP | `/mcp` | `tools/list` am Server selbst |
| Anmeldung von Assistenten | `/api/v1/oauth/…` | `/.well-known/oauth-protected-resource/mcp`, `/.well-known/oauth-authorization-server` |
| Anmeldung bei eigenen Apps | `/api/v1/oidc/…` | `/api/v1/oidc/.well-known/openid-configuration` |

Die OpenAPI-Beschreibungen brauchen keinen Zugang. Lade sie herunter und öffne sie in einem Programm, das OpenAPI kennt. Die der Integrations-API gibt es auch, wenn das Modul aus ist, die
Aufrufe selbst dann nicht.

## Nicht für dich gedacht: die interne API

In `/api/openapi.json` stehen auch alle Endpunkte, die die App selbst benutzt: `/api/v1/commands/…`, `/api/v1/me/…`,
`/api/v1/admin/…` und andere. Sie nehmen nur die Anmeldung der App an, weder `cfk_…` noch `cfi_…`, und **können sich mit
jeder Version ändern**. Baue nichts darauf. Fehlt dir etwas in den Schnittstellen oben, beschreibe den Bedarf in einem Issue.

## Weiterlesen

- [Anmeldung und Rechte](anmeldung.md): Keys, Token und Dienstkonten anlegen, was sie dürfen und wann sie enden
- [Gemeinsame Regeln](regeln.md): Fehler, Zeiten, IDs, Grenzen, Wiederholungen, was sich ändern darf
- [Persönliche API](persoenlich.md): jede Funktion mit Eingaben, Antwort und Fehlern
- [Integrations-API](integration.md): jeder Endpunkt, Erweiterungsdaten und Anzeige-Bausteine
- [Webhooks](webhooks.md): Katalog, Signatur prüfen, Wiederholung
- [MCP-Server](../mcp/README.md): für Mitglieder, Vereins-Admins und Entwickelnde
- [Eigene Apps](../apps/README.md): Anmeldung mit dem Vereinskonto über OpenID Connect

## Beispielprogramme

Klein, vollständig und ohne fremde Pakete. Die Python-Programme laufen in den Tests von clubforge gegen einen Testverein mit.

| Programm | Zeigt |
|---|---|
| [`naechste_termine.py`](beispiele/naechste_termine.py), [`naechste-termine.mjs`](beispiele/naechste-termine.mjs) | Lesen mit einem Key |
| [`wettkampf_abgleich.py`](beispiele/wettkampf_abgleich.py), [`trainingsplan_uebertragen.py`](beispiele/trainingsplan_uebertragen.py) | Eigene Termine eines Dienstkontos pflegen |
| [`termin_anlegen.py`](beispiele/termin_anlegen.py) | Ändern in zwei Schritten: Vorschau, dann bestätigen |
| [`webhook_empfaenger.py`](beispiele/webhook_empfaenger.py), [`webhook-empfaenger.mjs`](beispiele/webhook-empfaenger.mjs) | Webhooks annehmen, Signatur prüfen, Doppelte erkennen |
| [`mcp_aufruf.py`](beispiele/mcp_aufruf.py) | Den MCP-Server ohne Bibliothek ansprechen |
| [`hallenbelegung.py`](../beispiele/hallenbelegung.py) | Dienstkonto: Karte auf der Startseite und Knopf |

Die Beispielantworten auf diesen Seiten sind Aufnahmen echter Aufrufe in einem erfundenen Verein. Als JSON liegen sie unter
[`aufnahmen/`](aufnahmen), gut geeignet, um ein eigenes Programm ohne Verein zu testen.
