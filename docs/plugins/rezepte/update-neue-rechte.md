# Update mit neuen Rechten

**Ergebnis:** Eine neue Fassung verlangt mehr als die alte. Bis ein Vereins-Admin zustimmt, läuft die alte ungestört weiter.

Fassung 1.0.0, `clubforge-plugin.json`:

```json 1/clubforge-plugin.json
{
  "manifest": 1,
  "id": "wochenbericht",
  "version": "1.0.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Wochenbericht" },
  "description": { "de": "Fasst die Woche in einer Karte zusammen." },
  "publisher": { "name": "Beispielverein" },
  "scopes": ["events:read"],
  "service": { "mode": "external" }
}
```

Fassung 1.1.0 möchte zusätzlich Mitteilungen senden:

```json 2/clubforge-plugin.json
{
  "manifest": 1,
  "id": "wochenbericht",
  "version": "1.1.0",
  "min_clubforge": "0.8.2",
  "name": { "de": "Wochenbericht" },
  "description": { "de": "Fasst die Woche in einer Karte zusammen und sagt auf Wunsch Bescheid." },
  "publisher": { "name": "Beispielverein" },
  "scopes": ["events:read"],
  "optional_scopes": ["notify:send"],
  "service": { "mode": "external" }
}
```

## Ablauf

1. Erhöhe `version`. Dieselbe Nummer mit anderem Inhalt lehnt clubforge ab (`version_exists`).
2. Lade die neue Fassung unter **Verwaltung › Plugins** genauso hoch wie die erste.
3. Am Plugin steht **Freigabe nötig**. Darunter: „Fassung 1.1.0 wartet auf deine Freigabe“, „Bis dahin läuft 1.0.0 weiter. Neu ist:“ und die Liste.
4. **Freigeben und aktivieren** stellt um. **Nicht übernehmen** verwirft die neue Fassung.

Ohne Rückfrage sofort aktiv wird eine Fassung, die nichts ausweitet, etwa eine reine Fehlerbehebung in deinen Dateien. Was als Ausweitung zählt:
neue Rechte oder Ereignisse, ein größerer Kreis in `read` oder `write`, eine neue Sammlung, neue Hosts, ein neuer, verlegter oder entfernter Dienst, ein
anderer Name oder Herausgeber, die ersten eigenen Seiten, ein neues oder geändertes Werkzeug für Assistenten und einiges mehr. Alle Fälle:
[Fassungen und Updates](../konzepte.md#fassungen-und-updates).

## Was du beachten musst

- **`scopes` oder `optional_scopes`?** Unter `scopes` muss der Admin zustimmen, sonst bleibt es bei der alten Fassung. Unter
  `optional_scopes` darf er ablehnen. Dein Dienst muss dann damit leben: `GET /plugin` nennt unter `scopes`, was gilt; ein Aufruf ohne Recht
  antwortet mit `403 missing_scope`.
- **Dein Dienst bedient eine Weile beide Fassungen.** Du weißt nicht, wann der Verein zustimmt. `GET /plugin` nennt unter `version` die aktive.
- **Verlangt die neue Fassung mehr über die Person** (`identity:name`, `identity:roles`, `members:read`, `members:external_id`, `members:checks`), kann clubforge beim
  nächsten `identity.token` die Mitglieder erneut fragen.
- Zurück geht es mit **Zurück zu 1.0.0**. Darf die alte Fassung mehr als die aktive, wartet auch sie erst auf eine Freigabe.
