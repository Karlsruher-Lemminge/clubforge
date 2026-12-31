# clubforge – Spezifikation

> Vereins-App für einen Sportverein als Ersatz für eine gekaufte App. Verein, Personen und Orte in diesem Dokument sind erfunden
>
> Status: **Entwurf v0.9** · Stand: 2026-10-24 · Pflege: Datei `docs/spec/docs/SPEC.md`
>
> **Plattform/Open Source**: Der Verein betreibt eine eigene Instanz des Open-Source-Projekts **clubforge** (Arbeitstitel). Produkt vs. Instanz, Konfiguration, de/en, Erweiterungen, gemeinsame App und zentrale Dienste: [`docs/SPEC-plattform.md`](SPEC-plattform.md). Wo diese Spec „Rudel“, Vereinsfarben oder easyVerein nennt, ist das Instanz-Konfiguration bzw. ein Adapter.
>
> **Mockup**: Quelldateien in [`docs/mockup/`](mockup/)
>
> **Architektur-Variante B** (local-first, native Apps, Outbox …): [`docs/SPEC-v2-architektur.md`](SPEC-v2-architektur.md). Sie ersetzt nur §§ 7, 8, 11 und 12 dieser Spec und lässt die Fachlichkeit (§§ 1–6, 9, 10, 13) unverändert. Der Umstiegspfad „erst A, später B“ steht dort in § 13.

Diese Spezifikation ist die verbindliche Grundlage für die Entwicklung. Wer etwas ändert, ändert es per Pull Request an dieser Datei und vermerkt das im Änderungsprotokoll (§ 14). Anforderungen haben stabile IDs (`F-…` für funktionale, `NF-…` für nicht-funktionale Anforderungen). Commits, Tests und Issues verweisen auf diese IDs.

Die Wörter **MUSS**, **SOLL** und **KANN** werden wie in RFC 2119 verwendet.

---

## Inhalt

1. [Ziel, Abgrenzung, Glossar](#1-ziel-abgrenzung-glossar)
2. [Rollen und Personas](#2-rollen-und-personas)
3. [Funktionale Anforderungen](#3-funktionale-anforderungen)
4. [Rechte-Matrix](#4-rechte-matrix)
5. [Benachrichtigungs-Matrix](#5-benachrichtigungs-matrix)
6. [Datenmodell](#6-datenmodell)
7. [API](#7-api)
8. [Integrationen](#8-integrationen)
9. [Nicht-funktionale Anforderungen](#9-nicht-funktionale-anforderungen)
10. [Datenschutz](#10-datenschutz)
11. [Betrieb](#11-betrieb)
12. [Architektur, Stack und Konventionen](#12-architektur-stack-und-konventionen)
13. [Phasen, Pilot, offene Punkte](#13-phasen-pilot-offene-punkte)
14. [Änderungsprotokoll](#14-änderungsprotokoll)

---

## 1. Ziel, Abgrenzung, Glossar

### 1.1 Ausgangslage

Ausgangspunkt ist ein Sportverein mit 300–400 Mitgliedern in den Abteilungen **Triathlon**, **Radsport** und **Skilanglauf** (hier „Sportverein Beispiel“), der bisher eine gekaufte Vereins-App nutzt. Gründe für eine eigene:

- **Kosten**: Bezahlt wird pro aktivem Nutzer.
- **Funktionsumfang**: Rechte pro Bereich, Datenexporte und Volltextsuche gibt es nur in teuren Plänen oder gar nicht.
- **Doppelte Mitgliederpflege**: Die Mitglieder stehen in easyVerein und müssen per eigenem Abgleich in die App übertragen werden. Profiländerungen lassen sich dabei nicht übertragen.
- **Abhängigkeit**: Preise und Funktionsumfang legt der Anbieter fest.

### 1.2 Ziel

clubforge ist eine eigene, schlanke Web-App, die zuerst für das Smartphone gebaut ist. Sie läuft als installierbare **PWA** und wird später mit **Capacitor** auch als native iOS- und Android-App ausgeliefert. Sie deckt ab:

- **Rudel** (Gruppen), geordnet nach Abteilungen
- **Termine**, einzeln und als Serie, mit Zusagen, Warteliste und Verantwortlichen
- **Mitfahrgelegenheiten** zu Terminen
- **Unterhaltungen**: ein Kanal pro Rudel, Themen, Chats zu Termin und Fahrt, Direktnachrichten
- **Umfragen und Terminfindung**
- **Neuigkeiten** (Timeline)
- **Mitgliederverzeichnis** mit Freigabe pro Feld
- **Volltextsuche** über alles, was man sehen darf, tolerant gegenüber Tippfehlern
- **Benachrichtigungen** per Push, Mail, Mail-Zusammenfassung (Digest) und Glocke in der App
- **Kalender-Anbindung**: persönliches iCal-Abo und ein Vereinskalender in Google Workspace

easyVerein bleibt die **führende Quelle** dafür, wer Mitglied ist. Den Login übernimmt **Zitadel**.

### 1.3 Nicht im Umfang (v1)

- Beitragsverwaltung, Buchhaltung und Mitgliedsanträge: das bleibt in easyVerein.
- Mitfahrt-Gesuche („suche Platz“), Fahrten ohne Vereinstermin und Kostenteilung.
- Sprachnachrichten, Videos in der App aufnehmen und schneiden (vorhandene lassen sich im Chat anhängen, F-CHAT-03 AK7), Standort im Hintergrund oder als Verlauf (Live-Standort bei offener App: F-CHAT-10).
- Fragebögen mit Freitextfragen (es gibt nur Abstimmung und Terminfindung).
- Anwesenheitsstatistik je Person oder Rudel (die Anwesenheit selbst ist ein zuschaltbares Modul, F-RSVP-06).
- Zusagen für Kinder oder Familienmitglieder.
- Mehrere Vereine auf einer Installation: es gibt genau **einen** Verein.
- Migration der Daten aus der bisherigen App: zurückgestellt, über Export und API möglich (§ 13.4).
- Native Apps: kommen in Phase 5, die Architektur ist aber schon darauf vorbereitet.
- **Ende-zu-Ende-Verschlüsselung** von Unterhaltungen (Entscheidung 2026-10-12):
  - Die Zielgruppen von Kanälen, Themen und Event-Chats entstehen auf dem Server (Abgleich, Rudel-Beitritt, Zusagen).
  - Suche, Melden und Moderation, Erwähnungen, Push-Inhalte und die Verarbeitung von Anhängen brauchen den Klartext.
  - Im Browser kommt der Code vom Server; dort schützt E2EE kaum gegen den Betreiber.
  - Auf Geräten und im Browser fehlen ausgereifte Bibliotheken.
  - Stattdessen gibt es selbstlöschende Nachrichten (F-CHAT-09) und verschlüsselte Datenträger und Backups (NF-SEC-04).
  - E2EE nur für Direktnachrichten bleibt als spätere Option (grob 15–25 Personenwochen).

### 1.4 Glossar

| Begriff | Bedeutung |
|---|---|
| **Mitglied** | Person mit aktivem Datensatz in easyVerein und Zugang zur App |
| **Abteilung** | Sparte des Vereins: Triathlon, Radsport, Skilanglauf. Kommt aus easyVerein und ordnet die Rudel |
| **Rudel** | Gruppe innerhalb einer Abteilung (oder abteilungsübergreifend) mit eigenen Mitgliedern, Kanal, Themen und Terminen, z. B. „Schwimmtraining Hallenbad“ |
| **„Alle Mitglieder“** | System-Rudel, in dem jedes Mitglied automatisch ist |
| **Rudel-Admin** | Mitglied mit Verwaltungsrechten in einem Rudel |
| **Vereinsrolle** | Frei anlegbare Rolle wie Vorstand, Trainer:in oder Jugendwart, an die Rechte geknüpft werden können |
| **Capability** | Ein Recht innerhalb eines Rudels, z. B. Termine anlegen, das an ein Subjekt vergeben wird |
| **Event** | Ein Termin oder eine Serie mit gemeinsamen Stammdaten |
| **Termin** (Occurrence) | Ein konkretes Datum eines Events. Ein Einzeltermin hat genau einen Termin, eine Serie viele |
| **Serie** | Event mit Wiederholungsregel (RRULE) |
| **Zusage** (Commitment) | Antwort eines Mitglieds auf einen Termin: dabei, vielleicht, nicht dabei, Warteliste |
| **Warteliste** | Reihenfolge der Zusagen, die das Teilnehmerlimit überschreiten |
| **Verantwortliche** | Trainer:innen oder Leitung eines Termins |
| **Mitfahrt** | Angebot eines Fahrers mit Plätzen zu einem Termin |
| **Unterhaltung** | Oberbegriff für alle Chats |
| **Kanal** | Die durchgehende Unterhaltung eines Rudels, genau eine pro Rudel |
| **Thema** | Unterhaltung mit Betreff innerhalb eines Rudels |
| **Direktnachricht** (DM) | Unterhaltung zwischen 2 bis 10 Personen ohne Rudel |
| **Neuigkeit** | Ankündigung mit Kommentaren und Reaktionen |
| **Umfrage** | Abstimmung oder Terminfindung |
| **Digest** | Zusammenfassung per Mail, täglich oder wöchentlich |

---

## 2. Rollen und Personas

### 2.1 Rollen (technisch)

| Rolle | Wie man sie bekommt | Kurzbeschreibung |
|---|---|---|
| **Mitglied** | automatisch, wenn der easyVerein-Status aktiv ist | nutzt die App im Rahmen der Rechte seiner Rudel |
| **Rudel-Admin** | ernannt durch andere Rudel-Admins oder Vereins-Admins | verwaltet ein Rudel: Mitglieder, Einstellungen, Capabilities, Moderation |
| **Vereinsrolle** (z. B. Vorstand, Trainer:in) | vergeben durch Vereins-Admins | trägt Rechte über Capabilities; dient auch als Etikett im Profil |
| **Vereins-Admin** | vergeben durch Vereins-Admins, Startwert per Konfiguration | verwaltet alle Rudel, Rollen und den easyVerein-Abgleich, moderiert alles, sieht das Audit-Log |
| **System-Admin** | Zugriff auf Server und Zitadel, keine Rolle in der App | Betrieb, Backups, Updates |

Vereins-Admins sind **keine** stillen Mitleser: Private Rudel und Direktnachrichten sehen auch sie nur, wenn sie Mitglied bzw. beteiligt sind. Moderation läuft über Meldungen (F-ADM-06).

### 2.2 Personas

1. **Mia, 34, Triathlon-Mitglied.** Mia nutzt fast nur das Handy und will schnell wissen, wann Schwimmtraining ist und ob noch eine Bahn frei ist. Sie sagt mit einem Tipp zu und will nicht von allen Kanälen zugespammt werden.
2. **Tom, 52, Trainer Schwimmen.** Tom pflegt die Mittwochs-Serie, sagt Termine an Feiertagen ab, vertritt andere Trainer:innen und muss sehen, wer kommt.
3. **Eva, 41, Vorstand.** Eva schreibt Ankündigungen an alle, organisiert die Helfer für Volkslauf und Bergrennen und braucht Terminfindungen und Umfragen.
4. **Ole, 67, Skilanglauf.** Ole nutzt die App selten, hat kein Google-Konto und liest vor allem den wöchentlichen Mail-Digest. Er fährt mit zum Langlauf-Wochenende.
5. **Admin.** Betreut den easyVerein-Abgleich, löst Konflikte bei der E-Mail-Zuordnung und betreibt den Server.

---

## 3. Funktionale Anforderungen

Jede Anforderung wird als User Story mit Akzeptanzkriterien (AK) beschrieben. „Ich“ meint die jeweils genannte Rolle.

### 3.1 Login und Onboarding (`F-AUTH`)

> **Stand 0.9.1:** Wo F-AUTH-01 bis F-AUTH-03 Zitadel nennen, gilt seit 0.7.0 [SPEC-anmeldung](SPEC-anmeldung.md): clubforge vermittelt
> die Anmeldung selbst, Zitadel ist ein Weg unter mehreren.

**F-AUTH-01: Anmelden mit einer frei gewählten Methode**
Als Mitglied will ich mich mit Google, Passkey, Mail-Link (Einmal-Code) oder Passwort anmelden.
- AK1: Der Klick auf „Anmelden“ leitet zu Zitadel weiter (`login.verein.example.org`). Die Login-Seite trägt Logo, Farben und Schriften des Vereins.
- AK2: Google-Login funktioniert mit Konten aus dem Google Workspace des Vereins (`@verein.example.org`) und mit privaten Google-Konten.
- AK3: Nach der ersten Anmeldung bietet Zitadel an, einen Passkey anzulegen.
- AK4: Mail-Link bzw. Einmal-Code kommen über das Workspace-Relay als `noreply@verein.example.org`.
- AK5: 2FA (TOTP oder Passkey) ist optional. Für Vereins-Admins ist sie **Pflicht** (eine Zitadel-Policy für die entsprechende Rolle bzw. Gruppe).

**F-AUTH-02: Nur aktive Mitglieder kommen herein**
Als Verein will ich, dass nur Personen mit aktivem easyVerein-Datensatz die App nutzen können.
- AK1: Nach dem OIDC-Callback ordnet das Backend die **von Zitadel bestätigte** E-Mail-Adresse einem Mitglied zu (Regeln wie in § 8.2).
- AK2: Gibt es kein aktives Mitglied mit dieser Adresse, erscheint die Seite „Kein aktives Mitglied gefunden“. Sie nennt die verwendete Adresse, empfiehlt eine andere Anmeldemethode bzw. Adresse und nennt einen Kontakt (`mitglieder@…`). Eine Sitzung entsteht nicht.
- AK3: Passt die Adresse auf mehrere Mitglieder, gilt das als Konflikt: Der Zugang wird verweigert und ein Konflikt-Eintrag für die Admins angelegt (F-ADM-04). Ausnahme: Ist genau eines davon aktiv (z. B. ausgetretene Familienmitglieder mit derselben Adresse), reicht dieser eine aktive Treffer. Hat das Mitglied schon eine andere Anmeldung (`zitadel_sub`), wird eine zweite Identität nicht über die Adresse übernommen, sondern abgelehnt; Admins können sie zuordnen.
- AK4: Ist die Zuordnung einmal erfolgt, wird sie über `zitadel_sub` gespeichert. Spätere Anmeldungen mit weiteren in Zitadel verknüpften Methoden landen beim selben Mitglied.
- AK5: Endet die Mitgliedschaft (Status nicht mehr aktiv), werden alle Sitzungen spätestens beim nächsten Abgleich ungültig (F-ADM-03, ≤ 1 h).

**F-AUTH-03: Lange gültige Sitzung**
- AK1: Im Web läuft die Sitzung über ein HttpOnly-Cookie (Backend-for-Frontend, § 8.1). Sie gilt 30 Tage, verlängert sich bei Nutzung und gilt höchstens 180 Tage, danach muss man sich neu anmelden.
- AK2: Abmelden beendet die App-Sitzung und die Zitadel-Sitzung (RP-initiated Logout).
- AK3: Unter „Ich › Sicherheit“ sehe ich meine aktiven Sitzungen mit Gerät, Ort (grob) und letzter Nutzung und kann sie einzeln beenden.

**F-AUTH-04: Onboarding beim ersten Login**
Als neues Mitglied will ich in unter zwei Minuten startklar sein.
- AK1: Seite 1 zeigt, wie mich die anderen sehen: Name und Bild zusammen. Der Anzeigename ist änderbar und wird beim Weitergehen gespeichert, mit Verhaltensregeln (AK7) erst nach der Zustimmung; gelten im Verein Klarnamen (F-MEM-05 AK3), steht er nur da.
- AK2: Das Profilbild ist freiwillig; nach der Auswahl folgt der Zuschnitt (F-MEM-04).
- AK3: Seite 2 schlägt Gruppen vor, passend zu meinen Abteilungen zuerst; lange Listen sind eingeklappt, keine Gruppe fällt weg. Ich wähle beliebig viele und trete mit einem Knopf allen bei; wo Admins zustimmen, geht eine Anfrage raus.
- AK4: Seite 3 zeigt Beispiele und bittet um Erlaubnis für Benachrichtigungen. Auf iOS ohne installierte PWA erscheint stattdessen eine Anleitung „Zum Home-Bildschirm hinzufügen“.
- AK5: Die letzte Seite verbindet den eigenen Kalender (iCal-Abo) und wählt die Mail-Zusammenfassung.
- AK6: Jede Seite ist überspringbar. Unter „Ich“ kann ich die Einführung erneut öffnen.
- AK7: Gibt es Verhaltensregeln, kommt ihre Zustimmung als eigene Seite vor der letzten.
- AK8: Die Einführung steht ohne Navigation der App, ab 720 px als Karte in der Mitte. Wer „Später“ tippt, sieht auf „Heute“ eine Zeile, solange Bild oder Benachrichtigungen fehlen, bis zum Wegtippen.

**F-AUTH-05: PWA installieren**
- AK1: Die App hat ein Web-App-Manifest mit Icons (Vereinslogo), Theme-Color `#095291` und `display: standalone`.
- AK2: Auf Android/Chrome erscheint der Installationsdialog, auf iOS eine bebilderte Anleitung (Teilen › Zum Home-Bildschirm).

### 3.2 Mitgliederverzeichnis und Profil (`F-MEM`)

**F-MEM-01: Verzeichnis durchsuchen**
Als Mitglied will ich andere Mitglieder finden und erkennen.
- AK1: Die Liste zeigt alle aktiven Mitglieder mit Foto, Anzeigenamen, Abteilungen und Vereinsrollen und lässt sich nach Namen, Rudel, Abteilung und Rolle filtern. Vereins-Admins tragen ein eigenes Zeichen mit Schild und stehen im Rollenfilter als eigener Eintrag.
- AK2: In jedem Rudel gibt es eine Mitgliederliste dieses Rudels (Admins sind markiert).
- AK3: Ausgetretene Mitglieder erscheinen nicht.
- AK4: Vereinseinstellung „Mitglieder erst nach der ersten Anmeldung zeigen“ (Standard aus): Wer sich noch nie angemeldet
  hat, erscheint für andere weder im Verzeichnis noch in Gruppen (zählt dort nicht mit), lässt sich nicht als
  Chatpartner, Verantwortliche:r, Eingeladene:r oder für eine Zusage durch Verantwortliche wählen und nicht in Gruppen
  aufnehmen. Vereins-Admins sehen die Person unter Verwaltung › Mitglieder (Filter „Noch nie angemeldet“) und bei der
  Zuordnung von Konflikten. Getrennt schaltbar: „Keine Mails vor der ersten Anmeldung“ (Benachrichtigungen, Glocke und
  Zusammenfassung); den Anmelde-Link bekommt jede Person.

**F-MEM-02: Profil ansehen**
- AK1: Immer sichtbar für alle Mitglieder: Anzeigename, Vor- und Nachname, Foto, Abteilungen, Rudel (nur offene und solche, in denen der Betrachter ebenfalls ist), Vereinsrollen, „Mitglied seit“ (Jahr).
- AK2: Weitere Felder sind nur sichtbar, wenn die Person sie freigegeben hat (F-MEM-03).
- AK3: Vom Profil aus kann ich eine Direktnachricht starten.
- AK4: Ein Tipp auf eine Rolle oder auf „Vereins-Admin“ öffnet ein Blatt mit Beschreibung und Personen. Rechte stehen dort nicht.

**F-MEM-03: Freigabe pro Feld**
Als Mitglied entscheide ich, was andere über mich sehen.
- AK1: Optionale Felder: Telefon, Kontakt-E-Mail, Geburtstag (wahlweise nur Tag und Monat), Wohnort bzw. Stadtteil, Strava-Profil, Instagram, „Über mich“ (≤ 500 Zeichen), Disziplinen bzw. Sportarten (Mehrfachauswahl).
- AK2: Jedes Feld hat die Sichtbarkeit `niemand` (Standard) oder `alle Mitglieder`. Optional gibt es `nur meine Rudel`.
- AK3: Die Kontakt-E-Mail wird aus easyVerein **nicht** übernommen, das Telefon nur, wenn der Verein es einschaltet (F-MEM-05 AK4).
- AK4: Jede Änderung einer Freigabe wird protokolliert (Zeitpunkt, Feld, alter und neuer Wert der Sichtbarkeit), damit eine Einwilligung nachweisbar ist.
- AK5: Adresse (Straße mit Hausnummer, PLZ, Ort, optional Land) neben dem Wohnort, beide mit eigener Freigabe. Es gibt sie nur, wenn der Verein sie unter `profile.fields` ausdrücklich nennt, auch wo diese Liste sonst fehlt. Wählt der Verein sie ab, sehen andere sie nicht mehr, auch nicht mit Freigabe; gespeichert bleibt sie.

**F-MEM-04: Profilbild**
- AK1: Ich kann ein Bild hochladen, zuschneiden (quadratisch) und löschen. Gespeichert wird es in 512 px und 128 px als WebP; EXIF-Daten werden entfernt.
- AK2: Ohne eigenes Bild werden Initialen auf einer Farbe aus der Vereinspalette angezeigt, abgeleitet aus der Mitglieds-ID.
- AK3: Beim Zuschneiden liegt der runde Ausschnitt schon auf dem Gesicht, wenn der Vereinsserver eines findet. Ist es klein oder keines zu sehen, steht ein Hinweis dabei; übernehmen lässt sich jedes Bild. Ohne Verbindung, bei Fehlern oder nach 3 Sekunden geht es ohne Vorschlag weiter.
- AK4: Ist man auf dem gespeicherten Bild kaum zu erkennen, steht unter „Ich“ ein Hinweis nur für die Person selbst, möglichst mit besserem Ausschnitt. Weggetippt kommt er für dieses Bild nicht wieder.
- AK5: Gesucht wird nur, wo ein Gesicht ist, nie wessen. Angaben über Gesichter werden nicht gespeichert.

**F-MEM-05: Daten aus easyVerein**
- AK1: Vorname, Nachname, Status, Abteilungen und Eintrittsjahr kommen aus easyVerein und sind in der App nicht änderbar. Der Hinweis lautet: „Änderungen bitte an die Mitgliederverwaltung“.
- AK2: Anzeigename, Bild und die optionalen Felder gehören nur der App und werden nicht nach easyVerein zurückgeschrieben.
- AK3: Vereinseinstellung „Klarnamen verwenden“ (`real_names`, Standard aus): Der Anzeigename ist immer Vor- und Nachname aus der Mitgliederquelle, folgt jeder Änderung dort und lässt sich in der App nicht ändern. Beim Einschalten werden vorhandene Anzeigenamen ersetzt, beim Ausschalten bleiben sie stehen. Fehlt Vor- oder Nachname, wählt die Person ihren Namen selbst.
- AK4: Einstellung der Mitgliederquelle „Adressen übernehmen“ (`import_address`, Standard aus, nur easyVerein und CSV): Der Abgleich schreibt vollständige Anschriften ins Feld „Adresse“, wenn der Verein es anbietet. Eine neu übernommene sieht nur die Person selbst; freigeben kann nur sie, nie ein Admin oder der Abgleich. Ändert sich die Anschrift, gilt die gewählte Freigabe weiter. In der App ist sie nur lesbar. Eine selbst eingetragene Adresse überschreibt der Abgleich nicht. Schalter aus oder Wechsel zu einer Quelle ohne Anschriften: Übernommene werden gelöscht, selbst eingetragene bleiben. Das Feld abzuwählen löscht nichts, weil ältere Apps es beim Speichern der Profilfelder unbemerkt weglassen; der Abgleich übernimmt dann aber nichts mehr. „Telefonnummern übernehmen“ (`import_phone`, Standard aus) macht dasselbe mit dem Feld „Telefon“: aus easyVerein zuerst die Handynummer, sonst die private, nie die der Firma. „Geburtstage übernehmen“ (`import_birthday`, Standard aus) füllt ebenso das Feld „Geburtstag“; ob andere das Jahr sehen, stellt die Person auch am übernommenen Datum selbst ein (Standard: nur Tag und Monat).
- AK5: Übernommene Telefonnummern und Geburtsdaten stehen nie in Bericht, Protokoll, Audit-Log und Ereignissen. Die Adresse steht nie in Bericht und Protokoll des Abgleichs, Audit-Log, Ereignissen, Webhooks, Integrations-API oder Suche, auch nicht mit Freigabe für alle.
- AK6: Einstellung „Jahrgang und Geschlecht übernehmen“ (`import_traits`, Standard aus, nur easyVerein und CSV): Vom Geburtsdatum wird nur das Jahr gespeichert. Die API liest beides nie, niemand sieht es in der App, im Datenexport der Person steht es. Plugins mit `members:checks` fragen nur nach festen Bedingungen aus ihrem freigegebenen Manifest (`members.check`) und erfahren ja, nein oder unbekannt: nur für Personen, die genau dem zugestimmt haben, und nur für das laufende und das nächste Jahr. Schalter aus löscht alle Angaben sofort.
- AK7: Hat der Verein die E-Mail der Mitgliederverwaltung oder eine Seite zur Selbstbedienung hinterlegt (`member_office`, Standard leer), ist das Wort in jedem Hinweis, der an sie verweist, ein Link: Profil, Anmeldewege und Einführung. Die Seite geht vor, außer bei zugeordneten Anmeldewegen. Beide Adressen bekommen nur angemeldete Mitglieder; Anmeldeseite und Manifest nennen sie nicht.

**F-MEM-06: Ansprechpersonen**
Als Mitglied will ich wissen, wer im Verein wofür da ist und wer bei der App hilft.
- AK1: Die Seite „Ansprechpersonen“ (Route `/contacts`, unter „Verein“ und in der Seitenleiste) zeigt die Vereinsrollen in der festgelegten Reihenfolge mit Beschreibung und Personen; ein Tipp führt zum Profil.
- AK2: Es erscheinen nur Rollen, die im Profil sichtbar sind und unter „Ansprechpersonen“ stehen sollen, und nur Personen, die andere sehen (F-MEM-01 AK4). Rollen ohne solche Personen fehlen. Ab 12 Personen steht die Zahl mit dem Weg ins gefilterte Verzeichnis.
- AK3: Darunter steht „Hilfe zur App“ mit den Vereins-Admins, die dort stehen sollen. Wäre niemand übrig, stehen alle da.
- AK4: Ohne Inhalt fehlt der Eintrag „Ansprechpersonen“.

### 3.3 Rudel und Abteilungen (`F-RUD`)

**F-RUD-01: Rudel-Übersicht**
- AK1: Die Übersicht zeigt „Meine Rudel“ und darunter „Entdecken“: alle offenen bzw. „auf Anfrage“-Rudel, in denen ich nicht bin.
- AK2: Beide Listen sind nach Abteilungen gruppiert (Triathlon, Radsport, Skilanglauf, abteilungsübergreifend). Jedes Rudel zeigt Icon, Farbe, Name, Beschreibung, Mitgliederzahl und den nächsten Termin, unter „Entdecken“ nur mit freigegebener Terminvorschau. Letzte Nachrichten und Ungelesenes stehen nur in den Chats. Sortieren nach Abteilung, Name, Mitgliederzahl oder nächstem Termin.
- AK3: Ein Rudel lässt sich in „Meine Rudel“ ausblenden, ohne auszutreten.

**F-RUD-02: Rudel-Seite**
- AK1: Kopf mit Name, Beschreibung, Abteilung, Sichtbarkeit, Mitgliederzahl und Beitreten- bzw. Verlassen-Knopf.
- AK2: Tabs: **Kanal** (Standard), **Themen**, **Termine** (kommende, mit Zusage-Status), **Mitglieder**, **Infos** (Beschreibung, Admins, angepinnte Nachrichten). Der Kanal eines Rudels öffnet überall diese Seite: aus Chats, Suche, Mitteilungen und Links (`/chats/<Kanal>`) wie aus dem Verein (`/groups/<id>`). Zurück und aktiver Menüpunkt richten sich nach der Herkunft. Ein Menü „…“ sammelt Benachrichtigungen, Archivieren, Ausblenden und Verlassen.
- AK3: Neuigkeiten, die an dieses Rudel gerichtet sind, erscheinen oben im Kanal als Karte. Darunter steht der nächste Termin in einer schmalen Zeile mit Ort und Zusagen; ohne anstehenden Termin und am Handy quer fehlt sie.

**F-RUD-03: Sichtbarkeit und Beitritt**

| Sichtbarkeit | Gelistet unter „Entdecken“ | Beitritt | Inhalte für Nicht-Mitglieder |
|---|---|---|---|
| `offen` (Standard) | ja | sofort | Kanal, Themen und Termine lesbar (Vorschau); schreiben erst nach Beitritt |
| `auf Anfrage` | ja | Anfrage, ein Rudel-Admin bestätigt | nur Name, Beschreibung, Admins |
| `privat` | nein | nur durch Einladung eines Rudel-Admins | unsichtbar |

- AK1: Eine Beitrittsanfrage benachrichtigt die Rudel-Admins. Bestätigung oder Ablehnung wird der anfragenden Person mitgeteilt.
- AK2: Ein Rudel-Admin kann Mitglieder hinzufügen und entfernen und Admins ernennen. Es bleibt immer mindestens ein Admin, solange es keinen Vereins-Admin-Fallback gibt.
- AK3: Wird die Sichtbarkeit geändert, wirkt das sofort, auch auf den Suchindex (Neuindizierung binnen 60 s).

**F-RUD-04: Automatische Mitgliedschaft**
- AK1: Jedes Mitglied ist in „Alle Mitglieder“. Austreten kann man dort nicht, aber den Kanal stummschalten.
- AK2: Ein Rudel kann als **Abteilungs-Rudel** markiert sein, z. B. „Triathlon allgemein“. Mitglieder dieser Abteilung in easyVerein werden dann automatisch aufgenommen und bei Abteilungswechsel automatisch entfernt. Austreten kann man nicht, stummschalten schon.
- AK3: Alle anderen Rudel verwalten ihre Mitglieder selbst (Entscheidung: easyVerein liefert nur Stammdaten und Abteilung).

**F-RUD-05: Rudel anlegen und verwalten**
- AK1: Vereins-Admins legen Rudel an: Name, Beschreibung (Markdown-light), Abteilung, Icon (aus einem kuratierten Satz: Schwimmen, Rad, Laufen, Langlauf, Kraft, Allgemein, Vorstand …), Farbe (aus der Palette), Sichtbarkeit.
- AK2: Rudel-Admins dürfen Beschreibung, Icon, Bild, Farbe und Capabilities ändern, Vereins-Admins zusätzlich Sichtbarkeit und Abteilung.
- AK3: Archivierte Rudel bleiben lesbar und durchsuchbar, aber es ist kein Schreiben, keine Termin-Anlage und kein Beitritt mehr möglich.
- AK4: Bei Anlage entsteht automatisch der Kanal des Rudels.
- AK5: Statt des Icons lässt sich ein eigenes Bild hochladen, quadratisch zuschneiden, ersetzen und entfernen (wie das Icon: Rudel-Admins und Vereins-Admins, § 8.7). Es steht überall, wo die Kachel des Rudels steht; solange es lädt, fehlt oder die Instanz keinen Object Storage hat, erscheinen Icon oder Anfangsbuchstaben. Sichtbar ist es wie das Rudel selbst, das eines privaten also nur für dessen Mitglieder. Es lässt sich melden (F-CHAT-08); gemeldet ist es bis zur Entscheidung ausgeblendet, ersetzen kann es dann nur, wer es hochgeladen hat. Ersetzen, Entfernen, Archivieren und Löschen des Rudels löschen die Datei.

**F-RUD-06: Capabilities pro Rudel**
Als Rudel-Admin lege ich fest, wer in meinem Rudel was darf.
- AK1: Capabilities: `EVENT_CREATE`, `TOPIC_CREATE`, `CHANNEL_POST`, `POLL_CREATE`, `NEWS_POST`, `MENTION_ALL` (@rudel bzw. @alle).
- AK2: Jede Capability wird an eine oder mehrere Gruppen vergeben: `alle Rudel-Mitglieder`, `Rudel-Admins`, `Vereinsrolle X`, `einzelne Person`.
- AK3: Standardwerte stehen in § 4.2. Die Oberfläche zeigt sie als verständliche Sätze („Termine anlegen dürfen: Rudel-Admins und Trainer:innen“).
- AK4: Rudel-Admins und Vereins-Admins haben **implizit** alle Capabilities.

### 3.4 Events und Serien (`F-EVT`)

**F-EVT-01: Kalender ansehen**
- AK1: **Liste** (Standard am Handy): kommende Termine gruppiert nach Tagen, unbegrenztes Nachladen, „Heute“-Sprungmarke.
- AK2: **Woche** (Standard ab Tablet-Breite, SPEC-darstellung § 1.1) und **Monat** als weitere Ansichten; am Handy klappt der Monat auf eine Woche zu (SPEC-darstellung § 1.2).
- AK3: Filter: meine Rudel (Standard), einzelne Rudel, „Meine“ (eigene Zusagen, Fahrten und Termine, für die ich verantwortlich bin; ohne Verantwortliche zählt, wer den Termin angelegt hat), Abteilung. Die Filterwahl bleibt pro Gerät gespeichert.
- AK4: Jeder Termin zeigt Uhrzeit, Titel, Rudel-Farbe, Ort (kurz) und meinen Zusage-Status (Symbol und Farbe, nicht nur Farbe), bei Limit zusätzlich die Belegung („14/16“).
- AK5: Abgesagte Termine bleiben sichtbar: durchgestrichen, mit Grund und Markierung „abgesagt“.

**F-EVT-02: Termin-Detail**
- AK1: Titel, Datum und Zeit (mit Hinweis „Serie: jeden Mi“), Ort mit Karten-Link (Apple bzw. Google Maps je nach Gerät), Beschreibung (Markdown-light), Rudel, Verantwortliche für **diesen** Termin, Strecken mit Kartenvorschau (F-EVT-11), Anhänge.
- AK2: Ein Zusage-Block (F-RSVP-01) und Zählungen (dabei, vielleicht, Warteliste, abgesagt). Die Teilnehmerliste ist aufklappbar.
- AK3: Abschnitt Mitfahrten (F-RIDE-02).
- AK4: Event-Chat (F-CHAT-05) als Vorschau mit den letzten drei Nachrichten, Tipp öffnet den Chat.
- AK5: Aktionen je nach Recht: bearbeiten, absagen, löschen, duplizieren, in den Kalender exportieren (einzelne `.ics`), Link teilen (der Deep-Link funktioniert nur für Berechtigte).
- AK6: Ein Änderungsverlauf ist für alle einsehbar, die den Termin bearbeiten dürfen: wer hat wann Zeit, Ort, Titel, Limit, Absage oder Rücknahme geändert, mit vorher und nachher. Er liegt nur auf dem Server (`GET /occurrences/{id}/history`), reicht 13 Monate zurück und folgt dem Termin über geteilte Serien. Anonymisierte stehen ohne Namen da.

**F-EVT-03: Termin anlegen**
Als Person mit `EVENT_CREATE` lege ich einen Termin oder eine Serie an.
- AK1: Pflichtfelder: Titel (≤ 120 Zeichen), Beginn, Ende oder Dauer, mindestens ein Rudel bzw. die Sichtbarkeit (F-EVT-07).
- AK2: Optional: ganztägig, Ort (Freitext mit Adresse und Koordinaten über Ortssuche, F-EVT-09), Beschreibung, Farbe (Standard = Rudel-Farbe), Verantwortliche, Anhänge, Zusage-Einstellungen (F-RSVP-02).
- AK3: Wiederholung im Formular (Teilmenge von RFC 5545):
  - **täglich**, alle *n* Tage;
  - **wöchentlich** an ausgewählten Wochentagen, alle *n* Wochen;
  - **monatlich** am *n*-ten (1.–4. bzw. letzten) Wochentag oder am *n*-ten Tag des Monats;
  - **jährlich** am selben Datum.
  - Ende: nie, an einem Datum oder nach *n* Terminen.
- AK4: Eine Vorschau zeigt die nächsten fünf Termine mit Wochentag und Datum.
- AK5: Optional: „Bei Anlage benachrichtigen“ (Standard: an).
- AK6: Validierung: Ende liegt nach Beginn, die Dauer beträgt höchstens 14 Tage, und eine Serie erzeugt höchstens einen Termin pro Kalendertag (das ist die Grundlage der Zuordnungsregel in F-EVT-05).

**F-EVT-04: Serie: einzelnen Termin ändern oder absagen**
Als Verantwortliche:r ändere ich nur diesen einen Termin.
- AK1: „Nur diesen Termin“: Beginn und Ende, Titel, Ort, Beschreibung, Verantwortliche, Teilnehmerlimit und Gäste lassen sich für einen Termin überschreiben. Der Termin wird als „geändert“ gekennzeichnet.
- AK2: Ein **verschobener** Termin behält seine Identität: Zusagen, Chat und Mitfahrten bleiben erhalten. Alle mit Zusage oder Mitfahrt werden benachrichtigt.
- AK3: **Absagen** mit Pflicht-Grund (≤ 200 Zeichen, Vorschläge: „Feiertag“, „Halle belegt“, „Wetter“, „Trainer:in krank“). Alle mit Zusage, Wartelistenplatz oder Mitfahrt werden benachrichtigt (§ 5). Mitfahrten werden automatisch als „Termin abgesagt“ markiert.
- AK4: Eine Absage lässt sich rückgängig machen. Die Zusagen leben dann wieder auf, und die Betroffenen werden erneut benachrichtigt.
- AK5: **Löschen** eines einzelnen Termins ist nur möglich, solange es keine Zusagen, Nachrichten und Mitfahrten gibt; sonst wird nur „Absagen“ angeboten.

**F-EVT-05: Serie ändern, also „alle“ oder „dieser und alle folgenden“**
- AK1: Beim Bearbeiten eines Serientermins fragt die App: „Nur dieser Termin“ / „Dieser und alle folgenden“ / „Alle Termine“.
- AK2: **„Alle Termine“** ändert die Stammdaten und die Regel für alle **zukünftigen** Termine. Vergangene Termine bleiben unverändert.
- AK3: **„Dieser und alle folgenden“** teilt die Serie (Split): Die alte Serie endet mit dem Termin davor, und ab diesem Termin entsteht ein neues Event mit der geänderten Regel. Beide Events sind über `series_parent_id` verknüpft (für die Anzeige „Teil der Serie …“).
- AK4: **Zuordnung nach einer Regeländerung:** Nach einer Änderung von Regel oder Uhrzeit werden die künftigen Termine neu erzeugt und den bestehenden über das **lokale Kalenderdatum** zugeordnet (Schlüssel `event_id + original_local_date`, möglich wegen F-EVT-03 AK6).
  - Ein Termin, dessen Datum weiterhin erzeugt wird, behält ID, Zusagen, Chat, Mitfahrten und Einzeländerungen. Felder ohne Einzeländerung übernehmen die neuen Werte, z. B. die neue Uhrzeit.
  - Ein Termin, dessen Datum nicht mehr erzeugt wird, wird **ohne Abhängigkeiten gelöscht**. **Mit Abhängigkeiten** (Zusagen, Nachrichten, Mitfahrten) wird er stattdessen abgesagt, mit dem Grund „Serie geändert“, und alle Betroffenen werden benachrichtigt.
  - Vor dem Speichern zeigt ein Dialog die Folgen: „3 Termine entfallen, 2 davon haben Zusagen und werden abgesagt.“
- AK5: **Serie kürzen** (Ende vorziehen) folgt derselben Regel wie AK4. Verwaiste Einzeländerungen bleiben **nicht** erhalten.
- AK6: **Ganze Serie löschen** geht nur, wenn keine künftigen Termine Abhängigkeiten haben; sonst gibt es „Serie beenden“ (Ende = heute) und die künftigen Termine werden abgesagt.

**F-EVT-06: Zeitzonen und Sommerzeit**
- AK1: Alle Termine werden in **Europe/Berlin** nach Wandzeit berechnet. Ein wöchentliches Training um 19:30 bleibt über die Zeitumstellung hinweg um 19:30.
- AK2: In der Datenbank werden Zeitpunkte als `timestamptz` (UTC) gespeichert, Regeln mit lokaler Startzeit plus `tzid`.
- AK3: Existiert eine lokale Zeit wegen der Zeitumstellung nicht (02:30 im März), wird sie auf 03:30 verschoben. Kommt sie doppelt vor (02:30 im Oktober), gilt das erste Vorkommen.

**F-EVT-07: Sichtbarkeit eines Events**
- AK1: Drei Modi: **Verein** (alle Mitglieder), **Rudel** (Mitglieder eines oder mehrerer Rudel), **privat** (nur eingeladene Personen plus Verantwortliche).
- AK2: Ein Event kann **mehreren Rudeln** zugeordnet sein (z. B. „Koppeltraining“ in Rad und Lauf). Es erscheint dann in allen diesen Rudeln.
- AK3: Die Sichtbarkeit lässt sich nachträglich ändern. Wer nach einer Einschränkung keinen Zugriff mehr hat, verliert seine Zusage nicht stillschweigend: Die Zusage bleibt bestehen, die Person wird informiert und der Termin bleibt für sie lesbar, solange die Zusage besteht.
- AK4: Für `EVENT_CREATE` genügt die Capability in **einem** der Ziel-Rudel; jedes weitere Ziel-Rudel nur, wenn die Person dort Mitglied ist (keine Termine in fremde Rudel; Entscheidung 2026-10-27). Für „Verein“ ist `EVENT_CREATE` in „Alle Mitglieder“ nötig.
- AK5: Wer ein Event angelegt hat, sieht es immer, auch ohne Mitgliedschaft im Ziel-Rudel oder ohne sich bei einem privaten Event selbst einzuladen (Folge aus F-EVT-08 AK3).
- AK6: **Terminvorschau (opt-in je Rudel):** Rudel-Admins und Vereins-Admins können bei offenen und „auf Anfrage“-Rudeln die Vorschau einschalten (Standard: aus; bei privaten Rudeln nicht möglich, wird ein Rudel privat, geht sie aus). Dann sehen alle aktiven Mitglieder, die nicht im Rudel sind, dessen Termine mit Sichtbarkeit **Rudel**:
  - nur Titel, Beginn, Ende, ganztägig, Absage und das Rudel (Name, Farbe, Sichtbarkeit); **kein** Ort, keine Beschreibung, Zusagen, Zähler, Personen, Anhänge, Strecken, Chat oder Mitfahrten;
  - nur Termine ab heute (Vereinszeit) bis 90 Tage voraus; was aus dem Fenster fällt oder dessen Vorschau ausgeht, verschwindet vom Gerät;
  - im Kalender nach der Uhrzeit zwischen den Terminen, gedämpft mit „Vorschau“ und Rudel, ausblendbar über „Termine anderer Rudel zeigen“ (Standard an, je Gerät gemerkt);
  - ein Tipp öffnet eine schmale Seite (Titel, Zeit, Rudel, „Nur Mitglieder sehen Ort und Details“) mit „Beitreten“ bzw. „Anfragen“; nach dem Beitritt ersetzt der echte Termin die Vorschau ohne Dublette.
  - Keine Benachrichtigungen, kein Digest, kein Kalender-Abo und kein Google-Kalender für Vorschauen.
  - Umsetzung: eigene Tabelle `event_preview` (per Trigger gepflegt), ein gemeinsamer Sync-Stream `events_open_preview` für alle Mitglieder; eigene Rudel und schon bekannte Termine blendet die App aus.

**F-EVT-08: Verantwortliche**
- AK1: Ein Event hat Standard-Verantwortliche. Jeder einzelne Termin kann davon abweichen („am 12.05. vertritt Anna“).
- AK2: Verantwortliche dürfen ihre Termine bearbeiten und absagen, die Teilnehmerliste mit Kontaktmöglichkeit sehen und Zusagen für andere setzen bzw. verwalten (F-RSVP-05).
- AK3: Ein Termin ohne Verantwortliche zeigt dort die Person, die ihn angelegt hat.

**F-EVT-09: Orte**
- AK1: Ein Ort hat einen Namen, eine Adresse (Straße, PLZ, Ort) und optional Koordinaten.
- AK2: Eine Ortssuche schlägt vor:
  - zuerst **vereinseigene Orte**, z. B. Hallenbad, Freibad, Waldparkplatz, Waldau Loipenhaus, gepflegt von Vereins-Admins und bei Gelegenheit aus genutzten Orten übernommen;
  - danach Adressen über einen Geocoder ohne Google-Pflicht (Photon/Nominatim, § 8.6).
- AK3: Freitext ohne Adresse ist erlaubt („Treffpunkt wie immer“).

**F-EVT-19: Videotreffen** (ab 0.8.7)

- AK1: Eigenes Feld neben „Ort“, beides geht zusammen. Eingefügt wird ein Link oder die ganze Einladung; übernommen werden Link, Telefonnummer, Meeting-ID und PIN, der übrige Text nicht. Nur `https`.
- AK2: Der Dienst folgt aus dem Host (Google Meet, Teams, Zoom, Jitsi, Webex), sonst „Videotreffen“ mit dem Host. Ein Link eines bekannten Dienstes im Feld „Ort“ zählt ohne Umstellung als Videotreffen.
- AK3: „Teilnehmen“ steht am Termin, ab 15 Minuten vor Beginn bis zum Ende hervorgehoben und auf „Heute“, bei Absage gar nicht.
- AK4: Ein einzelner Termin einer Serie kann ein anderes oder kein Videotreffen haben.
- AK5: Den Link bekommt, wer den Termin sieht (App, Kalender-Abo, eigener API-Key). Mitteilungen und Bildschirme nennen nur den Dienst, der gemeinsame Google-Kalender den Link nur mit Schalter (Standard aus).
- AK6: Mit einem verbundenen Workspace-Konto legt „Google Meet erstellen“ einen Raum an, für alle, die Termine anlegen dürfen. Der Server bekommt nur das Recht, eigene Räume anzulegen.
- AK7: Wer für den Termin verantwortlich ist (Serie oder einzelner Termin), ist in einem so angelegten Raum immer Co-Host; Änderungen zieht der Server nach. Scheitert es bei einer Person, sehen das nur Vereins-Admins.

**F-EVT-10: Anhänge an Events**
- AK1: Dateien wie Ausschreibungen, Startlisten oder GPX-Tracks können am Event (für alle Termine) oder an einem einzelnen Termin hängen. Erlaubt sind bis zu 10 Dateien mit je ≤ 20 MB. Bilder warten nach dem Auswählen auf „Anhängen“, damit sich vorher „Originalgröße“ einschalten lässt (F-CHAT-03 AK7); andere Dateien hängen sofort an.
- AK2: GPX-Dateien werden zusätzlich als **Strecke** ausgewertet und dargestellt (F-EVT-11).

**F-EVT-11: Strecken (GPX)**
Als Verantwortliche:r hänge ich die geplante Runde an den Termin, damit alle Strecke, Länge und Höhenmeter vorher sehen und sie aufs eigene Gerät laden können.
- AK1: **Hochladen**:
  - GPX 1.0 und 1.1 werden an einem Event (gilt für alle Termine), an einem einzelnen Termin (ersetzt dort die Strecken des Events) oder in einer Chat-Nachricht akzeptiert.
  - Unterstützt werden Tracks (`trk`, auch mit mehreren Segmenten) und Routen (`rte`).
  - Pro Termin sind bis zu 5 Strecken möglich, jeweils mit eigenem Namen, z. B. „Lange Runde“ und „Kurze Runde“. Vorbelegt ist der Name aus der Datei.
  - Strecken an Event bzw. Termin hängen dürfen alle, die den Termin bearbeiten dürfen (§ 4.3).
- AK2: **Auswertung** (Worker, < 10 s nach dem Upload):
  - Distanz, Anstieg und Abstieg (geglättet, Schwelle 5 m gegen GPS-Rauschen), minimale und maximale Höhe.
  - Start- und Zielpunkt, Begrenzungsrechteck und Rundkurs ja/nein (Start und Ziel < 200 m auseinander).
  - Eine vereinfachte Linie für die Karte (Douglas-Peucker, ≤ 1.000 Punkte) und ein Höhenprofil (≤ 500 Stützpunkte).
  - Fehlen Höhenangaben, werden Anstieg und Profil als „keine Höhendaten“ angezeigt.
- AK3: **Anzeige im Termin**:
  - Eine Strecken-Karte mit Linie, Start- und Zielmarkierung und den Kennzahlen, z. B. „84 km · 1.150 hm · Rundkurs“.
  - Darunter ein Höhenprofil; beim Berühren des Profils wandert ein Punkt auf der Karte mit.
  - Ein Tipp öffnet die Vollbild-Karte mit Zoom und Verschieben (§ 8.8).
  - In der Kalenderliste steht bei Terminen mit Strecke ein Badge mit den Kennzahlen.
- AK4: **Herunterladen und Weitergeben**:
  - „GPX herunterladen“ liefert die bereinigte Datei (AK5).
  - Auf dem Smartphone öffnet „Öffnen in …“ das Teilen-Menü, z. B. für Komoot, Garmin Connect oder Wahoo.
- AK5: **Datenschutz**:
  - Aus der gespeicherten Datei werden Zeitstempel, Herzfrequenz, Trittfrequenz, Leistung, Geräte- und Personenangaben (`metadata/author`, `extensions`) entfernt; das Original wird nicht aufbewahrt.
  - Enthält die Datei Zeitstempel (also eine aufgezeichnete Aktivität), weist die App vor dem Speichern darauf hin.
  - Optional „Start und Ziel ausblenden“: die ersten und letzten 300 m werden aus Datei und Anzeige entfernt, z. B. wenn die Runde an der eigenen Haustür beginnt.
- AK6: **Grenzen und Fehler**: Erlaubt sind bis zu 20 MB und 100.000 Punkte. Ungültige oder zu große Dateien bleiben als normaler Anhang erhalten, mit dem Hinweis „Strecke konnte nicht gelesen werden“.
- AK7: **Links** zu Komoot, Strava, Garmin Connect oder RideWithGPS werden als Link-Vorschau angezeigt (F-CHAT-03 AK1). Ein automatischer Import über deren Schnittstellen ist nicht vorgesehen.
- AK8: In Chats erscheint eine GPX-Datei als kompakte Strecken-Karte mit Kennzahlen; ein Tipp öffnet die Vollbild-Karte.

Weitere Streckenformate (FIT, TCX) und Trainingseinheiten mit Struktur: [`SPEC-sportdateien.md`](SPEC-sportdateien.md) (F-EVT-12 bis F-EVT-18).

### 3.5 Teilnahme, Warteliste, Gäste (`F-RSVP`)

**F-RSVP-01: Zusagen**
- AK1: Ein Segment-Schalter **Dabei / Vielleicht / Nicht dabei**, gesetzt mit einem Tipp. „Vielleicht“ lässt sich pro Event abschalten.
- AK2: Optional ein Kommentar zur Zusage (≤ 140 Zeichen, z. B. „komme 15 min später“), sichtbar in der Teilnehmerliste.
- AK3: In der Kalenderliste lässt sich per Wisch- oder Tipp-Aktion direkt zusagen, ohne das Detail zu öffnen.
- AK4: Bei Serien gibt es „Für mehrere Termine zusagen“: Termine im Zeitraum auswählen und für alle gleichzeitig zusagen.
- AK5: Zusagen lassen sich bis zum Ende der Frist ändern. Danach geht das nur noch durch Verantwortliche oder Admins, wenn „Rücknahme nach Frist“ abgeschaltet ist; sonst bleibt Absagen möglich.

**F-RSVP-02: Einstellungen pro Event, für einzelne Termine überschreibbar**

| Einstellung | Standard |
|---|---|
| Zusagen aktiviert | an |
| „Vielleicht“ erlaubt | an |
| Mindestteilnehmer (nur Anzeige: „noch 2 bis zur Mindestzahl“) | – |
| Teilnehmerlimit | – (unbegrenzt) |
| Warteliste bei Limit | an |
| Anmeldung öffnet (relativ zum Beginn, z. B. 7 Tage vorher, oder Tage davor zu fester Uhrzeit); absagen geht immer | sofort |
| Anmeldeschluss (relativ zum Beginn, z. B. 2 h vorher) | Beginn |
| Absage nach Schluss erlaubt | an |
| Gäste erlaubt; max. Gäste pro Zusage | aus; 1 |
| Teilnehmerliste sichtbar für | alle, die den Termin sehen (alternativ: nur Verantwortliche) |

**F-RSVP-03: Teilnehmerlimit und Warteliste**
- AK1: Belegte Plätze = Anzahl „Dabei“ + deren Gäste. „Vielleicht“ belegt keinen Platz.
- AK2: Ist der Termin voll, wird „Dabei“ zu **Warteliste Platz n**. Die App sagt das deutlich, bevor ich bestätige.
- AK3: Wird ein Platz frei, rückt automatisch die erste Person der Warteliste nach, solange Gäste und Plätze passen; sonst die nächste Person, die passt. Sie bekommt eine Benachrichtigung mit hoher Priorität (§ 5).
- AK4: Automatisch nachgerückt wird bis zum Anmeldeschluss. Danach rücken nur Verantwortliche manuell nach.
- AK5: Erhöhen Verantwortliche das Limit, rücken entsprechend viele Personen nach. Senken sie es, verliert niemand einen bestätigten Platz; die Zahl wird nur als „überbucht“ angezeigt.
- AK6: Mehrere gleichzeitige Zusagen dürfen das Limit nicht überschreiten: Platz- und Wartelistenvergabe laufen transaktional, mit Zeilensperre auf dem Termin.

**F-RSVP-04: Gäste**
- AK1: Ist es erlaubt, kann ich zur Zusage „+ Gast“ wählen, mit Namen (Pflicht) und optionaler Notiz („Probetraining“).
- AK2: Gäste zählen zum Limit und erscheinen in der Teilnehmerliste als „Gast von Mia“.
- AK3: Nehme ich meine Zusage zurück, entfallen auch meine Gäste.

**F-RSVP-05: Zusagen verwalten (Verantwortliche)**
- AK1: Verantwortliche können für Mitglieder zusagen und absagen (z. B. bei telefonischer Absage). Die Teilnehmerliste zeigt: „eingetragen von Tom“. Anmeldefrist und Zusagebeginn gelten dafür nicht, nach dem Ende geht es nicht mehr.
- AK2: Sie können die Teilnehmerliste exportieren (CSV, Name und Zusage-Status) und eine Nachricht an alle mit Zusage senden (sie geht in den Event-Chat und markiert dabei alle Zugesagten).

**F-RSVP-06: Anwesenheit (Modul `attendance`, standardmäßig aus)**
- AK1: Verantwortliche des Termins und Vereins-Admins haken je Einzeltermin ab, wer da war, ab 60 Minuten vor Beginn bis 14 Tage nach dem Ende, auch offline. Es zählt der Zeitpunkt der Erfassung; spätestens 7 Tage nach Ende der Frist nimmt der Server nichts mehr an.
- AK2: Die Liste ist mit den Zusagen vorausgefüllt, ohne Eintrag gilt niemand als da. Weitere Mitglieder lassen sich ergänzen, wenn sie den Termin sehen dürfen. Gäste zählen nur als Zahl.
- AK3: Einträge sehen die Person selbst, Verantwortliche des Termins und Vereins-Admins, diese nur zu Terminen, die sie selbst sehen (§ 4.1), sonst niemand, auch keine Zahl. Keine Rangliste, keine Benachrichtigung.
- AK4: Einträge werden 24 Monate nach dem Termin gelöscht, bei der Anonymisierung und beim Löschen des ganzen Events sofort; es bleibt nur die Zahl je Termin für dieselben Verantwortlichen und Vereins-Admins.
- AK5: Einen vorhandenen Eintrag können Verantwortliche und Vereins-Admins jederzeit berichtigen oder zurücknehmen, auch nach Absage, Verlegung oder Fristende (Art. 16 DSGVO); neue Einträge gehen dann nicht.
- Die Einträge liegen in einer eigenen Tabelle, nicht an der Zusage: Zusagen sind auf den Geräten aller, die den Termin sehen, und es kommen auch Personen ohne Zusage.

### 3.6 Mitfahrten (`F-RIDE`)

**F-RIDE-01: Mitfahrt anbieten**
Als Mitglied mit Zugriff auf einen Termin biete ich Plätze an.
- AK1: Formular als Bottom Sheet:
  - Abfahrtszeit (Standard: Beginn minus 1 h, anpassbar)
  - Treffpunkt (Freitext und optional ein Ort aus der Ortssuche)
  - freie Plätze (1–8, Stepper)
  - Notiz (≤ 300 Zeichen, z. B. „Platz für 2 Paar Ski“, „Fahrrad auf Dachträger möglich“)
  - Rückfahrt: ja/nein mit Uhrzeit, rein informativ
- AK2: Pro Person und Termin gibt es höchstens eine aktive Mitfahrt als Fahrer.
- AK3: Zusätzlich wird eine Zusage mit „Dabei“ angeboten, falls ich noch nicht zugesagt habe.

**F-RIDE-02: Mitfahrten zu einem Termin sehen und mitfahren**
- AK1: Im Termin-Detail erscheinen alle Fahrten mit Fahrer, Abfahrt, Treffpunkt, Belegung („2 von 3 frei“), Notiz und Mitfahrenden.
- AK2: „Mitfahren“ bucht einen Platz sofort, solange einer frei ist. Der Fahrer wird benachrichtigt.
- AK3: Ich kann aussteigen; der Fahrer wird benachrichtigt.
- AK4: Der Fahrer kann Mitfahrende entfernen; diese werden benachrichtigt.
- AK5: Die Startseite zeigt unter „Meine nächsten Termine“ bei passenden Terminen „Du fährst bei Mia mit, 7:00 ab Bahnhof“.
- AK6: Ein Hinweis-Badge „Mitfahrt gesucht?“ bzw. „3 Plätze frei“ steht auch in der Kalenderliste bei Terminen mit Fahrten.

**F-RIDE-03: Fahrt ändern oder absagen**
- AK1: Der Fahrer kann Abfahrt, Treffpunkt, Plätze und Notiz ändern. Plätze lassen sich nicht unter die aktuelle Zahl der Mitfahrenden senken. Alle Mitfahrenden werden benachrichtigt.
- AK2: Sagt der Fahrer ab (mit optionalem Grund), werden alle Mitfahrenden benachrichtigt (hohe Priorität). Die Fahrt bleibt mit der Kennzeichnung „abgesagt“ sichtbar.
- AK3: Wird der Termin abgesagt, werden alle Fahrten automatisch als „Termin abgesagt“ gekennzeichnet. Die Fahrer werden informiert, die Mitfahrenden über die Termin-Absage ohnehin.

**F-RIDE-04: Fahrt-Chat**
- AK1: Jede Fahrt hat einen eigenen Chat für Fahrer und Mitfahrende. Er entsteht mit der ersten Nachricht und wird für Lesende sichtbar, sobald er existiert.
- AK2: Wer aussteigt, verliert den Zugriff auf künftige Nachrichten (bisherige bleiben lesbar).

### 3.7 Unterhaltungen (`F-CHAT`)

**F-CHAT-01: Arten von Unterhaltungen**

| Art | Entsteht | Wer liest/schreibt | Benachrichtigung (Standard) |
|---|---|---|---|
| **Kanal** | automatisch, 1 pro Rudel | Rudel-Mitglieder, bei offenen Rudeln lesend auch Nicht-Mitglieder; schreiben laut `CHANNEL_POST` | nur bei @Erwähnung |
| **Thema** | durch Mitglieder mit `TOPIC_CREATE` | Rudel-Mitglieder; einzelne Themen können auf „nur Admins schreiben“ gestellt werden | abonniert, wenn angelegt, geschrieben oder erwähnt; sonst nur Badge |
| **Event-Chat** | mit der ersten Nachricht zu einem **Termin** | alle, die den Termin sehen | abonniert bei Zusage „Dabei“, „Vielleicht“ oder Warteliste und als Verantwortliche:r |
| **Fahrt-Chat** | mit der ersten Nachricht zu einer Fahrt | Fahrer und Mitfahrende | immer |
| **Direktnachricht** | durch ein Mitglied, 2–10 Personen | Beteiligte | immer |
| **Kommentare zu Neuigkeiten** | automatisch zur Neuigkeit | Zielgruppe der Neuigkeit | abonniert, wenn man kommentiert; Autor:in immer |

**F-CHAT-02: Chat-Liste („Chats“-Tab)**
- AK1: Alle Unterhaltungen mit Ungelesenem stehen oben, danach alle anderen nach letzter Aktivität. Filter-Chips: Alle, Ungelesen, Direkt, Rudel, Termine, Fahrten.
- AK2: Jede Zeile zeigt Icon bzw. Avatar, Titel (Rudel-Name bei Kanälen, Betreff bei Themen, „Termin · Datum“ bei Event-Chats), die letzte Nachricht gekürzt mit Autor, Zeit, Ungelesen-Zähler und eine @-Markierung, wenn ich erwähnt wurde.
- AK3: Wisch-Aktionen: als gelesen markieren, stummschalten, archivieren (nur für mich).
- AK4: Ruhige Gruppen stehen in einer aufklappbaren Zeile am Ende von „Alle“ und „Rudel“: Kanäle, in denen seit drei Monaten (92 Tage) nichts war. Es zählt der späteste Zeitpunkt aus letzter Nachricht, Beitritt und Anlegen. Ungelesenes klappt nie zu, die Zeile erscheint erst ab drei solchen Gruppen, und eine neue Nachricht holt die Gruppe sofort zurück (`quietGroups`).
- AK5: Unter dem Filter „Rudel“ führt eine Zeile am Ende zu „Entdecken“, sofern es etwas beizutreten gibt. „+“ bietet an, was davon geht: Direktnachricht, Thema starten (mit `TOPIC_CREATE` in mindestens einem Rudel) und Beitreten; bei nur einer Möglichkeit öffnet es sie direkt.
- AK6: Ein Thema bleibt ein eigenes Gespräch; eine Zeile unter seinem Kopf führt zum Rudel.

**F-CHAT-03: Nachrichten**
- AK1: Text bis 4000 Zeichen mit **Markdown-light**, Zeichen wie in WhatsApp: `*fett*` (auch `**fett**`), `_kursiv_`, `~durchgestrichen~`, `` `Inline-Code` ``, Listen (`- `, `* `, `1. `), Zitat (`> `) und automatisch erkannte Links. Kein HTML, keine Überschriften und keine Links mit eigenem Text (sie könnten ein falsches Ziel vortäuschen). Zeichen gelten nur als Paar und am Wortrand, sonst bleiben sie stehen („Läufer\*innen“, `2*3*4`, „5 €\*“); getippte Nummern bleiben („3. Januar“). Gespeichert wird der getippte Text; Chat-Liste, Antwort-Zitate, Suche, Push, Glocke und Mail zeigen ihn ohne Zeichen, Meldungen und Datenexport unverändert. Beim Schreiben helfen Strg/⌘+B und Strg/⌘+I sowie eine Leiste („Aa“) mit fett, kursiv, durchgestrichen, Liste und Zitat. Links bekommen eine Vorschau (Titel und Bild, serverseitig abgerufen, abschaltbar).
- AK2: **Antworten**: Eine Nachricht kann sich auf eine frühere beziehen. Das Zitat wird angezeigt, und ein Tipp springt zur Originalnachricht.
- AK3: **Reaktionen**: beliebige Emojis; Schnellauswahl der sechs meistgenutzten. Ein Tipp auf eine Reaktion zeigt, wer reagiert hat. Höchstens eine Reaktion pro Person und Nachricht: Eine andere ersetzt die bisherige, ein Tipp auf dieselbe nimmt sie zurück (0.2.1).
- AK4: **@Erwähnungen**:
  - Die Autovervollständigung schlägt Personen vor, die die Unterhaltung lesen können.
  - `@rudel` bzw. `@alle` gibt es nur mit `MENTION_ALL`.
  - Erwähnte Personen werden benachrichtigt, auch wenn sie stummgeschaltet haben; Ausnahme ist die globale Ruhezeit (F-NOT-04).
- AK5: **Bearbeiten**: Eigene Nachrichten lassen sich jederzeit bearbeiten und erscheinen dann als „bearbeitet“. Den Verlauf sehen Moderierende.
- AK6: **Löschen**:
  - Eigene Nachrichten kann man löschen; Rudel-Admins können Nachrichten in ihrem Rudel löschen. Gelöscht wird nur weich: Es bleibt „Nachricht gelöscht“ stehen, Inhalt und Anhänge werden nach 30 Tagen endgültig entfernt.
  - Löschen moderierende Personen, sehen das die Autor:innen.
- AK7: **Anhänge**: bis 10 pro Nachricht, je ≤ 20 MB. Auswählen, im Web auch einfügen und hineinziehen; Bilder verkleinert die Web-App schon vor dem Hochladen.
  - Bilder werden serverseitig auf ≤ 2048 px verkleinert, als WebP gespeichert und von EXIF befreit. Mehrere Bilder erscheinen als Galerie.
  - **Großansicht**: blättern mit Pfeilen, Wischen und Pfeiltasten, ohne Sprung vom letzten zum ersten. Im Chat durch alle Bilder der Unterhaltung (älteste links; am ältesten auf dem Gerät lädt sie weiter vom Server), mit Name, Zeit und „Zur Nachricht springen“; bei Neuigkeit und Termin durch deren Bilder mit Zähler. Bilder aus Nachrichten, die der Chat zuklappt oder nicht mehr zeigt, fehlen auch hier, ebenso ausgeblendete (gemeldet oder noch nicht freigegeben); das eigene bleibt. Nach dem Melden kommt das nächste Bild.
  - **Originalgröße**: Vor dem Senden bzw. Anhängen lässt sich in Chat, Neuigkeiten und Terminen am Bild „Originalgröße“ einschalten (Standard aus, auf jedem Weg und Gerät gleich). Angezeigt wird weiter das verkleinerte Bild, das Original gibt es nur über „Herunterladen“: volle Auflösung im Ausgangsformat (JPEG, PNG, WebP; verlustfreies WebP als PNG), neu kodiert ohne Metadaten außer Farbprofil und Drehung. Über 10 MB oder 25 Megapixel bleibt es mit Hinweis beim verkleinerten Bild. Das Original zählt zum Speicher der Person (nächster Punkt) und teilt das Schicksal des Bildes (Melden, Ausblenden, Löschen, Kontolöschung). HEIC, GIF und animierte Bilder haben keins.
  - **Speicher je Person**: eine Grenze für alles zusammen, was eine Person hochlädt, unabhängig von Medienart (auch Videos), Weg und Qualität. Standard 2 GB, Vereins-Admins stellen 1 bis 1000 GB ein.
  - **Videos** (Modul, Standard aus; nur im Chat): Höchstdauer 30 Sekunden, Vereins-Admins stellen 10 Sekunden bis 5 Minuten und 1 bis 4 gleichzeitige Umwandlungen ein. Der Server wandelt sie nach dem Senden um (MP4/H.264, höchstens 720p und 30 Bilder/s, ohne Aufnahmeort) und löscht die Quelle; bis dahin steht „Video wird umgewandelt“ an der Nachricht, scheitert es, der Grund. Im Chat steht ein Standbild mit ▶ und Dauer, abgespielt wird nur auf Tippen. Die App nennt es überall „Video“ (Chat, Chat-Liste, Suche, Push, Mail), nie beim Dateinamen; der steht nur in der Auswahl vor dem Senden und an der heruntergeladenen Datei. Melden, Löschen und Speicher wie bei Bildern.
  - Dateien (PDF, Office, GPX, ZIP) bekommen ein Symbol mit Name und Größe. PDFs haben eine Vorschau der ersten Seite, GPX-Dateien eine Strecken-Karte (F-EVT-11 AK8).
- AK8: **Anpinnen**: Rudel-Admins können bis zu 5 Nachrichten pro Unterhaltung anpinnen; sie stehen unter „Infos“ und als Leiste oben.
- AK9: **Umfrage einfügen**: Mit `POLL_CREATE` lässt sich direkt aus dem Eingabefeld eine Umfrage anlegen (F-POLL).
- AK10: **Echtzeit**: Neue Nachrichten, Bearbeitungen, Löschungen und Reaktionen erscheinen bei allen Lesenden in < 1 s per WebSocket, ohne Neuladen.
- AK11: **Entwurf**: Eine nicht abgeschickte Eingabe bleibt pro Unterhaltung lokal gespeichert.
- AK12: **Lange Verläufe**: Ältere Nachrichten werden beim Hochscrollen nachgeladen (Cursor-Paging). Ein Sprung zu „erste ungelesene Nachricht“ und zurück nach unten ist möglich.

**F-CHAT-04: Lesestand**
- AK1: Pro Person und Unterhaltung wird die zuletzt gelesene Nachricht gespeichert. Daraus ergeben sich Ungelesen-Zähler und die Markierung „Neu“.
- AK2: Eine Unterhaltung gilt als gelesen, wenn sie geöffnet und bis unten gescrollt wurde.
- AK3: **Lesebestätigung**: Wer eine Nachricht geschrieben hat, sieht neben der Uhrzeit einen Doppelhaken mit bis zu zwei Namen und der Zahl der übrigen, auf Tipp alle, wenn die Zeile nicht schon alles sagt (am Rechner direkt an der Zeile), bei älteren eigenen Nachrichten über das Nachrichtenmenü. Keine Uhrzeiten. In der Direktnachricht zu zweit steht nur „Gelesen“. Zu fremden Nachrichten sieht niemand etwas, auch kein Admin.
- AK4: Alle übrigen stehen als eine Zahl da („noch nicht gelesen oder ohne Angabe“). Ob jemand nicht gelesen, die Bestätigung ausgeschaltet oder eine Seite die andere blockiert hat, ist nicht zu erkennen. Wer nur über eine nicht sichtbare private Gruppe mitliest, fehlt ganz.
- AK5: Zwei Schalter, beide Standard an: im Verein (Vereinskonfiguration `read_receipts`) und je Person (Ich). Wer sie für sich ausschaltet, erscheint nirgends und sieht selbst keine. Beides setzt der Server durch. Einschalten wirkt nur auf Nachrichten ab diesem Zeitpunkt, für beide Richtungen; beim Update gilt der Zeitpunkt der Migration.
- AK6: Nur online auf Abruf (`GET /messages/{id}/readers`). Der Lesestand anderer liegt nie auf einem Gerät. Ein einmaliger Hinweis auf „Heute“ führt zum Schalter.

**F-CHAT-05: Event-Chat**
- AK1: Gehört zu einem einzelnen **Termin**, nicht zur ganzen Serie: Jedes Mittwochstraining hat seinen eigenen Chat.
- AK2: Erscheint in der Chat-Liste als „Schwimmtraining · Mi 15.10.“. Nach dem Termin rutscht er nach 7 Tagen ohne Aktivität aus der Standardansicht (bleibt im Archiv und in der Suche).

**F-CHAT-06: Direktnachrichten**
- AK1: Eine Direktnachricht lässt sich aus einem Profil, aus der Teilnehmerliste oder über „Neue Nachricht“ mit Personenauswahl starten.
- AK2: Eine 1:1-Unterhaltung zwischen denselben zwei Personen gibt es nur einmal (wird wiederverwendet). Gruppen-Direktnachrichten haben einen optionalen Titel und lassen Personen hinzufügen und verlassen.
- AK3: Ich kann eine Person blockieren. Sie kann mir dann keine Direktnachrichten mehr schicken, und ihre Nachrichten in gemeinsamen Rudeln werden für mich zugeklappt.

**F-CHAT-07: Moderation**
- AK1: Jede Nachricht lässt sich melden; Ablauf und Bearbeitung der Meldungen stehen in F-CHAT-08.
- AK2: Rudel-Admins können Themen sperren (nur Lesen), Themen verschieben (in ein anderes Rudel, in dem sie ebenfalls Admin sind) und Nachrichten löschen. Umbenennen dürfen sie und wer das Thema angelegt hat.

**F-CHAT-08: Inhalte melden**
Als Mitglied will ich beleidigende, belästigende oder unpassende Inhalte melden können, ohne dass die gemeldete Person erfährt, wer gemeldet hat. Die Funktion ist außerdem Voraussetzung für die Freigabe in den App-Stores, die für Apps mit nutzergenerierten Inhalten Melden, Blockieren und verbindliche Verhaltensregeln verlangen.
- AK1: **Was sich melden lässt**: Nachrichten in allen Unterhaltungsarten (einschließlich Kommentaren zu Neuigkeiten), Neuigkeiten, Umfragen sowie Profile (Foto und freie Profiltexte).
- AK2: **Ablauf**:
  - Über das Kontextmenü (lange drücken bzw. „⋯“) „Melden“ wählen, dann einen Grund: Beleidigung oder Belästigung, Hass oder Diskriminierung, Drohung oder Gewalt, sexuelle Inhalte, persönliche Daten ohne Einwilligung, Spam oder Werbung, Sonstiges.
  - Dazu optional ein Freitext (≤ 500 Zeichen) und das Häkchen „Person außerdem blockieren“ (F-CHAT-06 AK3).
  - Nach dem Absenden bestätigt die App „Danke, die Meldung wird geprüft“, und der gemeldete Inhalt wird für die meldende Person sofort zugeklappt.
- AK3: **Anonymität**: Die gemeldete Person erfährt nicht, wer gemeldet hat. Die Prüfenden sehen die meldende Person, damit sie nachfragen können.
- AK4: **Zuständigkeit**:
  - Inhalte in Rudel-Unterhaltungen (Kanal, Thema, Event-Chat von Rudel-Terminen): die Rudel-Admins dieses Rudels.
  - Direktnachrichten, Fahrt-Chats, Neuigkeiten, Profile und Event-Chats vereinsweiter Termine: die Vereins-Admins.
  - Richtet sich die Meldung gegen eine:n Rudel-Admin dieses Rudels, geht sie direkt an die Vereins-Admins.
  - Ist eine Meldung nach **24 h** noch offen, wird sie zusätzlich an die Vereins-Admins eskaliert.
  - Kann niemand außer der gemeldeten Person entscheiden (sie ist die einzige Vereins-Admin), bleibt der Inhalt sichtbar. Die meldende Person erfährt das samt dem hinterlegten Kontakt des Vereins; die Meldung wartet, bis jemand anderes zuständig ist.
- AK5: **Prüfansicht**:
  - Gezeigt werden der gemeldete Inhalt mit Bearbeitungsverlauf, der Grund und die Zahl der Meldungen.
  - Bei Gruppen-Unterhaltungen sind je 5 Nachrichten davor und danach als Kontext sichtbar. Bei Direktnachrichten sehen die Prüfenden **nur** die gemeldete Nachricht.
  - Dazu kommt die Zahl früherer bestätigter Meldungen gegen dieselbe Person.
  - Prüfende sehen keine Inhalte, die sie sonst nicht sehen dürften; die Ausnahme ist allein der gemeldete Inhalt.
- AK6: **Entscheidungen**:
  - **Verwerfen** (kein Verstoß).
  - **Inhalt entfernen**: Moderationslöschung nach F-CHAT-03 AK6. Die Autor:in sieht den Hinweis „von der Moderation entfernt“ mit dem gewählten Grund.
  - **Verwarnen**: Die Person bekommt eine Nachricht vom Verein mit Grund.
  - **Schreibsperre**: 1, 7 oder 30 Tage, im Rudel (Rudel-Admins) oder vereinsweit (Vereins-Admins).
  - **App-Zugang sperren**: nur Vereins-Admins (F-ADM-05).
  - Mehrere Maßnahmen lassen sich kombinieren; jede braucht eine kurze Begründung.
- AK7: **Rückmeldung**: Die meldende Person erfährt das Ergebnis („Inhalt entfernt“ bzw. „kein Verstoß festgestellt“), aber keine Details zu Maßnahmen gegen andere.
- AK8: **Vorläufig zuklappen**: Melden **3 verschiedene** Personen denselben Inhalt, wird er bis zur Entscheidung für alle zugeklappt („Wird geprüft“). Die Schwelle ist in der Konfiguration änderbar, 0 schaltet das ab.
- AK9: **Missbrauchsschutz**: Dieselbe Person kann denselben Inhalt nur einmal melden. Pro Person sind höchstens 10 Meldungen am Tag möglich. Gehäufte unbegründete Meldungen sehen die Vereins-Admins in der Prüfansicht.
- AK10: **Verhaltensregeln**: Beim ersten Login und nach jeder Änderung der Regeln bestätigt jede Person die Verhaltensregeln des Vereins, eine kurze Seite, die der Vorstand festlegt. Ohne Bestätigung ist nur Lesen möglich. Verhaltensregeln und ein Kontakt für Meldungen sind in der App jederzeit erreichbar (Ich → „Hilfe & Regeln“).
- AK11: **Nachvollziehbarkeit**: Jede Entscheidung landet im Audit-Log (F-ADM-09). Aufbewahrung siehe § 10.4.

**F-CHAT-09: Selbstlöschende Nachrichten**
Als Mitglied will ich festlegen können, dass Nachrichten in einer Unterhaltung nach einer bestimmten Zeit verschwinden, damit nicht alles dauerhaft gespeichert bleibt.
- AK1: **Einstellung pro Unterhaltung**: Aus, 1 Tag, 7 Tage, 30 Tage, 90 Tage, 1 Jahr. Standard ist „Aus“. Vereins-Admins können in der Konfiguration einen anderen Standard für neue Direktnachrichten festlegen.
- AK2: **Wer einstellt**:
  - Direktnachricht: jede beteiligte Person.
  - Kanal und Thema: Rudel-Admins.
  - Event-Chat: wer den Termin bearbeiten darf (§ 4.3).
  - Fahrt-Chat: Fahrer:in.
  - Kommentare zu Neuigkeiten: Autor:in der Neuigkeit.
- AK3: **Sichtbarkeit**: Eine Änderung erscheint als Systemnachricht („… hat selbstlöschende Nachrichten auf 7 Tage gestellt“). Ist die Funktion an, zeigt die Kopfzeile der Unterhaltung ein Uhr-Symbol mit der Dauer.
- AK4: **Frist**:
  - Sie beginnt, wenn die Nachricht beim Server eingeht, und wird dabei an der Nachricht festgeschrieben (`expires_at`).
  - Eine geänderte Einstellung gilt nur für neue Nachrichten. Bearbeiten verlängert die Frist nicht.
- AK5: **Endgültiges Löschen**:
  - Spätestens 1 h nach Ablauf entfernt der Server die Nachricht mit Inhalt, Bearbeitungsverlauf, Anhängen, Reaktionen, Erwähnungen, Pin und Suchindex. Anders als beim Löschen nach F-CHAT-03 AK6 bleibt kein Platzhalter.
  - Die App blendet abgelaufene Nachrichten sofort lokal aus, auch offline. Die Geräte löschen sie beim nächsten Sync.
  - Antworten auf eine abgelaufene Nachricht zeigen „Nachricht nicht mehr verfügbar“; Glocke-Einträge dazu verlieren ihre Vorschau.
- AK6: **Meldungen**:
  - Wird eine Nachricht vor Ablauf gemeldet (F-CHAT-08), hält die Meldung eine Kopie von Inhalt und Anhängen für die Prüfung fest.
  - Für die Kopie gelten die Fristen für Meldungen (§ 10.4).
  - In der Unterhaltung verschwindet die Nachricht trotzdem planmäßig.
- AK7: **Grenzen**: Beim Einschalten weist die App kurz darauf hin, dass sich Inhalte vorher kopieren oder per Screenshot sichern lassen, dass bereits zugestellte Push-Benachrichtigungen auf Geräten stehen bleiben können und dass Backups abgelaufene Nachrichten noch bis zu 30 Tage enthalten (§ 10.4).

**F-CHAT-10: Live-Standort (Modul `live_location`, standardmäßig aus)**
Als Mitglied will ich bei einer Ausfahrt oder einem Lauf für begrenzte Zeit zeigen, wo ich bin, und sehen, wo die anderen sind.
- AK1: Nur in Termin-, Fahrt- und Direktchats (auch mit mehreren), nicht in Kanälen und Themen. Teilen darf, wer dort schreiben darf.
- AK2: Dauer: 15 Minuten, 1 Stunde, 8 Stunden, 1 Tag oder bis zum Ende des Termins (nur im Terminchat), höchstens 24 Stunden. Ein Streifen oben im Chat zeigt die Restzeit und „Beenden“, auf „Heute“ steht ein Hinweis, solange das Gerät teilt.
- AK3: Gespeichert wird nur der letzte Punkt (auf rund 11 m gerundet), nie ein Verlauf, auch nicht in Protokollen, Ereignissen, Backups oder im Sync. Beenden löscht ihn sofort, der Ablauf spätestens nach etwa einer Minute.
- AK4: Sehen kann ihn nur, wer den Chat gerade lesen darf. Wer den Chat verlässt, gesperrt oder deaktiviert wird oder sich abmeldet, teilt nicht mehr. Zwischen zwei Personen, von denen eine die andere blockiert hat, ist er in beiden Richtungen unsichtbar.
- AK5: Die App sendet nur, solange sie offen ist, nur vom Gerät, auf dem das Teilen begann (der Server nimmt von anderen nichts an), höchstens alle 15 Sekunden und nur bei Bewegung. Nach einem Neustart der App geht es weiter, solange die Freigabe gilt. Ist der Punkt älter, steht sein Alter dabei.
- AK6: Vor der Rückfrage des Systems erklärt die App, wofür. Ohne Erlaubnis steht da, wo man sie erteilt, und niemand gilt als „teilt“.
- AK7: Ohne Kartenkacheln eine Liste mit Entfernung und einem Link zur Karten-App.

**F-CHAT-12: Aus anderen Apps teilen**
Als Mitglied will ich in Fotos, Browser oder Dateien auf „Teilen“ tippen und den Inhalt in einen Chat geben.
- AK1: Die Seite `/share` zeigt, was geteilt wird, und in welchen Verein (den aktiven). Darunter stehen Suche und alle Chats, in die ich schreiben darf, in der Reihenfolge der Chat-Liste.
- AK2: Ein Tipp öffnet den Chat. Text und Link stehen im Eingabefeld, an einen vorhandenen Entwurf angehängt, Dateien liegen als Anhang bereit. Gesendet wird nur durch die Person.
- AK3: Arten, Größen und Anzahl der Dateien wie beim Anhängen (F-CHAT-03 AK7), mit denselben Meldungen. Ist das Modul „Anhänge“ aus, geht nur Text. Ohne Verbindung geht Text sofort, Dateien warten auf der Seite.
- AK4: Bis zum Senden bleibt der Inhalt auf dem Gerät und kommt nicht ins Protokoll; hochgeladen werden Dateien erst im gewählten Chat, wie beim Anhängen. Abbrechen, Verlassen der Seite und Abmelden verwerfen ihn, sonst verfällt er nach einer Stunde. Wer nicht angemeldet ist, macht nach der Anmeldung weiter.
- AK5: Web: `share_target` im Web-Manifest, das Formular nimmt der Service Worker an, nie der Server. Eine fremde Seite kann damit nur die Auswahl öffnen. Android: Activity für `SEND` und `SEND_MULTIPLE`, die keine eigenen Dateien der App annimmt. iOS: Share Extension mit App-Gruppe.

**F-CHAT-13: Vereins-Apps und eigene Seiten im Chat**
Als Mitglied will ich andere auf eine App des Vereins hinweisen, damit sie sie mit einem Tipp öffnen.
- AK1: Jede App hat oben rechts „Teilen“: in den Chat ihrer Gruppe (falls sie einer gehört und ich dort schreiben darf), in einen anderen Chat oder als Link. Text und Link kommen als Entwurf in den Chat, gesendet wird nur durch die Person. Ein Plugin kann den Dialog mit einem Textvorschlag öffnen (`ui.share`), aber nie selbst senden.
- AK2: Ein Link auf eine App erscheint in der Nachricht als Karte mit Symbol, Namen und Gruppe, auch wenn jemand die Adresse nur einfügt. Steht sie am Ende, ersetzt die Karte sie.
- AK3: Wer die App nicht nutzen darf, sieht „App des Vereins“ und „Für dich nicht freigegeben“, nie Namen oder Gruppe. Der Link gibt niemandem Zugriff.
- AK4: Links auf Seiten des eigenen Vereins (Termine, Neuigkeiten, Gruppen, Chats, Mitglieder, Vereinsseiten, Apps) öffnen in der App statt in einem neuen Fenster, auch in Beschreibungen und Neuigkeiten.

### 3.8 Umfragen und Terminfindung (`F-POLL`)

**F-POLL-01: Abstimmung**
- AK1: Frage (≤ 200 Zeichen), 2–20 Optionen, Einfach- oder Mehrfachauswahl, optional „Mitglieder dürfen Optionen ergänzen“.
- AK2: Optionen: Frist (Datum und Zeit, optional), anonym ja/nein, Ergebnisse sichtbar „sofort“, „nach eigener Stimme“ oder „nach Ende“.
- AK3: Die Umfrage erscheint als Nachricht in einer Unterhaltung (Kanal, Thema, Event-Chat, Direktnachricht). Die Abstimmung erfolgt direkt in der Nachricht, die Ergebnisse als Balken mit Anzahl und, wenn nicht anonym, mit Avataren.
- AK4: Die eigene Stimme lässt sich bis zur Frist ändern.
- AK5: Die Person, die die Umfrage angelegt hat, kann sie vorzeitig beenden und wieder öffnen.

**F-POLL-02: Terminfindung**
- AK1: Optionen sind Datum bzw. Datum mit Zeit bzw. Zeitspannen, als Tabelle mit Auswahl im Kalender.
- AK2: Antworten pro Option: **Ja / Wenn nötig / Nein**.
- AK3: Die Ergebnis-Matrix (Personen × Optionen) markiert die beste Option.
- AK4: Aus der gewählten Option lässt sich mit einem Klick ein Termin anlegen: Das Formular wird mit Titel und Zeit vorbelegt. Alle, die mit „Ja“ geantwortet haben, können optional direkt als „Dabei“ vorgemerkt werden; sie werden benachrichtigt und müssen nichts bestätigen.

**F-POLL-03: Erinnerung**
- AK1: Optional erhalten alle, die noch nicht abgestimmt haben, 24 h vor der Frist eine Erinnerung.

**F-POLL-04: Übersicht und Auswertung**
- AK1: Eine Seite „Umfragen“ (`/chats/polls`) zeigt alle Umfragen, die ich sehe und die auf dem Gerät liegen (90 Tage), offene zuerst, dann beendete. Sie ist über die Chats und den Kasten auf „Heute“ erreichbar; ein Tipp führt zur Umfrage in ihrer Unterhaltung.
- AK2: Wer die Umfrage angelegt hat, sieht „Wer fehlt noch?“ mit Namen: Personen, die die Unterhaltung lesen können und im Verein sichtbar sind. Wer nur über eine Gruppe dazugehört, die die fragende Person nicht sieht, fehlt in Namen und Zahl.
- AK3: Wer sie angelegt hat, speichert das Ergebnis als CSV: Personen × Optionen mit Summen. Der Export steht im Audit-Log.
- AK4: Anonyme Umfragen und geheime Wahlen nennen weder in der App noch in der API noch im Export Namen, nur Summen. Bei „nach Ende“ und bei geheimen Wahlen gibt es beides erst nach dem Ende, bei „nach eigener Stimme“ den Export erst nach der eigenen Stimme.

### 3.9 Neuigkeiten (`F-NEWS`)

**F-NEWS-01: Neuigkeit schreiben**
Als Person mit `NEWS_POST` (Standard: Vorstand in „Alle Mitglieder“, Rudel-Admins im eigenen Rudel) schreibe ich eine Ankündigung.
- AK1: Titel (≤ 120 Zeichen), Text (Markdown-light wie im Chat, F-CHAT-03 AK1, dazu Überschriften mit `# ` und Links mit eigenem Text `[Text](Adresse)`; ≤ 10.000 Zeichen), bis zu 10 Bilder, Anhänge, Zielgruppe (Verein oder ein bzw. mehrere Rudel).
- AK2: Optionen:
  - „Oben anheften bis Datum“;
  - „Wichtig“: wird zusätzlich per Mail sofort an die Zielgruppe verschickt, auch an Personen, die Sofort-Mails abgeschaltet haben; nur für Vereinsrollen mit Freigabe und mit eigener Bestätigung „an 380 Personen senden?“. Ein optionales Ende (`important_until`, ohne Angabe 14 Tage ab Veröffentlichung) legt fest, bis wann sie oben auf „Heute“ steht und als wichtig hervorgehoben ist; es lässt sich auch danach noch ändern;
  - „Kommentare erlaubt“.
- AK3: Neuigkeiten lassen sich als Entwurf speichern und zeitgesteuert veröffentlichen.

**F-NEWS-02: Neuigkeiten lesen**
- AK1: Die Startseite zeigt höchstens drei Neuigkeiten meiner Zielgruppen (F-HOME AK4). Ein eigener Feed (über Heute › „Alle“ und Verein › Neuigkeiten) lässt sich nach Rudeln filtern.
- AK2: Reaktionen (Emojis, höchstens eine pro Person wie in F-CHAT-03 AK3) und Kommentare (als Unterhaltung, F-CHAT-01).
- AK3: Neuigkeiten erscheinen im Mail-Digest (F-NOT-03).
- AK4: Löschen können sie die verfassende Person und Vereins-Admins; fremde Löschungen stehen im Protokoll.

### 3.10 Suche (`F-SRCH`)

**F-SRCH-01: Globale Suche**
- AK1: Ein Suchfeld steht oben auf der Startseite, im Chats-Tab und als Lupe in jeder Kopfzeile. Am Desktop öffnet `/` die Suche.
- AK2: Die Suche läuft schon beim Tippen (ab 2 Zeichen, mit 150 ms Verzögerung). Ergebnisse kommen in < 100 ms serverseitig, gruppiert nach **Termine, Nachrichten, Themen, Personen, Rudel, Mitfahrten, Neuigkeiten, Dateien**. Streckennamen (F-EVT-11) zählen zum Termin.
- AK3: Sie toleriert Tippfehler („schwimen“ findet „Schwimmen“) und deutsche Wortformen und Komposita, soweit Meilisearch das kann. Synonyme werden von Admins gepflegt (z. B. Rad = Radsport = Velo, Tri = Triathlon, SLL = Skilanglauf). Wortteile („training“ in „Schwimmtraining“) finden Gerät und Server gleich, sie stehen hinter den Wortanfängen. Kommt das Suchwort selbst nicht vor, sagt der Treffer, warum er dasteht (Synonym, ähnlich geschrieben, ähnlich).
- AK4: Facetten bzw. Filter: Typ, Rudel, Zeitraum (kommend, letzte 30 Tage, Jahr), von Person.
- AK5: Treffer zeigen hervorgehobene Ausschnitte. Ein Tipp springt an die Stelle: zur Nachricht im Verlauf (mit Hervorhebung), zum Termin, ins Profil.
- AK6: **Berechtigungen:** Es werden **nur** Inhalte gefunden, die die suchende Person auch öffnen dürfte. Das wird serverseitig erzwungen (§ 8.5); Grenzfälle wie Rudelaustritt oder Sichtbarkeitsänderung greifen spätestens nach 60 s.
- AK7: Die letzten Suchen werden pro Gerät lokal gespeichert und lassen sich löschen.

**F-SRCH-02: Semantische Suche (später, optional)** (Stand 0.9.1: umgesetzt, abschaltbar; SPEC-v2 § 6.2)
- Hybrid-Suche mit Embeddings („Wer fährt zum Langlauf?“ findet „Mitfahrt Waldau“), abschaltbar per Konfiguration. Das Embedding-Modell bzw. der Anbieter wird erst bei Einführung festgelegt; Datenschutz siehe § 10.

### 3.11 Benachrichtigungen (`F-NOT`)

**F-NOT-01: Kanäle**
- **Glocke in der App**: Liste aller Benachrichtigungen mit Gelesen-Status und Ungelesen-Badge. „Alle als gelesen markieren“ ist möglich. Einträge verfallen nach 90 Tagen.
- **Web-Push**: VAPID-basiert; auf iOS ab 16.4 nur bei installierter PWA. Ein Tipp öffnet die Ziel-Seite. Pro Gerät ein Abo, verwaltbar unter Ich › Geräte.
- **Mail sofort**: für Ereignisse mit hoher Priorität (§ 5).
- **Mail-Digest**: täglich oder wöchentlich (Montag), je Person zu einer festen Minute zwischen 07:00 und 08:00, oder aus. Enthält:
  - meine Termine der nächsten 7 Tage mit Zusage-Status und offenen Zusagen;
  - neue Termine in meinen Rudeln;
  - Neuigkeiten;
  - ungelesene Unterhaltungen (Zahl pro Unterhaltung und die erste Zeile);
  - offene Umfragen.
- Bündelung: Mehrere Push-Nachrichten derselben Unterhaltung innerhalb von 2 Minuten werden zu einer zusammengefasst („3 neue Nachrichten in Rennrad-Kanal“).

**F-NOT-02: Einstellungen**
- AK1: Global gibt es pro Ereignistyp die Kanäle Push, Mail sofort und Glocke als Matrix mit den Standardwerten aus § 5.
- AK2: Pro Unterhaltung: „Alles“ / „Nur Erwähnungen“ / „Stumm“.
- AK3: Pro Rudel: Standard für neue Themen, also abonnieren oder nicht.
- AK4: Pro Event: „Benachrichtige mich über neue Termine dieser Serie“ (Standard: aus) und „Erinnere mich vor Terminen mit Zusage“ (Standard: 2 h vorher per Push, einstellbar).

**F-NOT-03: Mails**
- AK1: Mails sind mobil gut lesbar und tragen Vereinsdesign. Jede Mail hat einen Link „Einstellungen ändern“ und einen Ein-Klick-Abmeldelink für den jeweiligen Mailtyp (`List-Unsubscribe` + `List-Unsubscribe-Post`).
- AK2: Absender ist `Sportverein Beispiel <noreply@verein.example.org>`, `Reply-To` ist nicht gesetzt. Antworten per Mail sind in v1 nicht möglich.
- AK3: Unzustellbare Adressen werden nach 3 harten Fehlern pro Adresse pausiert und den Admins gemeldet.

**F-NOT-04: Ruhezeiten**
- AK1: Pro Person gibt es eine Ruhezeit (Standard 22:00–07:00), in der kein Push kommt. Ausnahmen: „nachgerückt von der Warteliste“ und „Termin heute abgesagt“, wenn der Termin innerhalb der nächsten 12 h liegt.

**F-NOT-05: Erinnerungen**
- AK1: Vor Terminen mit eigener Zusage „Dabei“ kommt eine Erinnerung (Standard: 2 h vorher), mit Ort und gegebenenfalls Mitfahrt-Info.
- AK2: Verantwortliche bekommen 24 h vor einem Termin mit Mindestteilnehmerzahl eine Info, wenn die Mindestzahl noch nicht erreicht ist.

### 3.12 Kalender-Anbindung (`F-CAL`)

**F-CAL-01: Persönliches iCal-Abo**
- AK1: Unter Ich › Einstellungen › Kalender-Abo gibt es eine persönliche, geheime URL `webcal://app.verein.example.org/ical/<token>.ics`, mit Knöpfen „In Apple Kalender öffnen“, „Zu Google Kalender hinzufügen“ und „Link kopieren“.
- AK2: Inhalt wählbar:
  - „nur meine Zusagen“ (Standard);
  - „alle Termine meiner Rudel“;
  - optional zusätzlich Termine aus einzelnen gewählten Rudeln.
- AK3: Zeitraum: 3 Monate zurück bis 12 Monate voraus. Serien werden als **einzelne VEVENTs** ausgegeben (robuster als RRULE in den verschiedenen Kalender-Apps). Abgesagte Termine erscheinen mit `STATUS:CANCELLED` und dem Grund im Titel.
- AK4: Jedes VEVENT enthält: UID (stabil = Termin-ID), Titel, Ort, Beschreibung (gekürzt und mit Link zum Termin in der App), Zusage-Status im Titel-Präfix (z. B. „✓“ bzw. „?“) bei der Auswahl „alle Termine“.
- AK5: Den Token kann ich nach Rückfrage neu erzeugen (der alte wird sofort ungültig) oder das Abo beenden. Nach Austritt sind die Tokens ungültig.
- AK6: Die Antwort wird gecacht (ETag, 5 min); die URL ist rate-limitiert.

**F-CAL-02: Vereinskalender in Google Workspace**
- AK1: Pro Abteilung gibt es einen Google-Kalender im Vereins-Workspace (konfigurierbar, alternativ ein gemeinsamer). Termine mit Sichtbarkeit „Verein“ oder in **offenen** Rudeln werden dorthin übertragen. Private Rudel und private Termine werden **nie** übertragen.
- AK2: Die Übertragung geht in eine Richtung (App → Google), läuft binnen 5 min nach einer Änderung und umfasst Anlegen, Ändern, Absagen (als abgesagtes Ereignis bzw. Titel-Präfix „ABGESAGT“) und Löschen.
- AK3: Die Beschreibung enthält einen Link zur App. Teilnehmernamen werden nicht übertragen.
- AK4: Manuelle Änderungen im Google-Kalender werden beim nächsten Abgleich überschrieben (Hinweis in der Kalenderbeschreibung).

**F-CAL-03: Kalender für die Vereinswebsite**
- AK1: Ein Vereins-Admin legt unter Verwaltung › Kalender für die Website einen Kalender an (Überschrift, Zeitraum bis 366 Tage, Gruppen, Ort ja/nein, Farben, erlaubte Websites) und bekommt Vorschau, Code zum Einbetten, öffentliches Kalender-Abo und direkten Link. Standard: kein Kalender, nichts ist öffentlich.
- AK2: Auswahl wie beim Bildschirm im Vereinsheim (eine Datenbankfunktion, `cf_public_occurrences`): Termine für den ganzen Verein und die ausdrücklich gewählter, nicht privater Gruppen. Auf Wunsch nur die der gewählten Gruppen (Standard aus, mindestens eine Gruppe); wird die letzte privat, ist der Kalender leer.
- AK3: Nach außen gehen nur Titel, Zeit, Ortsname, Gruppe, Abteilung und Absage. Nie Personen, Zahlen, Beschreibung, Absagegrund, Links, Koordinaten, Videotreffen oder die ID des Termins.
- AK4: Der Link lässt sich erneuern, abschalten und wieder einschalten. Gespeichert ist nur seine Prüfsumme; ein unbekannter, alter oder abgeschalteter Link antwortet immer gleich mit 404. Jede Änderung steht im Audit-Log.
- AK5: `GET /embed/calendar/{token}` rendert der Server in Vereinsfarben, hell und dunkel, deutsch und englisch, ab 320 px, ohne Skript, Cookie und Inhalte Dritter; `GET /embed/calendar/{token}.ics` liefert dieselben Termine. Beide mit ETag, 5 min Cache und Grenze je Anschluss.
- AK6: Nur diese Seite darf in fremde Seiten eingebettet werden, wahlweise nur in eingetragene Websites (`frame-ancestors`).

### 3.13 Startseite (`F-HOME`)

Stand 2026-12-22. Die Seite heißt „Heute“ und
beantwortet: Was steht als Nächstes an, und wo fehlt meine Antwort? Leere Abschnitte erscheinen nicht; alles kommt aus der
lokalen Datenbank.

- AK1: **Hinweise** ganz oben: Verhaltensregeln, eine wichtige Neuigkeit (bis zu ihrem Ende, F-NEWS-01 AK2, oder bis sie auf diesem
  Gerät gelesen oder ausgeblendet ist, danach als Zeile unter „Aus dem Verein“) und einmalig, wo Kalender, Gruppen und Mitglieder stehen.
- AK2: **Tage**: Heute, Morgen, diese und nächste Woche der Reihe nach, zugesagte und offene Termine gemeinsam, höchstens acht;
  eigene von heute und morgen fallen nie weg. Nur der nächste Termin trägt die große Uhrzeit, nur der nächste offene das
  große Antwortfeld. Abgesagte Termine mit meiner Zusage bleiben durchgestrichen an ihrer Stelle.
- AK3: **Offene Antworten**: Termine der nächsten 14 Tage ohne meine Antwort, bei denen ich vermutlich gemeint bin:
  Einzeltermine meiner Gruppen, Serien mit einer Zusage in den letzten acht Wochen, private Einladungen und Termine, für die ich
  verantwortlich bin. Bald endende Anmeldungen gehen bei der Auswahl vor. Zusagen und Absagen geht in der Zeile, „Rückgängig“ acht
  Sekunden lang, auch ohne Netz. Geht die App vorher in den Hintergrund, wird die Seite verborgen oder gewechselt, gilt die
  Antwort sofort, ebenso beim Vereinswechsel und beim Abmelden. Abmelden sendet zuerst; geht das nicht, fragt die App nach,
  bevor sie Ungesendetes verwirft. Ist der Termin voll und hat eine Warteliste, heißt der Knopf „Warteliste“. „Alle offenen“ öffnet den Kalender mit dem Filter „Ohne Antwort“.
- AK4: **Aus dem Verein**: höchstens drei Zeilen, angeheftete und wichtige Neuigkeiten zuerst, sonst das Neueste der letzten 30 Tage: neue
  Termine, Gespräche an Terminen (die letzten zwei Kommentare, je zwei Zeilen) und Neuigkeiten. „Alle“ öffnet `/activity`, dort
  auch neue Umfragen. Je Termin eine Zeile, eine Serie zählt einmal, ab vier neuen Terminen derselben Person, Gruppe und desselben Tages
  steht eine Zeile mit der Anzahl. Nie dabei: private Nachrichten, Gruppenchats, einzelne Zu- und Absagen, stumme Gespräche,
  Termine und Kommentare blockierter Personen und Gruppen, in denen ich nicht bin, auch nicht für Vereins-Admins. Keine Zahl, keine Mitteilung. Termine
  anderer Gruppen mit Terminvorschau zeigt die Seite nur auf Wunsch (je Gerät, Standard aus).
- AK5: **Offene Umfragen**, bei denen ich noch nicht abgestimmt habe, unter den Antworten; „Umfragen“ führt zu allen (F-POLL-04).
- AK6: **Apps**: höchstens drei Karten aus Integrationen, und nur solche mit Knopf oder an mich persönlich; die übrigen unter „Verein“ › Apps.
- AK7: Am Desktop (ab 1200 px Fensterbreite) zwei Spalten unter den Hinweisen: links AK2, AK3 und AK5, rechts AK4 und AK6; der Titel grüßt mit dem
  Anzeigenamen.
- AK8: Steht nichts an, führt ein Knopf zum Kalender, ohne eigene Gruppe zusätzlich „Gruppen entdecken“.

### 3.14 Administration (`F-ADM`)

Der Admin-Bereich ist in der App (Route `/admin`) für Vereins-Admins erreichbar. Einzelne Rudel-Admin-Funktionen liegen in der jeweiligen Rudel-Seite.

- **F-ADM-01 Rudel und Abteilungen**: Rudel anlegen, bearbeiten, archivieren; Abteilungen benennen und sortieren; Abteilungs-Rudel festlegen (F-RUD-04).
- **F-ADM-02 Vereinsrollen**: Rollen anlegen, umbenennen und löschen und Mitgliedern zuweisen; Rolle als „im Profil sichtbar“ und als Ansprechperson (F-MEM-06) markieren; Reihenfolge festlegen. Die Seite einer Rolle zeigt unter „Was darf diese Rolle?“ ihre Rechte in Gruppen, Apps, Plugins und persönlichen Zugängen sowie „Wichtig“, mit dem Weg zur Stelle, wo man sie ändert. Private Gruppen, in denen die Admin-Person nicht ist, zählen ohne Namen.
- **F-ADM-03 easyVerein-Abgleich**: Status und Zeitpunkt des letzten Laufs, Bericht (neu, geändert, deaktiviert, Konflikte), „Jetzt abgleichen“, Probelauf mit Vorschau. Intervall: einstellbar (stündlich, alle 6 Stunden, täglich; Standard täglich).
- **F-ADM-04 Konflikte**:
  - Liste der E-Mail-Konflikte (mehrere Treffer, keine E-Mail, abgelehnte Anmeldungen der letzten 30 Tage).
  - Ein Konflikt wird manuell aufgelöst, indem eine Zitadel-Identität einem Mitglied zugeordnet wird; diese Zuordnung ist ein protokolliertes Override.
- **F-ADM-05 Mitglieder**: Suche, Status (aus easyVerein, nur lesbar), Rollen, Rudel, letzte Anmeldung, Sitzungen beenden, App-Zugang sperren (zusätzlich zu easyVerein, z. B. bei Missbrauch).
- **F-ADM-06 Meldungen**: Warteschlange aller Meldungen (F-CHAT-08) mit Filtern (offen, eskaliert, erledigt; nach Rudel und Grund) und den Entscheidungen aus F-CHAT-08 AK6. Offene Meldungen zeigen, wie lange sie schon warten. Rudel-Admins sehen dieselbe Ansicht, beschränkt auf ihre Rudel, auf der Rudel-Seite. Außerdem pflegen Vereins-Admins hier den Text der Verhaltensregeln (F-CHAT-08 AK10).
- **F-ADM-07 Orte**: Vereinsorte pflegen (F-EVT-09).
- **F-ADM-08 Suche**: Synonyme pflegen; Neuindizierung anstoßen.
- **F-ADM-09 Audit-Log**:
  - Protokolliert werden alle Admin-Aktionen, Rechte-Änderungen, Sichtbarkeitsänderungen, Moderationslöschungen und Konflikt-Overrides, jeweils mit Wer, Was, Wann und Vorher/Nachher.
  - Nur Vereins-Admins können es lesen. Aufbewahrung 2 Jahre.
- **F-ADM-10 Systemhinweise**: Hinweisbanner für alle setzen, z. B. „Wartung heute 22 Uhr“.
- **F-ADM-11 Vereins-Admins**: Eine eigene Seite erklärt das Recht, nennt alle Vereins-Admins, ernennt weitere und legt je Person fest, ob sie unter „Hilfe zur App“ (F-MEM-06) steht. Die letzte sichtbare Person dort lässt sich nicht ausblenden. Vereins-Admin ist ein Recht und keine Vereinsrolle.

---

## 4. Rechte-Matrix

### 4.1 Grundregeln

1. **Sehen** setzt Zugriff auf den Kontext voraus:
   - Rudel-Inhalte sieht, wer Rudel-Mitglied ist (bei offenen Rudeln auch Nicht-Mitglieder lesend, F-RUD-03).
   - Termine gemäß Sichtbarkeit (F-EVT-07).
   - Direktnachrichten nur die Beteiligten.
2. **Vereins-Admins** haben alle Verwaltungsrechte, aber **keinen** Lesezugriff auf private Rudel, Direktnachrichten und private Termine, an denen sie nicht beteiligt sind.
3. **Rudel-Admins** haben in ihrem Rudel implizit alle Capabilities und Moderationsrechte.
4. Alle Prüfungen laufen zentral in `server/clubforge/authz.py` (Policy-Funktionen wie `can(member, action, resource)`), und es gibt Tests für jede Zeile der Matrix.

### 4.2 Capabilities pro Rudel (Standardwerte)

| Capability | „Alle Mitglieder“ | Abteilungs-Rudel | normale offene Rudel | private Rudel |
|---|---|---|---|---|
| `EVENT_CREATE` | Vorstand | Rudel-Admins + Trainer:innen | alle Mitglieder | alle Mitglieder |
| `TOPIC_CREATE` | Vorstand | alle Mitglieder | alle Mitglieder | alle Mitglieder |
| `CHANNEL_POST` | Vorstand | alle Mitglieder | alle Mitglieder | alle Mitglieder |
| `POLL_CREATE` | Vorstand | alle Mitglieder | alle Mitglieder | alle Mitglieder |
| `NEWS_POST` | Vorstand | Rudel-Admins | Rudel-Admins | Rudel-Admins |
| `MENTION_ALL` | Vorstand | Rudel-Admins | Rudel-Admins | Rudel-Admins |

### 4.3 Aktionen

Legende: ✓ = erlaubt, (C) = laut Capability, (eig.) = nur eigene, – = nicht erlaubt.

| Aktion | Mitglied | Verantwortliche:r (Termin) | Rudel-Admin | Vereins-Admin |
|---|---|---|---|---|
| Offenem Rudel beitreten / austreten | ✓ | | ✓ | ✓ |
| Rudel anlegen | – | | – | ✓ |
| Rudel-Einstellungen, Capabilities | – | | ✓ | ✓ |
| Rudel-Sichtbarkeit / Abteilung ändern | – | | – | ✓ |
| Mitglieder ins Rudel holen / entfernen | – | | ✓ | ✓ |
| Termin anlegen | (C) | | ✓ | ✓ |
| Termin bearbeiten / absagen | (eig.) | ✓ | ✓ | ✓ |
| Sichtbarkeit eines Termins ändern | (eig.) | – | ✓ | ✓ |
| Zusage für sich | ✓ | ✓ | ✓ | ✓ |
| Zusage für andere setzen | – | ✓ | ✓ | – |
| Teilnehmerliste exportieren | – | ✓ | ✓ | – |
| Mitfahrt anbieten / mitfahren | ✓ | ✓ | ✓ | ✓ |
| Mitfahrende entfernen | (eig. Fahrt) | – | – | – |
| Strecke (GPX) an Termin hängen / ändern | (eig.) | ✓ | ✓ | ✓ |
| Thema anlegen | (C) | | ✓ | (C)¹ |
| Im Kanal schreiben | (C) | | ✓ | (C)¹ |
| Nachricht bearbeiten | (eig.) | | (eig.) | (eig.) |
| Nachricht löschen | (eig.) | | ✓ im Rudel | ✓ nach Meldung |
| Thema sperren / verschieben / anpinnen | – | | ✓ | ✓¹ |
| Selbstlöschende Nachrichten einstellen (F-CHAT-09 AK2) | (eig.)³ | ✓ Event-Chat | ✓ im Rudel | ✓¹ |
| Umfrage anlegen | (C) | | ✓ | (C)¹ |
| Inhalt melden | ✓ | ✓ | ✓ | ✓ |
| Meldungen prüfen und entscheiden | – | – | ✓ im Rudel² | ✓ |
| Schreibsperre verhängen | – | – | ✓ im Rudel | ✓ vereinsweit |
| Neuigkeit schreiben | (C) | | (C)⁴ | (C)¹ |
| „Wichtig“-Mail an alle | – | | – | nur mit Rolle „Vorstand“ |
| Rollen vergeben | – | | – | ✓ |
| easyVerein-Abgleich, Konflikte | – | | – | ✓ |
| Audit-Log lesen | – | | – | ✓ |

¹ Gilt nur in Rudeln, deren Mitglied die Person ist; Vereins-Admin-Rechte geben keinen Lesezugriff auf fremde private Rudel.

² Außer bei Meldungen gegen Rudel-Admins dieses Rudels; die gehen an die Vereins-Admins (F-CHAT-08 AK4). Für das Prüfen gemeldeter Inhalte gilt die Ausnahme aus F-CHAT-08 AK5.

³ In Direktnachrichten, an denen die Person beteiligt ist, im Chat der eigenen Fahrt, im Event-Chat eigener Events und in den Kommentaren eigener Neuigkeiten.

⁴ Bearbeiten und Löschen einer Neuigkeit darf nur die verfassende Person, löschen auch Vereins-Admins. Rudel-Admins entfernen Inhalte über die Moderation (F-CHAT-08).

---

## 5. Benachrichtigungs-Matrix

Legende: **P** = Push, **M** = Mail sofort, **D** = im Digest, **G** = Glocke. Die Werte sind Standardwerte; jede Person kann sie ändern (F-NOT-02). Priorität **hoch** bedeutet, dass die Benachrichtigung die Ruhezeit nach F-NOT-04 durchbricht, wenn sie zeitkritisch ist.

| Ereignis | Empfänger | P | M | D | G | Prio |
|---|---|---|---|---|---|---|
| Neuer Termin im Rudel (Einzeltermin oder neue Serie) | Rudel-Mitglieder | – | – | ✓ | ✓ | normal |
| Termin geändert (Zeit oder Ort) | Zusage dabei / vielleicht / Warteliste, Mitfahrende | ✓ | ✓ wenn < 48 h | – | ✓ | normal |
| Termin abgesagt | Zusage dabei / vielleicht / Warteliste, Mitfahrende | ✓ | ✓ | – | ✓ | hoch wenn < 12 h |
| Absage zurückgenommen | wie oben | ✓ | – | – | ✓ | normal |
| Nachgerückt von der Warteliste | Betroffene:r | ✓ | ✓ | – | ✓ | hoch |
| Erinnerung vor Termin | Zusage dabei | ✓ | – | – | – | normal |
| Mindestteilnehmer nicht erreicht (24 h vorher) | Verantwortliche | ✓ | – | – | ✓ | normal |
| Späte Absage: von „Dabei“ auf „Nicht dabei“ in den letzten 24 h vor Beginn (gemeldet nach 2 min ohne weiteren Wechsel, je Termin gebündelt; nicht bei abgesagten Terminen, nicht an die absagende oder eintragende Person) | Verantwortliche | ✓ | – | – | ✓ | normal |
| Zusage entfernt (Mitglied ausgetreten, § 10.4) | Verantwortliche | ✓ | – | – | ✓ | normal |
| Zusage für mich gesetzt (durch andere) | Betroffene:r | ✓ | – | – | ✓ | normal |
| Zusage hat nicht geklappt (voll, Frist abgelaufen, Termin abgesagt oder weg, Gäste passen nicht oder Warteliste statt „Dabei“), auch offline gesendet | Person selbst (nur eigene Zusage) | ✓ nach 2 min, wenn auf dem Gerät nicht gesehen | ✓ wenn < 48 h (ebenso nach 2 min, wenn nicht gesehen) | – | ✓ | hoch wenn < 12 h |
| Als Verantwortliche:r eingetragen | Betroffene:r | ✓ | ✓ | – | ✓ | normal |
| Neue Mitfahrt zu meinem Termin | Zusage dabei ohne eigene Fahrt | – | – | ✓ | ✓ | normal |
| Jemand fährt bei mir mit / steigt aus | Fahrer | ✓ | – | – | ✓ | normal |
| Fahrt geändert | Mitfahrende | ✓ | – | – | ✓ | normal |
| Fahrt abgesagt / ich wurde entfernt | Mitfahrende | ✓ | ✓ | – | ✓ | hoch wenn < 12 h |
| Neue Nachricht in abonnierter Unterhaltung | Abonnent:innen | ✓ (gebündelt) | – | ✓ | – | normal |
| Neue Direktnachricht | Beteiligte | ✓ | – | ✓ | – | normal |
| @Erwähnung / Antwort auf meine Nachricht | Betroffene:r | ✓ | ✓ wenn 24 h ungelesen | ✓ | ✓ | normal |
| Reaktion auf meine Nachricht | Autor:in | – | – | – | ✓ (gebündelt) | niedrig |
| Neue Umfrage in abonnierter Unterhaltung | Abonnent:innen | ✓ | – | ✓ | ✓ | normal |
| Umfrage-Erinnerung (24 h vor Frist) | wer nicht abgestimmt hat | ✓ | – | – | ✓ | normal |
| Neue Neuigkeit | Zielgruppe | ✓ | – | ✓ | ✓ | normal |
| Neuigkeit „Wichtig“ | Zielgruppe | ✓ | ✓ (immer) | – | ✓ | normal |
| Geplante Neuigkeit nicht veröffentlicht (Berechtigung fehlt) | Autor:in | – | – | – | ✓ | normal |
| Beitrittsanfrage | Rudel-Admins | ✓ | – | – | ✓ | normal |
| Beitritt bestätigt / abgelehnt, ins Rudel geholt | Betroffene:r | ✓ | – | – | ✓ | normal |
| Strecke an einem Termin hinzugefügt oder geändert | Zusage dabei | ✓ wenn < 24 h | – | – | ✓ | normal |
| Neue Meldung | zuständige Rudel-Admins bzw. Vereins-Admins (F-CHAT-08 AK4) | ✓ | ✓ | – | ✓ | normal |
| Meldung seit 24 h offen (Eskalation) | Vereins-Admins | ✓ | ✓ | – | ✓ | normal |
| Ergebnis meiner Meldung | meldende Person | – | – | – | ✓ | niedrig |
| Inhalt von der Moderation entfernt, Verwarnung oder Sperre | Betroffene:r | ✓ | ✓ | – | ✓ | normal |
| Abgleich-Konflikt / Abgleich fehlgeschlagen | Vereins-Admins | – | ✓ | – | ✓ | normal |

---

## 6. Datenmodell

PostgreSQL 17. Alle IDs sind UUIDv7 (zeitlich sortierbar), Zeitpunkte `timestamptz`, und jede Tabelle hat `created_at` und `updated_at`. Gelöscht wird nur weich mit `deleted_at`, wo angegeben. Die Namen sind englisch (Code-Konvention), die Oberfläche deutsch.

### 6.1 Übersicht (ER)

```
department 1─n rudel n─m member (rudel_membership: role member|admin)
member n─m club_role (member_role)
rudel 1─n rudel_capability_grant (capability, subject_type, subject_id)

event n─m rudel (event_rudel)            event 1─n occurrence
event n─m member (event_responsible)     occurrence n─m member (occurrence_responsible, override)
occurrence 1─n commitment ─┐ guest (commitment_guest)
occurrence 1─n ride 1─n ride_passenger
occurrence 1─0..1 conversation(kind=EVENT)   ride 1─0..1 conversation(kind=RIDE)

conversation 1─n message 1─n attachment / reaction / mention
conversation n─m member (conversation_participant: read state, notify level)
poll 1─n poll_option 1─n poll_vote ; message 0..1─1 poll
news_post 1─1 conversation(kind=NEWS)
notification, push_subscription, notification_pref, ical_token
easyverein_member (Spiegel) 1─1 member ; member_email n─1 member ; identity_link
audit_log, report, place, search_synonym, sync_run, sync_conflict
```

### 6.2 Tabellen

**Mitglieder und Identität**

| Tabelle | Wichtige Spalten | Hinweise |
|---|---|---|
| `member` | `id`, `easyverein_id` (unique), `first_name`, `last_name`, `display_name`, `status` (`active`/`inactive`/`blocked`), `joined_year`, `avatar_file_id`, `zitadel_sub` (unique, nullable), `last_seen_at`, `anonymized_at` | `status` kommt aus easyVerein; `blocked` ist eine Sperre in der App |
| `member_email` | `member_id`, `email_normalized`, `source` (`primary`/`company`/`company_invoice`/`private`/`workspace`), `priority` | Grundlage der Login-Zuordnung (§ 8.2); Index auf `email_normalized` |
| `member_department` | `member_id`, `department_id` | aus easyVerein |
| `member_profile_field` | `member_id`, `field` (enum), `value` (jsonb), `visibility` (`nobody`/`members`/`my_rudel`), `origin` (`self`/`source`) | optionale Felder mit Freigabe; `source` = aus der Mitgliederquelle, nur lesbar |
| `consent_log` | `member_id`, `field`, `old_visibility`, `new_visibility`, `at` | Nachweis der Einwilligung |
| `club_role`, `member_role` | `name`, `description`, `show_in_profile` | Vorstand, Trainer:in … |
| `session` | `id`, `member_id`, `user_agent`, `ip_prefix`, `created_at`, `last_used_at`, `expires_at`, `revoked_at` | BFF-Sitzungen (§ 8.1) |
| `identity_override` | `zitadel_sub`, `member_id`, `by_admin`, `reason` | manuelle Konfliktauflösung |

**Rudel**

| Tabelle | Wichtige Spalten | Hinweise |
|---|---|---|
| `department` | `id`, `name`, `easyverein_key`, `sort` | |
| `rudel` | `id`, `department_id` (nullable = abteilungsübergreifend), `name`, `slug`, `description`, `icon`, `color`, `visibility` (`open`/`request`/`private`), `kind` (`normal`/`department_auto`/`all_members`), `archived_at` | |
| `rudel_membership` | `rudel_id`, `member_id`, `role` (`member`/`admin`), `source` (`manual`/`auto`), `hidden`, `joined_at` | PK (`rudel_id`, `member_id`) |
| `rudel_join_request` | `rudel_id`, `member_id`, `status`, `decided_by`, `decided_at` | |
| `rudel_capability_grant` | `rudel_id`, `capability`, `subject_type` (`all_members`/`admins`/`role`/`member`), `subject_id` | Standardwerte werden bei Anlage geschrieben |

**Events und Termine**

| Tabelle | Wichtige Spalten | Hinweise |
|---|---|---|
| `event` | `id`, `title`, `description`, `color`, `all_day`, `local_start` (timestamp ohne TZ), `duration`, `tzid` (Standard `Europe/Berlin`), `rrule` (text, nullable), `until_local`, `count`, `visibility` (`club`/`rudel`/`private`), `series_parent_id`, `place_id`/`place_text`, `rsvp_settings` (jsonb, F-RSVP-02), `created_by`, `deleted_at` | `rrule` nur die unterstützte Teilmenge, validiert |
| `event_rudel` | `event_id`, `rudel_id` | |
| `event_invitee` | `event_id`, `member_id` | bei `private` |
| `event_responsible` | `event_id`, `member_id` | Standard-Verantwortliche |
| `occurrence` | `id`, `event_id`, `original_local_date` (date), `start`, `end` (timestamptz), `override` (jsonb: title, place, description, capacity, rsvp_settings), `is_moved`, `cancelled_at`, `cancel_reason`, `cancelled_by`, `generation` | **unique (`event_id`, `original_local_date`)**; Index (`start`) |
| `occurrence_responsible` | `occurrence_id`, `member_id` | wenn vorhanden, ersetzt es die Event-Verantwortlichen für diesen Termin |
| `commitment` | `occurrence_id`, `member_id`, `status` (`going`/`maybe`/`declined`/`waitlist`), `waitlist_pos`, `comment`, `set_by` | PK (`occurrence_id`, `member_id`) |
| `attendance` | `occurrence_id`, `member_id`, `present`, `set_by`, `marked_at` (Erfassung), `received_at` (Eingang) | unique (`occurrence_id`, `member_id`); F-RSVP-06 |
| `attendance_total` | `occurrence_id`, `present`, `absent` | Zahl gelöschter Einträge, nie auf Geräten |
| `commitment_guest` | `occurrence_id`, `host_member_id`, `name`, `note` | |
| `place` | `id`, `name`, `street`, `zip`, `city`, `lat`, `lon`, `is_club_place` | |
| `route` | `id`, `attachment_id` (unique), `name`, `status` (`pending`/`ok`/`failed`), `distance_m`, `ascent_m`, `descent_m`, `ele_min`, `ele_max`, `is_loop`, `bbox` (jsonb), `start_lat`/`start_lon`, `end_lat`/`end_lon`, `line` (jsonb, GeoJSON LineString, vereinfacht), `profile` (jsonb, [Distanz, Höhe]), `point_count`, `trimmed_m` (Start/Ziel ausgeblendet), `had_timestamps` | F-EVT-11; Rechte und Besitz über den Anhang (`attachment`), gespeicherte Datei ist die bereinigte Fassung |

**Materialisierung:**
- Der Worker-Job `materialize_occurrences(event_id)` erzeugt bzw. aktualisiert die Termine im Fenster [heute − 0, heute + 18 Monate] nach den Regeln aus F-EVT-05.
- Ein nächtlicher Job verlängert offene Serien.
- Beim Speichern eines Events läuft der Job synchron in derselben Transaktion für die nächsten 3 Monate, den Rest erledigt der Worker asynchron.
- `generation` zählt mit, damit nebenläufige Läufe erkennbar sind.

**Mitfahrten**

| Tabelle | Wichtige Spalten |
|---|---|
| `ride` | `id`, `occurrence_id`, `driver_id`, `seats`, `departure_at`, `meeting_point_text`, `meeting_place_id`, `return_info`, `note`, `cancelled_at`, `cancel_reason` · unique aktiv (`occurrence_id`, `driver_id`) |
| `ride_passenger` | `ride_id`, `member_id`, `joined_at`, `removed_at`, `removed_by` |

**Unterhaltungen**

| Tabelle | Wichtige Spalten | Hinweise |
|---|---|---|
| `conversation` | `id`, `kind` (`channel`/`topic`/`event`/`ride`/`dm`/`news`), `rudel_id`, `occurrence_id`, `ride_id`, `news_post_id`, `subject`, `locked`, `admins_only_post`, `message_ttl` (interval, null = aus; F-CHAT-09), `created_by`, `last_message_at`, `archived_at` | Check-Constraints je `kind`; unique (`rudel_id`) bei `channel`, unique (`occurrence_id`) bei `event` |
| `conversation_participant` | `conversation_id`, `member_id`, `last_read_message_id`, `notify_level` (`all`/`mentions`/`mute`), `archived`, `joined_at`, `left_at` | Bei DMs ist das die Mitgliedschaft; bei Rudel-Unterhaltungen entstehen die Zeilen erst mit der Interaktion („lazy“) |
| `message` | `id`, `conversation_id`, `author_id`, `body` (text), `reply_to_id`, `poll_id`, `edited_at`, `deleted_at`, `deleted_by`, `expires_at` (F-CHAT-09), `system_type` (für Systemnachrichten wie „Thema umbenannt“), `link_preview` (JSON, Karte zum ersten Link) | Index (`conversation_id`, `id`); Teilindex auf `expires_at` für den Löschjob |
| `message_edit` | `message_id`, `old_body`, `at` | Verlauf für Moderation |
| `message_mention` | `message_id`, `member_id` bzw. `scope` (`rudel`/`all`) | |
| `message_reaction` | `message_id`, `member_id`, `emoji` | PK über alle drei |
| `pinned_message` | `conversation_id`, `message_id`, `by` | max. 5 |
| `attachment` | `id`, `owner_type`, `owner_id`, `file_id`, `sort` | an Nachricht, Event, Termin oder Neuigkeit; dazu Profilbild (`member`) und Bild eines Rudels (`rudel`) |
| `file` | `id`, `storage_key`, `mime`, `size`, `width`, `height`, `variants` (jsonb), `uploaded_by`, `scan_status` | |
| `member_block` | `member_id`, `blocked_member_id` | |
| `report` | `id`, `target_type` (`message`/`news_post`/`poll`/`member_profile`), `target_id`, `reporter_id`, `reason` (enum), `comment`, `scope` (`rudel`/`club`), `rudel_id`, `status` (`open`/`escalated`/`dismissed`/`actioned`), `escalated_at`, `decided_by`, `decided_at`, `decision_note`, `created_at` | F-CHAT-08; unique (`target_type`, `target_id`, `reporter_id`) |
| `member_sanction` | `id`, `member_id`, `kind` (`warning`/`mute`/`block`), `rudel_id` (nullable = vereinsweit), `until`, `reason`, `report_id`, `by`, `created_at`, `lifted_at` | Schreibsperren und Verwarnungen |
| `rules_acceptance` | `member_id`, `rules_version`, `accepted_at` | Bestätigung der Verhaltensregeln (F-CHAT-08 AK10) |

**Umfragen und Neuigkeiten**

| Tabelle | Wichtige Spalten |
|---|---|
| `poll` | `id`, `kind` (`choice`/`scheduling`), `question`, `multi`, `allow_add_options`, `anonymous`, `results_visibility`, `deadline`, `closed_at`, `remind_before_deadline` |
| `poll_option` | `id`, `poll_id`, `label`, `starts_at`, `ends_at`, `sort`, `added_by` |
| `poll_vote` | `poll_id`, `option_id`, `member_id`, `answer` (`yes`/`maybe`/`no` bzw. `yes` bei `choice`) |
| `news_post` | `id`, `title`, `body`, `audience` (`club`/`rudel`), `pinned_until`, `important`, `important_until`, `comments_enabled`, `publish_at`, `published_at`, `author_id` |
| `news_post_rudel` | `news_post_id`, `rudel_id` |
| `news_reaction` | `news_post_id`, `member_id`, `emoji` |

**Benachrichtigungen, Kalender, Suche, Betrieb**

| Tabelle | Wichtige Spalten |
|---|---|
| `notification` | `id`, `member_id`, `type`, `payload` (jsonb), `target_url`, `read_at`, `group_key` |
| `notification_pref` | `member_id`, `type`, `push`, `mail`, `in_app`; `digest` (`off`/`daily`/`weekly`), `quiet_from`, `quiet_to` |
| `push_subscription` | `id`, `member_id`, `endpoint`, `p256dh`, `auth`, `user_agent`, `last_success_at`, `failures` |
| `mail_suppression` | `email`, `reason`, `since` |
| `ical_token` | `member_id`, `token_hash`, `scope` (jsonb), `created_at`, `revoked_at` |
| `gcal_mapping` | `occurrence_id`, `calendar_id`, `gcal_event_id`, `etag`, `synced_at` |
| `search_synonym` | `term`, `synonyms` (text[]) |
| `sync_run` | `id`, `started_at`, `finished_at`, `dry_run`, `stats` (jsonb), `error` |
| `sync_conflict` | `id`, `kind`, `email`, `candidates` (jsonb), `resolved_by`, `resolved_at` |
| `audit_log` | `id`, `actor_id`, `action`, `target_type`, `target_id`, `before`, `after`, `at` |
| `procrastinate_*` | Tabellen der Job-Queue |

### 6.3 Integritätsregeln (Auswahl)

- Ein Termin gehört genau zu einem Event; `original_local_date` ist pro Event eindeutig.
- `commitment.status = waitlist` ⇔ `waitlist_pos IS NOT NULL`.
- Mitfahrende einer Fahrt ≤ `seats`, geprüft im Service mit Zeilensperre und zusätzlich in einem Constraint-Trigger.
- Eine Unterhaltung vom Typ `event` braucht `occurrence_id`, vom Typ `channel` bzw. `topic` braucht `rudel_id`, vom Typ `ride` braucht `ride_id`.
- Fremdschlüssel auf `member` sind `ON DELETE RESTRICT`. Mitglieder werden nie gelöscht, sondern anonymisiert (§ 10.4).

---

## 7. API

### 7.1 Konventionen

- REST unter `/api/v1`, JSON. Das OpenAPI-Schema wird von FastAPI erzeugt; daraus entsteht der TypeScript-Client (`openapi-ts` → `frontend/src/lib/api`).
- Authentifizierung: Session-Cookie (Web, BFF) **oder** `Authorization: Bearer` mit Zitadel-Access-Token (für spätere native Apps). Beide führen zum selben `member`-Kontext.
- CSRF-Schutz für die Cookie-Variante: `SameSite=Lax` plus ein Double-Submit-Token-Header (`X-CSRF-Token`) bei schreibenden Anfragen.
- Listen werden per Cursor geblättert: `?cursor=…&limit=…` → `{items, next_cursor}`.
- Fehler nach RFC 9457 (`application/problem+json`) mit stabilen `code`-Werten (`not_member`, `forbidden`, `capacity_full`, `rsvp_closed`, `rsvp_not_open`, `conflict` …).
- `PATCH` mit JSON Merge Patch.
- Zeitangaben: ISO 8601 mit Offset; Serien-Regeln als strukturierte Objekte (nicht als roher RRULE-String) im API, intern als RRULE gespeichert.
- Idempotenz für schreibende Chat- und Zusage-Anfragen über `Idempotency-Key` (wichtig bei Offline-Wiederholungen).
- Rate-Limits je angemeldeter Person über alle Geräte: 600 Anfragen/min, davon 120 Suchen und 60 Nachrichten (`CF_APP_RATE_LIMIT`, `app_limits.py`), danach `429` mit `Retry-After`. Ohne Anmeldung zählt die IP (SPEC-anmeldung).

### 7.2 Ressourcen (Übersicht)

| Bereich | Endpunkte |
|---|---|
| Auth | `GET /auth/login` (Weiterleitung zu Zitadel), `GET /auth/callback`, `POST /auth/logout`, `GET /me`, `GET/DELETE /me/sessions/{id}` |
| Ich | `GET/PATCH /me/profile`, `PUT /me/profile/fields/{field}`, `POST /me/avatar`, `GET/PUT /me/notification-prefs`, `POST/DELETE /me/push-subscriptions`, `GET/POST/DELETE /me/ical-token`, `GET /me/export` (DSGVO-Export) |
| Mitglieder | `GET /members?query&rudel&department&role`, `GET /members/{id}`, `POST /members/{id}/block` |
| Abteilungen/Rudel | `GET /departments`, `GET/POST /groups`, `GET/PATCH /groups/{id}`, `POST /groups/{id}/join`, `POST /groups/{id}/leave`, `GET/POST/DELETE /groups/{id}/members[/{mid}]`, `GET/PUT /groups/{id}/capabilities`, `GET/POST /groups/{id}/join-requests[/{rid}/decide]` |
| Events | `GET /occurrences?from&to&rudel&mine` (Kalender), `POST /events`, `GET/PATCH/DELETE /events/{id}` (mit `scope=all\|this_and_following` und `from_occurrence`), `POST /events/{id}/preview` (Vorschau der Folgen, F-EVT-05 AK4), `GET /occurrences/{id}`, `PATCH /occurrences/{id}` (nur dieser Termin), `POST /occurrences/{id}/cancel`, `POST /occurrences/{id}/uncancel`, `GET /occurrences/{id}/history` |
| Zusagen | `PUT /occurrences/{id}/commitment` (eigene), `PUT /occurrences/{id}/commitments/{member_id}` (für andere), `GET /occurrences/{id}/commitments`, `POST /events/{id}/commitments:bulk`, `GET /occurrences/{id}/commitments.csv` |
| Strecken | `GET /routes/{id}` (Kennzahlen, Linie, Profil), `GET /routes/{id}.gpx` (bereinigte Datei), `PATCH /routes/{id}` (Name, Start/Ziel ausblenden); angelegt wird eine Strecke automatisch, wenn eine GPX-Datei als Anhang gespeichert wird |
| Mitfahrten | `GET/POST /occurrences/{id}/rides`, `PATCH /rides/{id}`, `POST /rides/{id}/cancel`, `POST /rides/{id}/join`, `POST /rides/{id}/leave`, `DELETE /rides/{id}/passengers/{mid}` |
| Unterhaltungen | `GET /conversations?filter`, `POST /conversations` (Thema/DM), `GET/PATCH /conversations/{id}`, `GET /conversations/{id}/messages?before&after&around`, `POST /conversations/{id}/messages`, `PATCH/DELETE /messages/{id}`, `PUT/DELETE /messages/{id}/reactions/{emoji}`, `POST /conversations/{id}/read`, `PUT /conversations/{id}/notify-level`, `POST/DELETE /conversations/{id}/pins/{mid}`, `POST /occurrences/{id}/chat/messages` und `POST /rides/{id}/chat/messages` (erzeugen den Chat beim ersten Mal) |
| Umfragen | `POST /polls` (mit Ziel-Unterhaltung), `GET /polls/{id}`, `PUT /polls/{id}/vote`, `POST /polls/{id}/options`, `POST /polls/{id}/close`, `POST /polls/{id}/reopen`, `POST /polls/{id}/create-event` |
| Neuigkeiten | `GET/POST /news`, `GET/PATCH/DELETE /news/{id}`, `PUT/DELETE /news/{id}/reactions/{emoji}` |
| Dateien | `POST /files` (liefert eine vorsignierte Upload-URL), `POST /files/{id}/complete`, `GET /files/{id}` (Weiterleitung auf eine vorsignierte Download-URL nach Rechteprüfung) |
| Meldungen | `POST /reports` (`target_type`, `target_id`, `reason`, `comment`, `block`), `GET /me/reports` (eigene Meldungen mit Ergebnis), `GET /groups/{id}/reports` (Rudel-Admins), `POST /reports/{id}/decide`, `GET/PUT /rules` (Verhaltensregeln), `POST /me/rules-acceptance` |
| Suche | `GET /search?q&type&rudel&from&to&author` |
| Benachrichtigungen | `GET /notifications`, `POST /notifications/read` |
| Orte | `GET /places?query` (Vereinsorte und Geocoder) |
| Kalender | `GET /ical/{token}.ics` (ohne Login, über das Token), `GET /embed/calendar/{token}[.ics]` (öffentlich, F-CAL-03), `/admin/web-calendars` |
| Admin | `/admin/rudel`, `/admin/roles`, `/admin/members`, `/admin/sync` (`POST /admin/sync/run?dry_run`), `/admin/conflicts`, `/admin/reports`, `/admin/places`, `/admin/synonyms`, `/admin/audit`, `/admin/banner` |
| Health | `GET /healthz` (lebt der Prozess), `GET /readyz` (Datenbank, Meilisearch und Object Storage erreichbar) |

### 7.3 WebSocket

- `GET /api/v1/ws`, authentifiziert per Cookie bzw. Token. Der Server prüft beim Verbindungsaufbau den Zugriff und hält pro Verbindung die Menge der abonnierten Kanäle.
- Client → Server: `subscribe {conversation_id}` bzw. `unsubscribe`, `ping`. Die Benachrichtigungen der eigenen Person (`member:{id}`) sind automatisch abonniert.
- Server → Client (Ereignisse, jeweils `{type, data, ts}`):
  - `message.created`, `message.updated`, `message.deleted`, `reaction.changed`
  - `conversation.updated` (Betreff, Sperre, Pins), `conversation.read` (eigene, für Sync zwischen Geräten)
  - `notification.created`, `badge.counts` (Ungelesen-Zähler)
  - `occurrence.updated` (Zeit, Absage, Belegung), `commitment.changed` (aggregierte Zahlen), `ride.changed`
  - `poll.updated`
- Verteilung: Der Service schreibt nach dem Commit `NOTIFY clubforge_events, '<json>'`. Jede API-Instanz hört per `LISTEN` mit und verteilt an ihre Sockets. Payloads größer als 8 kB werden als Referenz verschickt; der Client lädt sie dann nach.
- Nach einem Reconnect holt der Client verpasste Nachrichten über `GET …/messages?after=<last_id>` und die Zähler über `GET /me`.

---

## 8. Integrationen

### 8.1 Zitadel (OIDC)

> **Abgelöst (0.7.0):** Dieser Abschnitt beschreibt den Stand mit Zitadel als einzigem Anmeldedienst. Anmeldewege, Login-Vermittlung,
> Link per Mail und optionales Zitadel: [SPEC-anmeldung](SPEC-anmeldung.md). Sitzungen und Mitglieds-Prüfung gelten weiter.

- **Betrieb**: eigener Container, Postgres-Datenbank `zitadel` auf derselben Postgres-Instanz (eigener Benutzer), Domain `login.verein.example.org`.
- **Konfiguration** (als Code in `deploy/zitadel/`, angewendet per Terraform-Provider oder Init-Skript):
  - Eine Organisation „Sportverein Beispiel“.
  - Ein Projekt „clubforge“ mit zwei Applikationen: **Web** (Confidential Client mit Authorization Code, für das BFF) und **Native** (PKCE, für Phase 5).
  - Identity Provider: **Google**. Ein OAuth-Client im GCP-Projekt des Vereins erlaubt Workspace- und private Konten. **Apple** folgt in Phase 5.
  - Login-Policy: Passwort, Passkey, Mail-Einmalcode bzw. Magic-Link und externe IdPs erlaubt; Selbstregistrierung **an** (wer sich registriert, kommt in der App aber nur mit einer easyVerein-Adresse durch), mit Bestätigung der E-Mail-Adresse.
  - Branding: Logo, `#095291`, Schriften Fjalla One und Lato, Texte auf Deutsch.
  - SMTP: Workspace-Relay (§ 8.3).
- **Ablauf (Web, Backend-for-Frontend)**:
  1. Die PWA ruft `/api/v1/auth/login` auf. Das Backend erzeugt `state`, `nonce` und PKCE und leitet zu Zitadel weiter.
  2. Zitadel leitet nach `/api/v1/auth/callback` zurück. Das Backend tauscht den Code gegen Tokens, prüft das ID-Token (JWKS, `iss`, `aud`, `nonce`) und liest `sub`, `email` und `email_verified`.
  3. **Mitglieds-Prüfung** (§ 8.2). Ist sie erfolgreich, legt das Backend eine `session` an und setzt das Cookie `lb_session` (HttpOnly, Secure, SameSite=Lax). Der Zitadel-Refresh-Token wird verschlüsselt serverseitig gespeichert, um einen Logout in Zitadel auszulösen und den Status zu prüfen.
  4. **E-Mail nicht bestätigt** (`email_verified = false`): Der Zugang wird abgelehnt mit dem Hinweis, die Adresse in Zitadel zu bestätigen.
- **Native (Phase 5)**: Die App nutzt AppAuth bzw. Capacitor-OIDC mit PKCE und schickt das Access-Token als Bearer. Das Backend validiert es als JWT (bzw. per Introspection) und ordnet es über `sub` zu.
- **Warum BFF statt Tokens im Browser**: keine Tokens in JavaScript (Schutz vor XSS), einfachere WebSocket-Authentifizierung über das Cookie, Sitzungen lassen sich serverseitig widerrufen.

### 8.2 easyVerein

- **Bibliothek**: `python-easyverein >=2.4,<3` (das API-Token muss regelmäßig erneuert werden; der Worker übernimmt das und speichert das neue Token verschlüsselt).
- **Abgleich** (`sync.easyverein.run`, stündlich, Procrastinate-Periodic-Job):
  1. Alle Mitglieder samt Kontaktdaten und Gruppen bzw. Abteilungen laden.
  2. Für jedes Mitglied `member` per `easyverein_id` anlegen oder aktualisieren: Name, Status (aktiv/ausgetreten nach Austrittsdatum), Eintrittsjahr.
  3. Die Zeilen in `member_email` aus `primaryEmail`, `companyEmail`, `companyEmailInvoice` und `privateEmail` (in dieser Priorität) neu aufbauen, dazu die Workspace-Adresse aus dem Custom Field.
  4. Abteilungen aus den easyVerein-Gruppen bzw. -Abteilungen über eine konfigurierbare Zuordnung in `member_department` übernehmen.
  5. Abteilungs-Rudel aktualisieren (F-RUD-04).
  6. Ein Mitglied, das nicht mehr aktiv ist, wird auf `inactive` gesetzt: Sitzungen widerrufen, Push-Abos entfernen, iCal-Tokens ungültig machen, Anonymisierung einplanen (§ 10.4).
  7. Konflikte erfassen: dieselbe normalisierte Adresse bei mehreren aktiven Mitgliedern, aktive Mitglieder ohne Adresse.
- **Schutzmechanismen**:
  - Ein Probelauf ist vor der ersten Aktivierung Pflicht.
  - Ein **Löschschutz**: Würde ein Lauf mehr als 5 % der Mitglieder deaktivieren, bricht er ab und alarmiert die Admins.
  - Mehrdeutigkeiten werden nie automatisch aufgelöst.
- **E-Mail-Normalisierung**: Kleinschreibung, Leerzeichen entfernen, Unicode-NFC. Bei Gmail-Adressen werden Punkte **nicht** entfernt (konservativ).
- **Kein Zurückschreiben** nach easyVerein in v1.

### 8.3 Google Workspace

- **SMTP-Relay**: `smtp-relay.gmail.com:587` mit STARTTLS.
  - Authentifizierung entweder per IP-Freigabe des Servers in der Admin-Konsole (bevorzugt) oder per SMTP-AUTH mit einem dedizierten Konto `noreply@`.
  - Absender `noreply@verein.example.org`; SPF und DKIM laufen über Workspace, DMARC prüfen.
  - Limit 10.000 Empfänger pro Tag; ein Digest an 400 Personen ist unkritisch. Mails werden über die Worker-Queue verschickt (max. 5 pro Sekunde).
- **Google Calendar API**:
  - Ein Service Account im Vereins-GCP-Projekt bekommt Schreibrechte „Änderungen an Terminen vornehmen“ auf die Abteilungskalender. Eine domänenweite Delegation ist nicht nötig.
  - Der Worker-Job `gcal.sync_occurrence` übernimmt Anlegen, Ändern und Absagen und arbeitet idempotent über `gcal_mapping`.
- **Google-Login**: läuft über Zitadel (§ 8.1). Das Backend spricht dafür nicht direkt mit Google.

### 8.4 Web Push

- VAPID-Schlüsselpaar in der Konfiguration; Versand mit `pywebpush` über die Worker-Queue.
- Ein Endpunkt mit Antwort 404 oder 410 wird gelöscht. Nach 5 aufeinanderfolgenden Fehlern wird ein Abo deaktiviert.
- Die Payload ist minimal (Titel, Text, URL, Tag zum Bündeln), damit keine sensiblen Inhalte beim Push-Dienst landen. Optional gibt es den Modus „nur Hinweis, Inhalt in der App“.
- Der Service Worker zeigt die Benachrichtigung und fokussiert bzw. öffnet die App per Klick auf die URL.

### 8.5 Meilisearch

- **Indizes**:
  - `occurrences`: kommende und vergangene 12 Monate
  - `messages`
  - `conversations`: Themen nach Betreff
  - `members`: nur Felder, die für alle sichtbar sind
  - `rudel`
  - `rides`
  - `news`
  - `files`: Dateiname und optional der Text aus PDFs
- **Sichtbarkeit pro Dokument**: `acl_rudel_ids` (int-IDs als Facette), `acl_public` (vereinsweit), `acl_member_ids` (bei DMs, privaten Terminen, Fahrt-Chats).
- **Suche**: Das Backend baut pro Anfrage den Filter `acl_public = true OR acl_rudel_ids IN [meine] OR acl_member_ids = me` und fragt per Multi-Search alle Indizes an. Der Master- bzw. Search-Key bleibt serverseitig.
- **Einstellungen**:
  - `searchableAttributes` mit Gewichtung: Titel bzw. Betreff vor Text;
  - deutsche Stoppwörter;
  - Synonyme aus `search_synonym`;
  - `typoTolerance` ohne Tippfehler-Toleranz für IDs und Kürzel unter 4 Zeichen;
  - `rankingRules` mit Aktualität als Zusatzkriterium.
- **Aktualisierung**:
  - Service-Änderungen stoßen den Job `search.index(entity, id)` an. Die Verzögerung liegt typischerweise unter 2 s.
  - Rechte-Änderungen stoßen eine Neuindizierung der betroffenen Dokumente an, z. B. bei Rudel-Sichtbarkeit oder DM-Beteiligten.
  - Ein nächtlicher Vollabgleich gleicht Abweichungen aus.
- **Semantisch (später)**: Meilisearch-Embedder (z. B. ein lokales Modell über Ollama oder ein EU-API-Anbieter), Hybrid-Suche per `semanticRatio`, abschaltbar.

### 8.6 Geocoding

- Photon (komoot) oder Nominatim über einen öffentlichen Endpunkt mit Rate-Limit und Cache, Ergebnisse nach Region des Vereins priorisiert.
- Alternativ ein eigener Photon-Container, falls das Volumen steigt.
- Es gibt keine Abhängigkeit von Google Places.

### 8.7 Object Storage

- S3-kompatibel: Hetzner Object Storage.
- Ein Bucket `clubforge-files`, privat. Zugriff nur über vorsignierte URLs mit 5 min Gültigkeit, ausgestellt nach der Rechteprüfung.
- Struktur `files/{yyyy}/{mm}/{file_id}/{variant}`.

### 8.8 Karten

- **Darstellung**: MapLibre GL JS im Web. Die Strecken-Karte aus F-EVT-11 lädt erst, wenn sie ins Bild scrollt; in Listen gibt es nur Kennzahlen bzw. eine kleine SVG-Linie ohne Hintergrundkarte.
- **Kartenkacheln**: OpenStreetMap-Vektorkacheln als **eine PMTiles-Datei im eigenen Object Storage** (Ausschnitt Deutschland und Alpenraum, Protomaps-Basemap), ausgeliefert über Caddy mit HTTP-Range-Requests.
  - Kein Drittanbieter sieht dadurch IP-Adressen oder Kartenausschnitte.
  - Die Datei wird halbjährlich aktualisiert.
  - Alternative ist ein EU-Kachelanbieter mit AVV (offener Punkt 11).
  - Die öffentlichen Kachelserver von openstreetmap.org sind für App-Nutzung nicht vorgesehen und werden nicht verwendet.
- **Namensnennung**: „© OpenStreetMap-Mitwirkende“ steht sichtbar auf jeder Karte.
- **GPX-Verarbeitung** im Worker mit `gpxpy`. Die Vereinfachung der Linie läuft per Douglas-Peucker. Das Ergebnis liegt in `route` (§ 6.2), damit Clients keine GPX-Dateien parsen müssen.
- Der Karten-Link in F-EVT-02 (Apple bzw. Google Maps für Navigation zum Treffpunkt) bleibt davon unberührt.

---

## 9. Nicht-funktionale Anforderungen

| ID | Anforderung |
|---|---|
| **NF-PERF-01** | API p95 < 300 ms und p99 < 1 s bei 50 gleichzeitig aktiven Nutzer:innen; Suche p95 < 150 ms Ende-zu-Ende serverseitig |
| **NF-PERF-02** | Chat-Zustellung über WebSocket < 1 s (p95) |
| **NF-PERF-03** | Erster Aufruf der PWA über 4G: LCP < 2,5 s, JavaScript-Bundle initial < 250 kB gzip; Folgeaufrufe aus dem Service-Worker-Cache < 1 s |
| **NF-PERF-04** | Kalenderliste mit 500 Terminen ruckelfrei (Virtualisierung) |
| **NF-SCALE-01** | Ausgelegt für 500 Mitglieder, 100 Rudel, 1.000 Termine pro Jahr, 100.000 Nachrichten pro Jahr, 50 GB Dateien, auf einem einzelnen VPS (4 vCPU, 8 GB RAM) |
| **NF-AVAIL-01** | Zielverfügbarkeit 99,5 % pro Monat; geplante Wartung mit Ankündigung über das Banner (F-ADM-10) |
| **NF-OFF-01** | **Offline lesen**: Termine der nächsten 14 Tage, die letzten 50 Nachrichten der 20 jüngsten Unterhaltungen und das eigene Profil sind ohne Netz einsehbar, mit der Markierung „offline“ |
| **NF-OFF-02** | **Offline schreiben**: Zusagen und Chat-Nachrichten werden in eine lokale Warteschlange gestellt und beim Wiederverbinden gesendet (Idempotency-Key); bis dahin sind sie als „wird gesendet“ markiert |
| **NF-A11Y-01** | WCAG 2.2 AA: Kontrast ≥ 4,5:1 für Text, Bedienung per Tastatur am Desktop, Screenreader-Labels, Touch-Ziele ≥ 44 px, Bewegungen respektieren `prefers-reduced-motion`, Status nie nur über Farbe |
| **NF-UX-01** | Mobile-first ab 360 px Breite (Untergrenze 320 px ohne waagerechtes Scrollen); ab 700 px Tablet-Ansicht, ab 900 px eine Seitenleiste (SPEC-darstellung § 1.1); Dark Mode folgt dem System und ist manuell umschaltbar. Automatisch getestet (E2E, Stichprobe der Kernabläufe) in 320×568 (nur Darstellung), 360×640, 390×844, 844×390 (Handy quer), 768×1024 und 1180×820 (Tablet hoch und quer), 1280×800 sowie mit Schrift 200 % (Basis-Schriftgröße 32 px bei 390×844, Zoom 200 % auf 1280×800): keine waagerecht scrollende Seite, Tippflächen mindestens 44 px |
| **NF-UX-02** | Optimistische Updates für Zusage, Reaktion und Nachricht; Rücknahme mit Fehlermeldung, falls der Server ablehnt |
| **NF-COMP-01** | Unterstützt: iOS Safari ≥ 16.4, Android Chrome der letzten 2 Jahre, Desktop Chrome, Firefox, Safari und Edge in den aktuellen Versionen |
| **NF-I18N-01** | **Deutsch und Englisch von Anfang an** (SPEC-plattform § 3): alle Texte in `i18next`-Dateien (`de`, `en`), Begriffe pro Instanz überschreibbar, keine fest eingebauten Strings in Komponenten; Datums- und Zahlenformate über `Intl` bzw. `date-fns/locale/de`; Backend-Texte (Mails, Push) über `babel`/gettext |
| **NF-SEC-01** | OWASP ASVS Level 2 als Richtschnur: CSP ohne `unsafe-inline` für Skripte, HSTS, sichere Cookies, Rate-Limits, Eingabevalidierung über Pydantic, Ausgabe-Escaping (Markdown wird serverseitig bereinigt gerendert bzw. clientseitig mit Allowlist), keine Secrets im Repo |
| **NF-SEC-02** | Uploads: MIME-Erkennung per Inhalt, Allowlist der Typen, Bildverarbeitung in eigenem Worker-Prozess mit Ressourcenlimit; optional ClamAV-Scan |
| **NF-SEC-03** | Abhängigkeiten: Renovate bzw. Dependabot; `pnpm` mit `minimumReleaseAge` (7 Tage); `uv.lock` und `pnpm-lock.yaml` versioniert; Container-Scan (Trivy) in der CI |
| **NF-SEC-04** | **Verschlüsselung ruhender Daten**: <br>• **Server**: Alles mit Personendaten (Postgres samt WAL, PowerSync-Speicher, Uploads und Bildvarianten, Logs, Docker-Volumes) liegt auf einem LUKS2-verschlüsselten Datenträger. Das Systemlaufwerk enthält keine Nutzdaten, Swap ist aus oder verschlüsselt. Der Stack startet erst nach dem Entsperren. Der Schlüssel liegt nicht im Klartext auf dem Server: Entsperrt wird automatisch per Clevis/Tang mit einem Tang-Server in einem getrennten Hetzner-Projekt; im Notfall von Hand mit der Passphrase aus dem Passwortmanager des Vereins. <br>• **Object Storage**: Dateien werden verschlüsselt abgelegt, mit einem Schlüssel, den der Speicher nicht besitzt (SSE-C oder Verschlüsselung durch die Anwendung). <br>• **Backups**: Sie werden vor dem Hochladen verschlüsselt (WAL-G mit libsodium-Schlüssel, `restic` bzw. `age` für `pg_dump` und Dateien). Ziel ist ein separater Bucket in einem anderen Hetzner-Projekt, mit Zugangsdaten, die nicht löschen dürfen, wo möglich. Die Schlüssel liegen im Passwortmanager des Vereins (zwei Personen), nie beim Backup-Ziel. Jede Restore-Übung entschlüsselt mit dem Schlüssel aus dem Passwortmanager. <br>• **Abgrenzung**: Das schützt bei Zugriff auf Datenträger, Snapshots oder Backups (Hoster, Ausmusterung, gestohlene Zugangsdaten zum Speicher), nicht gegen Angriffe auf das laufende System oder Personen mit Server-Zugang (§ 1.3). |
| **NF-OBS-01** | Strukturierte JSON-Logs mit Request-ID; Fehler-Tracking des Backends optional über ein selbst gehostetes GlitchTip, im Client keines (dort „Fehler melden“, Entwurf 2026-12-22 § 3.3); Metriken (Prometheus-Endpunkt: Request-Dauer, Länge der Job-Queue, WebSocket-Verbindungen) |
| **NF-TEST-01** | Backend-Testabdeckung ≥ 80 % für `services/`, `authz.py` und `recurrence.py` (100 % der Fälle in F-EVT-04/05/06); E2E-Smoke-Tests für alle Hauptabläufe (§ 13.3) |
| **NF-MAINT-01** | Jede Funktion ist von Freiwilligen mit Claude Code wartbar: `AGENTS.md` beschreibt Prüf-Schritte, Architekturregeln und Fallstricke; jede Datenbankänderung läuft über eine Alembic-Migration mit Downgrade |

---

## 10. Datenschutz

### 10.1 Rollen und Rechtsgrundlagen

- **Verantwortlicher**: Sportverein Beispiel e.V. (Vorstand). Datenschutzkontakt laut Website bzw. Datenschutzordnung.
- **Rechtsgrundlagen**:

| Verarbeitung | Rechtsgrundlage |
|---|---|
| Stammdaten aus easyVerein (Name, E-Mail, Status, Abteilung), Rudel, Termine, Zusagen, Chat | Art. 6 Abs. 1 lit. b DSGVO (Mitgliedschaft, Vereinszweck laut Satzung); vorab mit dem Vorstand prüfen, ob die Datenschutzordnung bzw. -information die App abdeckt, sonst ergänzen |
| Optionale Profilfelder (Telefon, Geburtstag, Strava …) | Art. 6 Abs. 1 lit. a, Einwilligung durch die Freigabe pro Feld, jederzeit widerrufbar (F-MEM-03) |
| Adresse aus der Mitgliederverwaltung (nur mit Einstellung, F-MEM-05 AK4) | Speichern: Art. 6 Abs. 1 lit. b oder f, vorab mit dem Vorstand prüfen; Anzeige für andere: lit. a, Freigabe durch die Person |
| Push-Benachrichtigungen | Einwilligung über die Browser-Berechtigung, jederzeit widerrufbar |
| Mail-Digest | berechtigtes Interesse bzw. Mitgliedschaft; Abmeldung per Ein-Klick |
| Sicherheitslogs, Audit-Log | Art. 6 Abs. 1 lit. f (Sicherheit, Nachvollziehbarkeit) |

### 10.2 Verzeichnis der Verarbeitungstätigkeiten (Entwurf)

| Tätigkeit | Kategorien Betroffener | Datenkategorien | Empfänger | Löschfrist |
|---|---|---|---|---|
| Vereinskommunikation (Chat, Neuigkeiten) | Mitglieder | Nachrichten, Anhänge, Reaktionen | Mitglieder im jeweiligen Kontext; Hoster (AV) | siehe § 10.4 |
| Trainings- und Veranstaltungsorganisation | Mitglieder, Gäste (nur Name) | Termine, Zusagen, Gästenamen, Mitfahrten, Strecken (GPX, bereinigt nach F-EVT-11 AK5) | Mitglieder im Kontext, Google (Vereinskalender, ohne Teilnehmende) | Zusagen 24 Monate nach Termin, Gästenamen 3 Monate nach Termin |
| Mitgliederverzeichnis | Mitglieder | Name, Foto, Rudel, freigegebene Felder | Mitglieder | bis Austritt |
| Authentifizierung | Mitglieder | E-Mail, Login-Methoden, Passkeys, Sitzungen | Zitadel (eigenes Hosting), Google (bei Google-Login) | Sitzungsdaten 90 Tage nach Ablauf |
| Moderation | Mitglieder | Meldungen (meldende und gemeldete Person, Grund, gemeldeter Inhalt), Entscheidungen, Schreibsperren | zuständige Rudel- bzw. Vereins-Admins | Meldungen 12 Monate nach Abschluss; Sanktionen 12 Monate nach Ablauf |
| Benachrichtigungen | Mitglieder | E-Mail-Adresse, Push-Endpunkte | Google Workspace (Relay), Push-Dienste von Apple, Google und Mozilla (nur Endpunkt und Kurztext) | bis Widerruf bzw. Austritt |

### 10.3 Auftragsverarbeitung

- **Hosting**: Hetzner Online GmbH (AVV online abschließbar), Server und Object Storage in Deutschland.
- **Google Workspace**: Den bestehenden Google-Cloud-Datenverarbeitungszusatz prüfen; er deckt Relay und Kalender ab.
- **Fehler-Tracking**: App und Web senden Fehler an keinen Dienst; Berichte gehen auf Wunsch der Person an den eigenen Verein („Fehler melden“, 90 Tage). Für das Backend höchstens ein selbst gehostetes GlitchTip.
- **Semantische Suche (später)**: nur mit lokalem Modell oder einem EU-Anbieter mit AVV. Chatinhalte gehen nicht ohne Vorstandsbeschluss an Dritte.
- **Kartenkacheln**: selbst gehostet, also keine Auftragsverarbeitung (§ 8.8). Nur falls ein EU-Kachelanbieter gewählt wird, ist ein AVV nötig.
- **Keine** Analytics bzw. kein Tracking. Optional cookieloses Matomo, wie auf der Website.

### 10.4 Löschung und Anonymisierung

- **Austritt** (easyVerein-Status inaktiv):
  - Sofort: Zugang sperren, Sitzungen, Push-Abos und iCal-Tokens löschen.
  - Nach **30 Tagen**: anonymisieren. Name wird zu „Ehemaliges Mitglied“, Foto und optionale Profilfelder werden gelöscht, Rudel-Mitgliedschaften entfernt, künftige Zusagen und aktive Mitfahrten entfernt (mit Benachrichtigung der Fahrer bzw. Verantwortlichen). Nachrichten bleiben als Vereinskommunikation erhalten, aber ohne Personenbezug.
  - Auf Wunsch (Art. 17) werden zusätzlich die Inhalte eigener Nachrichten gelöscht (der Platzhalter „Nachricht gelöscht“ bleibt).
- **Wiedereintritt** innerhalb der 30 Tage: Das Konto wird reaktiviert.
- **Gelöschte Nachrichten und Dateien**: endgültige Löschung nach 30 Tagen.
- **Selbstlöschende Nachrichten** (F-CHAT-09): endgültige Löschung spätestens 1 h nach Ablauf der eingestellten Frist. In Backups bleiben sie bis zu 30 Tage länger erhalten, verschlüsselt (NF-SEC-04).
- **Glocke**: 90 Tage. **Server-Logs**: 14 Tage. **Audit-Log**: 2 Jahre. **Backups**: 30 Tage rollierend.
- **Meldungen**: 12 Monate nach Abschluss gelöscht; durch Moderation entfernte Inhalte wie gelöschte Nachrichten nach 30 Tagen. **Schreibsperren und Verwarnungen**: 12 Monate nach Ablauf.
- **Zusagen**: 24 Monate nach dem Termin aggregiert (Zählungen bleiben, Personenbezug entfällt). **Anwesenheit** (F-RSVP-06): dieselbe Frist, die Zahl bleibt nur für Verantwortliche und Vereins-Admins.

### 10.5 Betroffenenrechte

- **Auskunft und Übertragbarkeit**: `GET /me/export` liefert ein ZIP mit JSON (Profil, Zusagen, eigene Nachrichten, Reaktionen, Umfrage-Stimmen, Einstellungen) und den eigenen Dateien.
- **Berichtigung**: App-Daten selbst; Stammdaten über die Mitgliederverwaltung (easyVerein).
- **Widerruf**: Freigaben und Benachrichtigungen jederzeit unter „Profil“.
- In der App gibt es eine Datenschutzseite (Link im Profil und auf der Login-Seite).

---

## 11. Betrieb

### 11.1 Zielumgebung

- **Ein VPS**: 4 vCPU, 8 GB RAM, 80+ GB SSD, Debian 13 bzw. Ubuntu 24.04 LTS, Docker Engine und Compose. Hetzner Cloud (z. B. CX32/CPX31, Standort Falkenstein oder Nürnberg). Der Stack ist anbieterneutral und ließe sich auf jeden anderen VPS umziehen.
- **Domains**:
  - `app.verein.example.org`: PWA und API (gleiche Herkunft, keine CORS-Probleme)
  - `login.verein.example.org`: Zitadel
  - optional `files.…`: wenn der Object Storage über eigenen CNAME läuft
- **Compose-Dienste**:

| Dienst | Image | RAM (Richtwert) |
|---|---|---|
| `caddy` | caddy:2 (automatisches TLS) | 50 MB |
| `api` | ghcr.io/<org>/clubforge, Uvicorn mit 2 Workern | 300 MB |
| `worker` | dasselbe Image, Befehl `procrastinate worker` | 300 MB |
| `web` | statisches Build, ausgeliefert von Caddy (kein eigener Container nötig) | – |
| `postgres` | postgres:17 (Datenbanken `clubforge`, `zitadel`) | 1 GB |
| `meilisearch` | getmeili/meilisearch (feste Version) | 500 MB–1 GB |
| `zitadel` | ghcr.io/zitadel/zitadel (feste Version) | 500 MB |

### 11.2 Deployment

- **CI** (GitHub Actions in `<org>/clubforge`): Lint, Tests und Build. Images gehen nach GHCR, getaggt mit dem Git-SHA und Semver bei Releases.
- **CD**: Ein Release-Tag `v*` deployt per SSH auf den Server: `docker compose pull && docker compose up -d`. Alembic-Migrationen laufen vorher als Einmal-Container (`api alembic upgrade head`).
- **Staging**: optional eine zweite Compose-Instanz auf demselben Server unter `staging.app.…` mit eigener Datenbank und eigenem Meili-Index. Sie hat eine eigene Zitadel-Applikation (dieselbe Zitadel-Instanz) und einen easyVerein-Mock.
- **Rollback**: das vorherige Image-Tag erneut deployen. Migrationen müssen rückwärtskompatibel für eine Version sein (Expand-Contract-Muster).

### 11.3 Backups

- **Postgres**: nächtlich `pg_dump` beider Datenbanken. Die Sicherung läuft mit `restic` verschlüsselt in einen separaten Bucket bzw. auf einen separaten Server, 30 Tage rollierend. Schlüssel und Ablage nach NF-SEC-04; die Datenträger des Servers sind ebenfalls verschlüsselt.
- **Object Storage**: Versionierung bzw. tägliche Spiegelung (`rclone`) in den Backup-Bucket.
- **Meilisearch**: kein Backup; Neuaufbau per `admin/search/reindex` (< 5 min bei Zielgröße).
- **Konfiguration und Secrets**: `.env` und Zitadel-Masterkey im Passwortmanager des Vereins (zwei Personen haben Zugriff).
- **Restore-Test**: vierteljährlich auf Staging, mit Protokoll beim Verein ([Backups](../../betrieb/backups.md)).

### 11.4 Monitoring

- **Erreichbarkeit**: externer Check auf `/readyz` und die Login-Seite (Uptime Kuma oder healthchecks.io).
- **Heartbeats**: easyVerein-Abgleich, Backup-Job und Digest-Versand melden ihren Erfolg; fehlt ein Heartbeat, gibt es eine Mail an die Admins.
- **Fehler**: Backend über Logs, optional ein GlitchTip-Projekt; App und Web über Verwaltung › Fehlerberichte.
- **Kapazität**: Plattenbelegung, Postgres-Größe, Meili-Index-Größe, Länge der Job-Queue.

### 11.5 Updates

- Sicherheitsupdates des Betriebssystems laufen automatisch (unattended-upgrades).
- Container-Versionen sind fest gepinnt; Renovate erstellt PRs, die nach grüner CI gemergt und deployt werden.
- Zitadel- und Meilisearch-Updates zuerst auf Staging, dabei die Release-Notes zu Migrationen beachten.

---

## 12. Architektur, Stack und Konventionen

### 12.1 Architektur

```
                 Caddy (TLS) ─ app.verein.example.org ─┬─ /            → PWA (statisch)
                                                           ├─ /api, /ws    → api (FastAPI)
                 login.verein.example.org ─────────────┴─ Zitadel
                                   │
   api (FastAPI) ──SQLAlchemy──▶ Postgres 17 ◀── worker (Procrastinate)
        │  ▲ LISTEN/NOTIFY           │                 │
        │  └─────────────────────────┘                 ├─▶ Meilisearch
        ├─▶ Meilisearch (Suche, nur Lesen)             ├─▶ SMTP-Relay (Google Workspace)
        └─▶ S3 (vorsignierte URLs)                     ├─▶ Web Push (VAPID)
                                                       ├─▶ Google Calendar API
                                                       └─▶ easyVerein API
```

**Schichten im Backend:**
- `api/` (Router, nur HTTP und Validierung)
- `services/` (Fachlogik, Transaktionen, ruft `authz` und stellt Jobs ein)
- `models/` (SQLAlchemy)
- `authz.py` (alle Rechte)
- `recurrence.py` (reine Funktionen für Serien, ohne Datenbank, voll getestet)
- `search/`, `notify/`, `sync/`, `realtime/`

### 12.2 Stack-Entscheidungen

| Bereich | Wahl | Begründung |
|---|---|---|
| Backend | **Python 3.13, FastAPI, Pydantic v2, SQLAlchemy 2 (async), Alembic** | Python-Know-how im Verein, automatisches OpenAPI, gute Testbarkeit; easyVerein-Bibliothek direkt nutzbar |
| Datenbank | **PostgreSQL 17** | Transaktionen für Plätze und Warteliste, jsonb, LISTEN/NOTIFY, Job-Queue in derselben Datenbank |
| Jobs | **Procrastinate** | Postgres-basiert, Jobs werden transaktional mit der Fachänderung eingestellt, Periodic Tasks; kein Redis nötig |
| Echtzeit | **FastAPI-WebSockets + Postgres LISTEN/NOTIFY** | reicht für einen Server und 400 Nutzer:innen; Redis-Pub/Sub ist bei Bedarf nachrüstbar |
| Login | **Zitadel** | alle Login-Methoden fertig (Passkeys, Magic-Link/OTP, Social Login, 2FA), Admin-Oberfläche, OIDC-Standard; weniger sicherheitskritischer Eigen-Code |
| Suche | **Meilisearch** | Suche beim Tippen, Tippfehler-Toleranz, Facetten, Synonyme, Hybrid-Suche später |
| Frontend | **React 19, TypeScript, Vite, TanStack Router + Query, Tailwind v4, shadcn/ui (Radix)** | Mainstream, großes Ökosystem, gute Claude-Code-Unterstützung, typsichere Routen und Daten |
| API-Client | **@hey-api/openapi-ts** (generiert) | keine handgeschriebenen API-Typen; ein Lauf in der CI prüft, dass der generierte Client aktuell ist |
| PWA | **vite-plugin-pwa** (Workbox), IndexedDB über `idb-keyval` bzw. TanStack Query Persist | Offline-Lesen, Warteschlange |
| Formulare | **react-hook-form + zod** | Validierung, die zum Backend passt |
| Datum | **date-fns + @date-fns/tz**; Backend **python-dateutil (rrule) + zoneinfo** | ausgereift, Sommerzeit korrekt |
| i18n | **i18next / react-i18next**; Backend **Babel** | |
| Native (Phase 5) | **Capacitor** | dieselbe Codebasis, nativer Push (APNs/FCM), Store-Präsenz |
| Tests | **pytest (+ testcontainers-postgres), vitest, Playwright** | echte Datenbank in Tests, E2E gegen den Compose-Stack |
| Qualität | **ruff, mypy (strict für services/authz/recurrence), eslint, prettier, tsc** | |
| Pakete | **uv**, **pnpm** (`minimumReleaseAge`) | wie in den bestehenden Vereins-Repos |

### 12.3 Repo-Layout

```
clubforge/
├─ AGENTS.md                 # Regeln für Freiwillige & Claude Code (CLAUDE.md → Symlink)
├─ docs/
│  ├─ SPEC.md                # diese Datei
│  ├─ mockup/                # Design-Mockup (Canvas-Dateien)
│  ├─ adr/                   # Architecture Decision Records (0001-stack.md, …)
│  └─ ops/                   # Betriebshandbuch, Restore-Log
├─ backend/
│  ├─ pyproject.toml, uv.lock
│  ├─ app/
│  │  ├─ main.py, config.py
│  │  ├─ api/v1/{auth,me,members,rudel,events,occurrences,rides,conversations,polls,news,files,search,notifications,ical,admin}.py
│  │  ├─ services/…          # Fachlogik je Modul
│  │  ├─ models/…            # SQLAlchemy-Modelle
│  │  ├─ authz.py, recurrence.py
│  │  ├─ realtime/           # WebSocket-Hub, LISTEN/NOTIFY
│  │  ├─ search/             # Indizierung, Query-Builder mit ACL
│  │  ├─ notify/             # Regeln, Push, Mail (Templates), Digest
│  │  ├─ sync/easyverein/    # Abgleich, E-Mail-Normalisierung
│  │  ├─ integrations/       # gcal, geocoding, storage
│  │  └─ jobs.py             # Procrastinate-App + Periodic Tasks
│  ├─ alembic/
│  └─ tests/{unit,integration,authz}/
├─ frontend/
│  ├─ package.json, pnpm-lock.yaml, vite.config.ts
│  ├─ src/
│  │  ├─ routes/             # TanStack-Router-Dateirouten
│  │  ├─ components/{ui,calendar,chat,rides,…}
│  │  ├─ lib/{api (generiert),ws,offline,format}
│  │  ├─ i18n/de/*.json
│  │  └─ styles/tokens.css
│  ├─ public/                # Icons, Manifest
│  └─ e2e/                   # Playwright
└─ infra/
   ├─ compose.yaml, compose.dev.yaml, .env.example
   ├─ Caddyfile
   ├─ zitadel/               # Init-Konfiguration bzw. Terraform
   └─ backup/                # restic-Skripte, systemd-Timer
```

### 12.4 Design-System

- **Farben** (Tokens in `tokens.css`, hell/dunkel):

| Token | Hell | Dunkel | Verwendung |
|---|---|---|---|
| `--lb-primary` | `#095291` | `#76CAE5` | Primärknöpfe, Links, aktive Navigation |
| `--lb-navy` | `#021934` | `#E6EEF5` | Überschriften, Kopfzeile am Desktop |
| `--lb-sky` | `#76CAE5` | `#0B6AAE` | Akzente, Markierungen, Badges |
| `--lb-bg` | `#F4F7FA` | `#0A1220` | Seitenhintergrund |
| `--lb-surface` | `#FFFFFF` | `#111C2E` | Karten |
| `--lb-warn` | `#C2410C` | `#FB923C` | Warteliste, „nur noch 2 Plätze“ |
| `--lb-danger` | `#B91C1C` | `#F87171` | Absage |
| `--lb-success` | `#15803D` | `#4ADE80` | „Dabei“ (immer zusätzlich mit Symbol) |

Die Kontraste werden gegen WCAG AA geprüft.

- **Schrift**:
  - **Fjalla One** für Überschriften, Abschnittslabels (Großbuchstaben, Laufweite +0,02em) und große Zahlen (Belegung, Datum).
  - **Lato** (400/700) für Fließtext und Bedienelemente.
  - Selbst gehostet über `@fontsource`.
- **Formen**: Radius 12 px (Karten) bzw. 999 px (Chips); Schatten nur sehr dezent; Abstände in 4-px-Schritten.
- **Icons**: Lucide (Strich-Icons); Sport-Icons für Rudel ergänzt (Schwimmen, Rennrad, Laufen, Langlauf).
- **Navigation**: am Handy eine Leiste unten (Heute, Kalender, Chats, Verein, Ich) mit Badges; „Verein“ führt zu Gruppen, Mitgliedern, Neuigkeiten, Apps, Vereinsseiten und Verwaltung. Am Desktop eine Seitenleiste mit denselben Zielen einzeln.
- **Vereinscharakter**: Logo in der Kopfzeile und auf der Login-Seite; Texte locker und freundlich („Du bist dabei!“), aber ohne Maskottchen-Overkill.
- **Logo**: rundes Signet (App-Icon, Avatar, Kopfzeile) und eine Wortmarke für hellen und dunklen Grund. Beides gehört zur Konfiguration der Instanz, nicht ins Repo.
- Das Mockup ist die visuelle Referenz: `docs/mockup/project/*.dc.html`.

### 12.5 Konventionen für Mitwirkende

1. **Ablauf**: Issue mit Verweis auf die Spec-ID → Branch `feat/F-EVT-05-series-split` → PR mit Beschreibung, Screenshots bei Oberflächen-Änderungen und den ausgeführten Prüfbefehlen → Review durch eine weitere Person (Mensch, Claude-Code-Review als Ergänzung) → Squash-Merge.
2. **Definition of Done**:
   - CI grün (ruff, mypy, pytest, eslint, tsc, vitest, Playwright-Smoke-Tests)
   - Migration mit Downgrade
   - API-Client neu generiert
   - i18n-Schlüssel ergänzt
   - Rechte in `authz.py` mit Test
   - Spec bei Abweichungen angepasst
3. **Architekturregeln**:
   - Keine Fachlogik in Routern.
   - Keine Rechteprüfungen außerhalb von `authz.py`.
   - Keine direkten Meili-Aufrufe außerhalb von `search/`.
   - Jede Benachrichtigung läuft über `notify.emit(event)` und nicht direkt über Push oder Mail.
   - Kein Zugriff auf Fremdsysteme aus Request-Handlern, nur über Jobs. Ausnahme ist der Zitadel-Callback.
4. **Entscheidungen** von Gewicht werden als ADR in `docs/adr/` festgehalten.
5. **Secrets** nur in `.env` auf dem Server bzw. in GitHub Environments; `.env.example` hält alle Schlüssel aktuell.
6. **Testdaten**: Seed-Skript `server/clubforge/seed.py` mit fiktiven Mitgliedern, Rudeln, Serien und Chats. **Nie** echte Mitgliederdaten in Tests, Fixtures oder Screenshots.

### 12.6 Vorbereitung auf Variante B

Wird Variante A gebaut, gelten **zusätzlich** die Regeln aus [`SPEC-v2-architektur.md` § 13.2](SPEC-v2-architektur.md#132-variante-a-mit-b-vorbereitung-verbindlich-falls-a-gebaut-wird). Damit bleibt der spätere Wechsel auf local-first bzw. native Apps bezahlbar (Weg A → A+ → B, § 13.3 dort):
- Schreibzugriffe als idempotente Commands;
- Outbox;
- Rechte auch als SQL/RLS;
- Datenzugriff in der App nur über Domänen-Hooks;
- gemeinsamer Kern in `packages/core`;
- sync-taugliches Datenmodell;
- keine Investition in Capacitor.

Damit **ersetzt** § 12.6 an zwei Stellen diese Spec:
- **Native Apps:** Die in § 13.1 (Phase 5) genannten Capacitor-Apps entfallen. Native Apps entstehen direkt mit Expo.
- **Benachrichtigungen:** Die Architekturregel „`notify.emit(event)`“ aus § 12.5 wird über die Outbox umgesetzt.

---

## 13. Phasen, Pilot, offene Punkte

### 13.1 Phasen und Meilensteine

| Phase | Inhalt | Ergebnis / Meilenstein |
|---|---|---|
| **0 – Spec & Mockup** | diese Spezifikation, Design-Mockup, Abstimmung mit dem Vorstand (Datenschutz, Pilot-Rudel, Hosting) | **M0**: Spec v1.0 freigegeben |
| **1 – Fundament** | Repo, CI, Compose-Stack (dev + prod), Zitadel mit Branding, BFF-Login, easyVerein-Abgleich mit Zugangsprüfung und Admin-Bericht, App-Rahmen (Navigation, Design-Tokens, i18n, PWA-Grundgerüst), Seed-Daten | **M1**: Ein echtes Mitglied kann sich anmelden und sieht ein leeres Gerüst; Ausgetretene kommen nicht hinein |
| **2 – Pilot-Kern** | Rudel und Abteilungen inkl. Capabilities; Events, Serien, Termin-Detail; Zusagen, Limit, Warteliste, Frist, Verantwortliche; Kanal, Themen, Event-Chat, Direktnachrichten mit Bildern und Dateien, Reaktionen, @Erwähnungen und Antworten; Melden mit Zuständigkeit, Prüfansicht und Verhaltensregeln (F-CHAT-08 AK1–7, AK10); Glocke, Push, Sofort-Mail; Suche; iCal-Abo; Mitgliederverzeichnis und Profil mit Freigaben; Startseite; Onboarding; Admin-Grundfunktionen | **M2**: Pilot-Rudel startet parallel zur bisherigen App |
| **3 – Ausbau** | Mitfahrten inkl. Fahrt-Chat; Umfragen und Terminfindung; Neuigkeiten; Gäste; Mail-Digest; Google-Kalender-Abgleich; Strecken (GPX) mit Karte und Höhenprofil (F-EVT-11, § 8.8); Moderation vollständig (Eskalation, vorläufiges Zuklappen, Schreibsperren); Offline-Warteschlange; Verbesserungen aus dem Pilot | **M3**: alle Funktionen der ersten Version fertig |
| **4 – Umstieg** | Einladungs- bzw. Onboarding-Mail an alle, Hilfeseiten bzw. FAQ, Sprechstunde, bisherige App nur noch lesend, dann gekündigt; bisherigen Abgleich stilllegen | **M4**: bisherige App abgeschaltet |
| **5 – Später** | Capacitor-Apps (iOS/Android) mit nativem Push und Apple-Login; semantische Suche; optional Datenübernahme aus der bisherigen App; ggf. öffentlicher Kalender für die Website | nach Bedarf |

### 13.2 Pilot

- **Pilot-Rudel**: ein aktives Rudel mit 20–40 Personen, regelmäßiger Serie, Chat-Bedarf und gemischter Technik-Affinität. Vorschlag: ein Schwimm- oder Lauf-Trainingsrudel; Entscheidung durch den Vorstand.
- **Dauer**: 4 Wochen, parallel zur bisherigen App (Termine werden in clubforge gepflegt; in der bisherigen App nur ein Hinweis).
- **Erfolgskriterien** für den Umstieg:
  - ≥ 75 % der Pilot-Mitglieder haben sich angemeldet, ≥ 50 % nutzen die App wöchentlich;
  - ≥ 60 % der iOS-Nutzer:innen haben die PWA installiert und Push aktiviert;
  - keine Datenverluste, keine falschen Benachrichtigungen bei Serienänderungen;
  - kein offener Fehler der Stufe „kritisch“;
  - Feedback-Umfrage mit einer mittleren Zufriedenheit ≥ 4/5.
- **Feedback-Kanal**: Thema „Feedback clubforge“ im Pilot-Rudel plus eine Umfrage am Ende.

### 13.3 Abnahme und Tests (Auszug)

- **Unit-Tests für Serien** (`recurrence.py`):
  - wöchentlich Mo+Mi über die Zeitumstellung März/Oktober;
  - monatlich am letzten Donnerstag;
  - Ende nach *n* Terminen;
  - nicht existierende bzw. doppelte Ortszeit;
  - Split mit Regeländerung;
  - Kürzen mit verwaisten Abweichungen;
  - Uhrzeit-Änderung bei bestehenden Zusagen.
- **Integrationstests** (Postgres):
  - Warteliste unter Nebenläufigkeit (20 gleichzeitige Zusagen bei Limit 16);
  - Nachrücken mit Gästen;
  - Fahrt-Plätze unter Nebenläufigkeit;
  - Matrix aller Rechte (§ 4);
  - Such-ACL (privates Rudel, DM, Austritt);
  - easyVerein-Zuordnung inklusive Konflikten und Löschschutz.
- **E2E (Playwright, Compose-Stack mit Zitadel-Testinstanz und easyVerein-Mock)**:
  1. Login mit Mail-Code → Onboarding → Rudel beitreten.
  2. Serie anlegen → einzelnen Termin absagen → Benachrichtigung in der Glocke beim Mitglied mit Zusage.
  3. Limit 2, drei Zusagen → Warteliste → eine Absage → Nachrücken.
  4. Chat in zwei Browser-Kontexten: Nachricht, Antwort, Reaktion und @Erwähnung kommen in Echtzeit an.
  5. Mitfahrt anbieten → mitfahren → Fahrer sagt ab → Mitfahrer:in wird benachrichtigt.
  6. Suche „schwimen“ findet den Termin, aber nicht den Inhalt eines fremden privaten Rudels.
  7. Der iCal-Feed ist gültig (Validierung mit der `icalendar`-Bibliothek) und enthält den abgesagten Termin mit `STATUS:CANCELLED`.
- **Manuelle Tests**: PWA-Installation und Push auf iPhone (iOS 17/18/26) und Android; Mail-Zustellung (Gmail, GMX, web.de, Outlook) ohne Spam-Einstufung; Dark Mode; Screenreader-Stichprobe (VoiceOver).

### 13.4 Spätere Datenübernahme aus der bisherigen App (Option)

Die Übernahme ist zurückgestellt. Falls sie beschlossen wird:
- **Weg**: über die Exporte und die API der bisherigen App. Ob die API auch Unterhaltungen mit Verlauf liefert, ist vorher beim Anbieter zu klären.
- **Inhalte**: Bereiche → Rudel, Bereichsgruppen → Abteilungen, kommende Termine und Serien, soweit möglich Unterhaltungen der Bereiche mit Verlauf und Anhängen.
- **Zuordnung** der Personen über die E-Mail-Adresse gegen easyVerein (dieselbe Logik wie § 8.2).
- **Nicht** übernommen: Direktnachrichten (sie sind nur für Beteiligte sichtbar), Lesestände, Benachrichtigungs-Abos.

### 13.5 Offene Punkte

| # | Punkt | Wer entscheidet | Bis |
|---|---|---|---|
| 1 | **Hosting** bei Hetzner Cloud: Projekt und Zahlungsweg auf den Verein, AVV abschließen, wer betreibt | Vorstand + Admin | M0 |
| 2 | **Pilot-Rudel** auswählen | Vorstand | M1 |
| 3 | Datenschutz: deckt die Datenschutzordnung bzw. -information die App ab? Ggf. ergänzen; Vorstandsbeschluss | Vorstand | M1 |
| 4 | Name der App in der Oberfläche („clubforge“? „SV Beispiel“? „Rudel“?) und App-Icon | Vorstand / Mitglieder | M1 |
| 5 | Google-Workspace-Admin: SMTP-Relay freischalten (IP bzw. Konto), Abteilungskalender anlegen, Service Account, OAuth-Client für Zitadel-Google-Login | GWS-Admin | M1 |
| 6 | easyVerein: Zuordnung Gruppen → Abteilungen; API-Token mit Leserechten für die Beispiel-Instanz | Mitgliederverwaltung | M1 |
| 7 | Standard-Rudel und Abteilungs-Rudel festlegen (Startstruktur) | Abteilungsleitungen | M2 |
| 8 | Vereinsorte (Hallenbad, Freibad, Hausberg …) als Startliste | Abteilungsleitungen | M2 |
| 9 | Bisherige App: Kündigung auf den Umstieg terminieren | Vorstand | M3 |
| 10 | Apple Developer Account (99 $/Jahr) und Google-Play-Konto für Phase 5 | Vorstand | Phase 5 |
| 11 | **Kartenkacheln**: selbst gehostete PMTiles (Empfehlung, rund 5–10 GB im Object Storage) oder ein EU-Kachelanbieter mit AVV | Admin | Phase 3 |
| 12 | **Verhaltensregeln** für die App (F-CHAT-08 AK10): Text, Ansprechperson für Meldungen, Verhältnis zur Satzung bzw. Vereinsordnung | Vorstand | M2 |

---

## 14. Änderungsprotokoll

| Version | Datum | Änderung |
|---|---|---|
| 0.9 | 2026-10-24 | Glossar vereinfacht; § 13.4 Datenübernahme überarbeitet |
| 0.8 | 2026-10-15 | § 4.3 Fußnote ⁴: Neuigkeiten bearbeitet nur die verfassende Person, löschen auch Vereins-Admins; Rudel-Admins über die Moderation. § 5: „Geplante Neuigkeit nicht veröffentlicht“ (Glocke) |
| 0.7 | 2026-10-12 | F-CHAT-09 selbstlöschende Nachrichten (Rechte § 4.3, Datenmodell, Löschfristen § 10.4); NF-SEC-04 Verschlüsselung von Server-Datenträgern, Object Storage und Backups; Ende-zu-Ende-Verschlüsselung bewusst nicht im Umfang (§ 1.3) |
| 0.6 | 2026-10-12 | F-EVT-07 AK5: Ersteller sieht sein Event immer (Befund aus der Umsetzung von P3) |
| 0.5 | 2026-10-11 | F-EVT-11 Strecken (GPX) mit Karte, Höhenprofil und Bereinigung; § 8.8 Karten (selbst gehostete OSM-Kacheln); F-CHAT-08 Inhalte melden (Zuständigkeit, Eskalation, Entscheidungen, Verhaltensregeln), F-ADM-06 erweitert; Rechte, Benachrichtigungen, Datenmodell, API, Datenschutz, Phasen und offene Punkte 11–12 entsprechend ergänzt |
| 0.4 | 2026-10-10 | Verweis auf SPEC-plattform (clubforge); NF-I18N-01 auf de+en |
| 0.3 | 2026-10-10 | § 12.6 Vorbereitung auf Variante B (Verweis auf den Umstiegspfad in SPEC-v2 § 13) |
| 0.2 | 2026-10-08 | Hosting auf Hetzner Cloud festgelegt; Ausgangslage (§ 1.1) überarbeitet |
| 0.1 | 2026-10-08 | Erster vollständiger Entwurf auf Basis der Anforderungsrunde (Stack, Login, Rudel, Chat-Modell, Mitfahrten, Benachrichtigungen, Datenschutz-Optionen) |
