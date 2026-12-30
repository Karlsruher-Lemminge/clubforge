# clubforge – Spezifikation

clubforge ist eine Vereins-App. Die Spezifikation entstand für einen Sportverein, der damit eine gekaufte App ersetzt;
Verein, Personen und Orte in den Beispielen sind erfunden.

Sie organisiert:

- Rudel (Gruppen)
- Termine und Serien mit Zusagen und Warteliste
- Mitfahrgelegenheiten
- Unterhaltungen
- Umfragen
- Neuigkeiten
- eine Volltextsuche

Die Mitgliederdaten kommen aus easyVerein, einer CSV-Datei oder einem eigenen Dienst.

Jeder Verein betreibt eine eigene **Instanz** von clubforge. clubforge selbst ist ein Open-Source-Projekt (Arbeitstitel, AGPL-3.0) und wird eine generische Vereins-App: eine gemeinsame App für alle Vereine, Konfiguration pro Server, Deutsch und Englisch, Erweiterungen. Siehe [`docs/SPEC-plattform.md`](docs/SPEC-plattform.md).

> Status: **in Umsetzung** im Repo `clubforge`, Stand 0.9.1 (2026-12-29). Phase 2 und 3 sind im Web weitgehend
> umgesetzt, nativer Push ist gebaut; was seit 0.2.3 dazukam, steht im [CHANGELOG](../../CHANGELOG.md). Offene Punkte (Stand 0.2.3 mit
> Nachtrag): [`docs/UMSETZUNG-B.md`](docs/UMSETZUNG-B.md) § 5 und § 6.

## Dokumente

| Dokument | Inhalt |
|---|---|
| [`docs/SPEC.md`](docs/SPEC.md) | Vollständige Spezifikation: Funktionen (User Stories mit Akzeptanzkriterien), Rechte- und Benachrichtigungs-Matrix, Datenmodell, API, Integrationen, Datenschutz, Betrieb. Beschreibt die Architektur-Variante A (REST + PWA) |
| [`docs/SPEC-v2-architektur.md`](docs/SPEC-v2-architektur.md) | Zielarchitektur Variante B: local-first mit PowerSync, Expo-Apps für iOS, Android und Web, Outbox, RLS, Suche mit pg_search und pgvector, Zitadel-Provisionierung, PITR, OpenTelemetry |
| [`docs/UMSETZUNG-B.md`](docs/UMSETZUNG-B.md) | Umsetzungsplan Variante B: Vorbereitung (Store-Konten, Geräte), Definition of Done, Spike mit Aufgaben und Go/No-go-Messprotokoll, Reihenfolge der Phasen 1–4, Risiken |
| [`docs/SPEC-plattform.md`](docs/SPEC-plattform.md) | Open-Source-Plattform clubforge: Produkt und Instanz, Konfiguration, de/en, Erweiterungen (Konfiguration, Module, Plugins), Vereinswahl in der gemeinsamen App, Push-Gateway, Kosten für den Verein, Namensvorschläge |
| [`docs/SPEC-desktop.md`](docs/SPEC-desktop.md) | Desktop-App für macOS und Windows (Tauri-Hülle um den Web-Export) und Push-Gateway mit WebSocket-Zustellung für die Desktop-App |
| [`docs/SPEC-anmeldung.md`](docs/SPEC-anmeldung.md) | Anmeldung ohne Passwort: Anmeldewege, Link per Mail, Login-Vermittlung, zweiter Schritt; ersetzt SPEC.md § 8.1 |
| [`docs/SPEC-darstellung.md`](docs/SPEC-darstellung.md) | Darstellung: Aufbau „Startblock“, Vereinsmarke mit Schriftpaar und Farbschema, „Gut lesbar“ als persönliche Einstellung |
| [`docs/SPEC-sportdateien.md`](docs/SPEC-sportdateien.md) | Entwurf: Strecken aus FIT und TCX, Download in mehreren Formaten, Trainingseinheiten mit Export und Import |
| [`docs/SPEC-verknuepfte-sammlungen.md`](docs/SPEC-verknuepfte-sammlungen.md) | Plugins für eine private Gruppe, Sammlungen mit Termin und Zusage verknüpft |
| [`docs/mockup/project/`](docs/mockup/project/) | Quelldateien des Design-Mockups mit 13 Bildschirmen |
