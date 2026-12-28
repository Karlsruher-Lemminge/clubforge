# Verknüpfte Sammlungen und Plugins für eine private Gruppe

Stand: Entwurf für das Plugin „Helferplan“ einer Gruppe. Allgemein gehalten, damit andere Pläne es mitnutzen.

## 1. Freigabe für genau eine private Gruppe

- Ein Plugin verlangt es im Manifest (`private_group: true`). Ohne die Angabe bleibt jede private Gruppe tabu.
- Ein Vereins-Admin wählt bei der Freigabe genau eine Gruppe (`plugin.private_group`), Audit `plugin.private_group`.
- Dann nutzen das Plugin nur Mitglieder dieser Gruppe. Vereins-Admins ohne Mitgliedschaft verwalten es, sehen aber keine Inhalte.
- Gilt für Datensätze an dieser Gruppe (`owner: "rudel"`) und für ihre verknüpften Termine, für nichts sonst: Dienst, Webhooks,
  Statistik und Chat sehen private Gruppen weiterhin nicht. Ein Plugin mit Dienst kann `private_group` nicht verlangen.
- Archiviert oder abgewählt: Das Plugin ist für alle zu, die Daten bleiben.

## 2. Veranstaltung und Termin

- `link: {kind: "event", …}` an einer Sammlung mit `owner: "rudel"` ordnet Felder zu: Titel, Ort, Beginn, Ende, Mindestzahl.
- Steht der Tag fest, legt der Server in derselben Transaktion einen Termin der Gruppe an und hält ihn aktuell. Ohne Tag gibt es
  keinen Termin; wird der Tag wieder offen, wird ein vorhandener Termin abgesagt, nicht gelöscht.
- Beginn und Ende: Datum, freiwillig mit Uhrzeit, Ende auch an einem späteren Tag. Ohne Uhrzeit ist der Termin ganztägig.
  Beides ist jederzeit änderbar; Änderungen laufen über `events.apply_fields`, damit Benachrichtigungen und Regeln gleich bleiben.
- Wer die Veranstaltung schreibt, muss in der Gruppe Termine anlegen dürfen (`events.can_create`).
- Wird der Termin in der App geändert (Zeit, Ort, Absage), zieht der Plan nach. Zuletzt Geändertes gilt.

## 3. Eintragen und Zusage

- `link: {kind: "commitment", …}` verbindet einen Datensatz je Person und Veranstaltung mit ihrer Zusage.
- Eintragen setzt „Dabei“, Austragen „Nicht dabei“, beides über `commitment_set`. Vor dem Termin mit Datum eingetragen: Die Zusage
  entsteht mit dem Termin.
- Zusage oder Absage in der App: Der Consumer trägt mit der Vorgaberolle ein oder aus. Eine schon gewählte Rolle bleibt.
- Wer eine Eintragung liest, sieht den Namen, denn dieselben Personen sehen ihn in der Teilnehmerliste des Termins.
- Verlässt jemand die Gruppe, verschwinden die Eintragungen zu künftigen Veranstaltungen.

## 4. Regeln des Helferplans

- Rollen: Hauptverantwortlich (intern höchstens 1, öffentlich höchstens 2), Helfer, Lehrling. Alle zählen zur Mindestzahl. „Startet selbst“ ist ein Zusatz und
  zählt mit.
- Mindestens 2 bei internen, 4 bei öffentlichen Veranstaltungen, je Veranstaltung änderbar. Jede braucht eine
  hauptverantwortliche Person; fehlt sie, steht das als eigener Hinweis da.
- Austragen bis 14 Tage vorher, danach nur durch einen Admin der Gruppe. Der Server setzt das durch, auch für die Absage in der App.
- Erinnerung 6 und 2 Wochen vorher an die ganze Gruppe, solange etwas fehlt; je Veranstaltung und Zeitpunkt einmal.
- Jahr: Plan je Kalenderjahr, „Aus dem Vorjahr übernehmen“ kopiert Name, Ort, Art und Mindestzahl mit offenem Tag.
