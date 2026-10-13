# Lemmingbau


Sie organisiert:

- Rudel (Gruppen)
- Termine und Serien mit Zusagen und Warteliste
- Mitfahrgelegenheiten
- Unterhaltungen
- Umfragen
- Neuigkeiten
- eine Volltextsuche

Die Mitgliederdaten kommen aus easyVerein.

Lemmingbau ist die **Instanz der Lemminge** auf Basis des geplanten Open-Source-Projekts **clubforge** (Arbeitstitel, AGPL-3.0). clubforge wird eine generische Vereins-App: eine gemeinsame App für alle Vereine, Konfiguration pro Server, Deutsch und Englisch, Erweiterungen. Siehe [`docs/SPEC-plattform.md`](docs/SPEC-plattform.md).

> Status: **Planung**. Spezifikation und Mockup liegen vor, Code gibt es noch nicht.

## Dokumente

| Dokument | Inhalt |
|---|---|
| [`docs/SPEC.md`](docs/SPEC.md) | Vollständige Spezifikation: Funktionen (User Stories mit Akzeptanzkriterien), Rechte- und Benachrichtigungs-Matrix, Datenmodell, API, Integrationen, Datenschutz, Betrieb. Beschreibt die Architektur-Variante A (REST + PWA) |
| [`docs/SPEC-v2-architektur.md`](docs/SPEC-v2-architektur.md) | Zielarchitektur Variante B: local-first mit PowerSync, Expo-Apps für iOS, Android und Web, Outbox, RLS, Suche mit pg_search und pgvector, Zitadel-Provisionierung, PITR, OpenTelemetry |
| [`docs/UMSETZUNG-B.md`](docs/UMSETZUNG-B.md) | Umsetzungsplan Variante B: Vorbereitung (Store-Konten, Geräte), Definition of Done, Spike mit Aufgaben und Go/No-go-Messprotokoll, Reihenfolge der Phasen 1–4, Risiken |
| [`docs/SPEC-plattform.md`](docs/SPEC-plattform.md) | Open-Source-Plattform clubforge: Produkt und Instanz, Konfiguration, de/en, Erweiterungen in sechs Stufen, Vereinswahl in der gemeinsamen App, Push-Gateway, Kosten für den Verein, Namensvorschläge |
| **Mockup** | <https://claude.ai/artifact/28gh3tr1qv4h3KuCK1R7nT>: klickbares Design-Mockup mit 13 Bildschirmen; die Quelldateien liegen in [`docs/mockup/project/`](docs/mockup/project/) |
| [`docs/assets/`](docs/assets/) | Vereinslogo (Signet als PNG, Wortmarke als SVG in Weiß und Navy) |

## Verwandte Repositories

