"""Plugin-System (ADR 0004): Verträge, auf denen Registrierung, Auslieferung und Brücke aufsetzen.

Ohne Datenbank und ohne Konfiguration kommen aus, damit auch Werkzeuge außerhalb des Servers sie nutzen können:
`scopes` (Rechte und Ereignisse), `manifest` (Plugin-Manifest), `record_schema` (Schema der
Sammlungen), `headers` (Kopfzeilen der Pakete). „Manifest“ allein heißt im Server sonst das Instanz-Manifest
(`clubforge.manifest`).

Mit Datenbank arbeiten `registry` (lesen), `admin` (Verwaltung), `api` (App) und `jobs` (Worker)."""
