# clubforge – Spezifikation


Sie organisiert:

- Rudel (Gruppen)
- Termine und Serien mit Zusagen und Warteliste
- Mitfahrgelegenheiten
- Unterhaltungen
- Umfragen
- Neuigkeiten
- eine Volltextsuche

Die Mitgliederdaten kommen aus easyVerein.

Die Lemminge betreiben eine eigene **Instanz** von clubforge. clubforge selbst ist ein Open-Source-Projekt (Arbeitstitel, AGPL-3.0) und wird eine generische Vereins-App: eine gemeinsame App für alle Vereine, Konfiguration pro Server, Deutsch und Englisch, Erweiterungen. Siehe [`docs/SPEC-plattform.md`](docs/SPEC-plattform.md).

> Status: **in Umsetzung** im Repo `clubforge`, Version 0.2.3 (2026-10-23). Phase 2 und 3 sind im Web weitgehend
> umgesetzt; es fehlen vor allem Store-Builds und nativer Push, der Pilot steht aus. Was offen ist:
> [`docs/UMSETZUNG-B.md`](docs/UMSETZUNG-B.md) § 5 und § 6.

## Dokumente

| Dokument | Inhalt |
|---|---|
| [`docs/SPEC.md`](docs/SPEC.md) | Vollständige Spezifikation: Funktionen (User Stories mit Akzeptanzkriterien), Rechte- und Benachrichtigungs-Matrix, Datenmodell, API, Integrationen, Datenschutz, Betrieb. Beschreibt die Architektur-Variante A (REST + PWA) |
| [`docs/SPEC-v2-architektur.md`](docs/SPEC-v2-architektur.md) | Zielarchitektur Variante B: local-first mit PowerSync, Expo-Apps für iOS, Android und Web, Outbox, RLS, Suche mit pg_search und pgvector, Zitadel-Provisionierung, PITR, OpenTelemetry |
| [`docs/UMSETZUNG-B.md`](docs/UMSETZUNG-B.md) | Umsetzungsplan Variante B: Vorbereitung (Store-Konten, Geräte), Definition of Done, Spike mit Aufgaben und Go/No-go-Messprotokoll, Reihenfolge der Phasen 1–4, Risiken |
| [`docs/SPEC-plattform.md`](docs/SPEC-plattform.md) | Open-Source-Plattform clubforge: Produkt und Instanz, Konfiguration, de/en, Erweiterungen in sechs Stufen, Vereinswahl in der gemeinsamen App, Push-Gateway, Kosten für den Verein, Namensvorschläge |
| [`docs/SPEC-desktop.md`](docs/SPEC-desktop.md) | Desktop-App für macOS und Windows (Tauri-Hülle um den Web-Export) und Push-Gateway mit WebSocket-Zustellung für die Desktop-App |
| [`docs/SPEC-darstellung.md`](docs/SPEC-darstellung.md) | Darstellung: Aufbau „Startblock“, Vereinsmarke mit Schriftpaar und Farbschema, „Gut lesbar“ als persönliche Einstellung |
| [`docs/SPEC-sportdateien.md`](docs/SPEC-sportdateien.md) | Entwurf: Strecken aus FIT und TCX, Download in mehreren Formaten, Trainingseinheiten mit Export und Import |
| **Mockup** | <https://claude.ai/artifact/28gh3tr1qv4h3KuCK1R7nT>: klickbares Design-Mockup mit 13 Bildschirmen; die Quelldateien liegen in [`docs/mockup/project/`](docs/mockup/project/) |
| [`docs/assets/`](docs/assets/) | Vereinslogo (Signet als PNG, Wortmarke als SVG in Weiß und Navy) |

## Verwandte Repositories

