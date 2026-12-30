# Testdaten für Testinstanzen

Der Dienst `seed` (Profil `tools`) füllt eine **leere** Datenbank mit einem fiktiven Verein. Er gehört nur auf Test- und
Vorführinstanzen, nie auf einen Vereinsserver (siehe [Mitglieder](mitglieder.md)). Die sechs Testpersonen (Ada, Tom, Mia,
Pia, Ole, Eva mit `@example.org`) sind in jedem Thema dieselben, ihre Konten legt `zitadel-bootstrap` im Testbetrieb an.

## Testpersonen

Das gemeinsame Passwort steht als `TEST_USER_PASSWORD` in `deploy/.env`. Die Gruppen gelten für den Standard-Datensatz.

| Person | E-Mail | Rolle im Testverein |
|---|---|---|
| Ada Admin | `ada.admin@example.org` | Vereins-Admin, Admin in der Gruppe „Orga Kasse“ |
| Tom Trainer | `tom.trainer@example.org` | Gruppen-Admin Schwimmen, verantwortlich für Trainings |
| Mia Mitglied | `mia.mitglied@example.org` | normales Mitglied in 8 Gruppen |
| Pia Privat | `pia.privat@example.org` | nur in der Gruppe „Orga Kasse“, zu einem privaten Termin eingeladen |
| Ole Offline | `ole.offline@example.org` | Mitglied in Schwimmen und Rad (für Offline- und Sync-Tests) |
| Eva Extern | `eva.extern@example.org` | in keiner Gruppe, eine offene Beitrittsanfrage (sieht Vereinsweites und einzelne Termine, für die sie verantwortlich ist) |

## Themen

| Thema | Aufruf | Inhalt |
|---|---|---|
| Standard | `seed` | Testverein für die automatischen Tests: 400 Mitglieder, 100 Gruppen, 100.000 Nachrichten |
| `radsport` | `CF_SEED_THEME=radsport` | kleiner Radsportverein „Radtreff Beispiel“, 80 Mitglieder |
| `triathlon` | `CF_SEED_THEME=triathlon` | Triathlon- und Ausdauersportverein, der „gelebt“ aussieht (unten) |

```bash
CF_SEED_THEME=triathlon docker compose -f deploy/compose.yaml --profile tools run --rm seed
```

### Thema `triathlon`

Rund 190 Mitglieder, die Gruppen Schwimmen, Radfahren, Laufen, Triathlon, Freiwasser, Skilanglauf, Athletiktraining und
das Ligateam (auf Anfrage), dazu Vorstand, Trainer:innen, Kasse und Öffentlichkeitsarbeit (privat) und die
Wettkampforganisation (auf Anfrage). Zwei Jahre Vorlauf und gut drei Monate voraus:

- Trainings als Serien je Saison (Sommer April–September, Winter Oktober–März; Freiwasser Juni–August, Loipe
  Dezember–Februar mit Absagen bei Schneemangel), Weihnachtspause, Revision des Hallenbads, Wetterabsagen.
- Wettkämpfe als Einzeltermine mit allgemeinen Namen (Ligawettkämpfe der Landesliga, Rennen der 2. Triathlon-Bundesliga,
  Stadtlauf, Volkstriathlon am Baggersee, Crosslauf-Serie, Skimarathon …), Vereinstermine (Mitgliederversammlung,
  Sommerfest, Weihnachtsfeier).
- Zusagen mit plausibler Beteiligung, Mitfahrten zu auswärtigen Wettkämpfen, rund 4.000 bis 5.000 Nachrichten in Kanälen,
  Themen, Direktnachrichten und Termin-Chats, Neuigkeiten und Umfragen über die ganze Zeit. Was älter als 90 Tage ist, liegt
  außerhalb des Sync-Fensters; die App lädt ihn bei Bedarf nach.
- Die Fälle der Testpersonen (Rechte, Moderation, selbstlöschende Nachrichten …) wie im Standard-Seed, mit Texten des
  Themas. Anders als dort ist jede Testperson in sechs bis zehn Gruppen, damit eine Vorführung volle Kanäle und Kalender
  zeigt. Das Modul Integrationen bleibt aus. Anhänge des Themas entstehen nur mit S3.

Der Lauf dauert gut eine Minute. Danach rechnet der Worker die Serien bis zum Saisonende voraus und baut den Suchindex.

## Eigene Daten überlagern (`CF_SEED_DATA`)

Damit eine Testinstanz wie der eigene Verein aussieht, liest das Thema `triathlon` optional eine JSON-Datei. Sie bleibt
**außerhalb des Repos** (echte Namen von Verein, Orten und Wettkämpfen gehören nicht in den Code). Personen stehen nie
darin: Mitglieder bleiben erzeugt und fiktiv.

```bash
docker compose -f deploy/compose.yaml --profile tools run --rm \
  -v /srv/testinstanz/seed-data.json:/seed-data.json:ro \
  -e CF_SEED_THEME=triathlon -e CF_SEED_DATA=/seed-data.json seed
```

Beispiel mit allen Teilen: [docs/beispiele/seed-data.example.json](../beispiele/seed-data.example.json). Alles ist optional.

| Schlüssel | Inhalt |
|---|---|
| `club` | `name`, `short_name`: Marke des Vereins (wie unter Verwaltung › Verein und Marke) |
| `terms` | Begriffe wie dort im Reiter „Begriffe“, z. B. `{"group": {"one": "Trainingsgruppe", "other": "Trainingsgruppen", "gender": "f"}}` |
| `groups` | je Gruppe `name`, `description`, `color` (`#rrggbb`); Schlüssel: `alle`, `schwimmen`, `rad`, `lauf`, `triathlon`, `freiwasser`, `langlauf`, `athletik`, `wettkampf`, `vorstand`, `trainer`, `kasse`, `orga`, `presse` |
| `places` | je Ort `name`, `address`, `lat`/`lon`; bekannte Schlüssel ändern die Trainingsorte (`hallenbad`, `freibad`, `stadion`, `stadtwald`, `sportpark`, `vereinsheim`, `kraftraum`, `marktplatz`, `baggersee`, `loipe`, `turnhalle`), neue brauchen einen `name` und lassen sich in Wettkämpfen nutzen |
| `competitions` | Liste von Wettkämpfen: `title`, `date` (`JJJJ-MM-TT`), `time` (`HH:MM`, Standard 09:00), `duration_min` (Standard 240), `location` oder `place`, `groups` (leer = ganzer Verein), `description`, `league`, `rides` (Mitfahrten, Standard `true`), `key` (feste ID, sonst aus Titel und Datum) |
| `replace_competitions` | `true`: nur die Wettkämpfe aus der Datei; sonst kommen sie zu den allgemeinen des Themas dazu |
| `texts` | Textbausteine, z. B. `info_verein` (Info-Seite „Über den Verein“), `rules` (Verhaltensregeln), `rules_contact`, `dept_triathlon`/`dept_rad`/`dept_langlauf` (Abteilungen), `preview_rudel` (Gruppe mit Terminvorschau); die vollständige Liste nennt die Fehlermeldung bei einem unbekannten Schlüssel |

Passt die Datei nicht, bricht der Seed vor dem ersten Schreiben ab und nennt Datei und Feld, z. B.

```
/seed-data.json: passt nicht zum Format (docs/betrieb/testdaten.md)
  competitions.0.date: Input should be a valid date or datetime, month value is outside expected range of 1-12
```

## Ausrollen auf eine Testinstanz

Der Seed schreibt nur in eine leere Datenbank. Für eine bestehende Testinstanz heißt das: frisch aufsetzen (neues
Postgres-Volume) oder eine zweite Instanz anlegen. Danach:

1. Datei mit den eigenen Daten auf den Server kopieren (nicht ins Repo, nicht ins Image).
2. Stack starten (`docker compose up -d`), damit Migrationen und Zitadel mit den Testpersonen bereitstehen.
3. Seed wie oben mit `-v …:/seed-data.json:ro -e CF_SEED_THEME=triathlon -e CF_SEED_DATA=/seed-data.json` ausführen.
4. Kurz prüfen: Anmeldung als Testperson, Kalender, Kanäle. PowerSync übernimmt die Daten von selbst.
