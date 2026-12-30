# Vereinsmarke: Name, Logo, Farben, Begriffe

Dasselbe clubforge-Image passt für jeden Verein. Name, Logo, Farben und Begriffe stehen nicht im Image, sondern in
`deploy/.env` und in `deploy/branding/`. Der Server veröffentlicht sie im Instanz-Manifest
(`/.well-known/clubforge.json`); die Web-App und die native App lesen sie von dort, und mit Zitadel bekommt dessen
Anmeldeseite dieselben Farben und Logos. Auch die Mails tragen Name, Logo und Farben des Vereins; das Logo steckt in der Mail, sie lädt
nichts nach. Ihr müsst nichts bauen.

Ohne Angaben gilt der Name „Clubforge“ mit dem clubforge-Logo und den Standardfarben; Mails kommen von
„<Vereinsname> <noreply@app-host>“ (mit `CF_MAIL_FROM` in `deploy/.env` änderbar). Das Image enthält keine Logos eines Vereins.

## Beim Installieren angeben

Alle Angaben sind optional und stehen am Installer (`install.sh`), an der cloud-init-Datei oder in der `terraform.tfvars`
der OpenTofu-Vorlagen (Variablennamen unten). Mit Logo, Farben und Admin-Person kommt ihr mit **einem Befehl** zu einem
laufenden System im Vereinsdesign:

```bash
sudo bash install.sh \
  --app app.mein-verein.example --sync sync.mein-verein.example \
  --email vorstand@mein-verein.example --smtp-host smtp.example.org \
  --club "Radtreff Beispiel" --short-name Radtreff \
  --logo https://mein-verein.example/logo-weiss.svg --logo-light ./logo-dunkel.svg \
  --primary '#117733' --dark '#0a2a14' --accent '#88ccaa' \
  --group-one Gruppe --group-other Gruppen --group-gender f \
  --admin-first Vera --admin-last Vorstand
```

| Option (`install.sh`, `branding.sh`) | tfvars-Variable | Bedeutung |
|---|---|---|
| `--club NAME` | `club_name` | Vereinsname (App, Anmeldung, Mails, Seitentitel) |
| `--short-name NAME` | `short_name` | Kurzname, Standard: Vereinsname |
| `--logo QUELLE` | `logo` | Logo für **dunklen** Grund (weiß/hell): Kopfzeile und Startseite der App |
| `--logo-light QUELLE` | `logo_light` | Logo für **hellen** Grund (dunkel): Anmeldeseite im hellen Modus |
| `--favicon QUELLE` | `favicon` | Symbol im Browser-Tab; ohne Angabe das Logo für hellen Grund, sonst das Logo |
| `--primary #rrggbb` | `color_primary` | Hauptfarbe (Schaltflächen, Links) |
| `--dark #rrggbb` | `color_dark` | Kopfzeile und dunkler Grund; weißer Text muss darauf lesbar sein |
| `--accent #rrggbb` | `color_accent` | Akzent auf dunklem Grund |
| `--signal #rrggbb` | `color_signal` | Ungelesen-Zähler |
| `--primary-dark #rrggbb` | – | Hauptfarbe im dunklen Modus, Standard: Akzent |
| `--group-one`, `--group-other`, `--group-gender m\|f\|n` | `group_one`, `group_other`, `group_gender` | Begriff für Gruppen (Standard: „Gruppe“, „Gruppen“, weiblich), Einzahl, Mehrzahl, grammatisches Geschlecht; ohne Mehrzahl gilt die Einzahl, ohne Geschlecht sächlich |
| `--admin-first`, `--admin-last` [`--admin-email`] | `admin_first`, `admin_last` | Erste Admin-Person gleich anlegen (E-Mail: `--email`, wenn `--admin-email` fehlt) |

**QUELLE** ist ein Pfad zu einer Datei auf dem Server, eine **https-Adresse** (für cloud-init und OpenTofu der praktische Weg)
oder `/branding/<datei>` für eine Datei, die schon in `deploy/branding/` liegt. Erlaubt sind SVG, PNG, WebP und JPEG bis 2 MB;
SVG mit Skript oder Ereignisattributen wird abgelehnt. Die Datei wird nach `deploy/branding/` kopiert und von Caddy unter
`/branding/…` ausgeliefert. Wer eine Logo-Adresse nicht hat, legt die Datei per `scp` ab und gibt den Pfad an.

Farben prüft der Installer (`#rrggbb`); ist die dunkle Farbe für weißen Text oder die Hauptfarbe für Schaltflächen zu hell,
warnt er. Die App stellt Texte zusätzlich selbst auf lesbaren Kontrast ein.

Erste Admin-Person: Mit `--admin-first/--admin-last` legt der Installer das Konto am Ende an. Bei interaktivem Aufruf
steht der Anmelde-Link (15 Minuten gültig, mit Zitadel ein Einmalpasswort) einmal auf der Konsole, bei `--yes` und cloud-init in `/root/clubforge-erste-anmeldung.txt`
(nur root lesbar): weitergeben und die Datei löschen, wie die Datei mit dem Backup-Schlüssel.

## Später ändern, ohne Neuinstallation

```bash
sudo -u clubforge /opt/clubforge/deploy/branding.sh --club "Sportfreunde Muster" \
  --logo ./neues-logo-weiss.svg --primary '#b3541e' --dark '#3a1d0b' --accent '#f2b27a'
```

`branding.sh` schreibt `deploy/.env`, legt die Dateien unter `deploy/branding/` ab und startet nur API, Worker und, falls
vorhanden, die Anmeldeseite von Zitadel neu (dauert wenige Sekunden). Nur angegebene Werte ändern sich: Ein neues Logo
für dunklen Grund (`--logo`) lässt das für hellen Grund (`--logo-light`) unverändert; wechselt der Verein, beide angeben.
Mit `--no-apply` schreibt es nur, ohne neu zu starten. Geräte holen das Manifest beim nächsten Start; der
Browser darf es bis zu 5 Minuten zwischenspeichern.
Updates (`update.sh`) lassen `.env` und eigene Dateien in `deploy/branding/` unberührt.

Von Hand geht es auch: die `CLUB_*`-Werte in `deploy/.env` ändern (`CLUB_NAME`, `CLUB_SHORT_NAME`, `CLUB_LOGO`, `CLUB_LOGO_LIGHT`,
`CLUB_FAVICON`, `CLUB_PRIMARY`, `CLUB_PRIMARY_DARK`, `CLUB_DARK`, `CLUB_ACCENT`, `CLUB_SIGNAL`, `CLUB_GROUP_*`), dann
`docker compose up -d --force-recreate api worker` und mit Zitadel
`docker compose run --rm zitadel-bootstrap && docker compose restart zitadel-login`.
Feinere Einstellungen der Anmeldeseite (`BRAND_*`, eigene Schrift) stehen als Kommentar in der `.env`; sie haben Vorrang vor den
`CLUB_*`-Werten. Schriftpaar, Farbschema und eine eigene Schrift der App (`CLUB_FONT`, `CLUB_SCHEME`, `CLUB_CUSTOM_FONT_*`)
erklären die Kommentare in der `.env`.

## In der App ändern (Verwaltung)

Vereins-Admins ändern Name, Kurzname, Farben, Schrift, Farbschema, Logos (PNG, JPEG, WebP, ICO oder ein einfaches SVG,
höchstens 512 KB) und die Begriffe auch in der App unter **Verwaltung › Verein und Marke** (Verwaltung: im Web in der Seitenleiste, in der App
unter Verein), auf den Reitern „Name und Farben“, „Logo und Schrift“ und „Begriffe“. Ein neues Logo gilt
sofort, alles andere mit „Speichern“ unten. Die Werte liegen in der Datenbank und gehen der `.env` vor; „Auf Startwerte zurücksetzen“ lässt wieder die `.env` gelten. Web und App
übernehmen sie beim nächsten Laden des Manifests. Die Anmeldeseite setzt der Worker gleich mit (Farben, Logos, Icon;
ein SVG oder ICO aus der Verwaltung nur in der App); was in der Verwaltung fehlt, kommt aus `CLUB_*` und `deploy/branding/`. Die Anmeldeseite
hält ihre Gestaltung bis zu etwa einer Stunde zwischengespeichert; sofort sichtbar wird die
neue Marke mit `docker compose restart zitadel-login`. `BRAND_*` aus der `.env` gelten nur beim Abgleich durch
`branding.sh` bzw. `zitadel-bootstrap`: Ändert `branding.sh` die Marke, gilt auf der Anmeldeseite wieder die `.env`, bis
jemand in der Verwaltung speichert.

## Web-App zum Installieren

Die Web-App lässt sich am Computer (Chrome, Edge, Safari ab macOS 14) und auf dem Handy als App installieren
(Anleitung: [Am Computer installieren](desktop-app.md)). Das Manifest dafür (`/api/v1/webapp/manifest.webmanifest`) erzeugt der
Server aus der Marke: Name und Kurzname, die dunkle Farbe als Fenster- und Startfarbe, die App-Symbole (192 und 512 px,
dazu „maskable“ für Android und 180 px für iPhone und iPad). Quelle der Symbole ist das erste **Rasterbild** unter Favicon,
Logo und Logo für hellen Grund, zuerst aus der Verwaltung, dann aus `deploy/branding/`. Ein SVG wird nicht gerastert;
ohne Rasterbild tragen die Symbole das clubforge-Symbol. Für das eigene Symbol also ein quadratisches PNG (am besten
512 px oder größer) als Favicon hinterlegen. Ein Logo mit Transparenz steht auf einer deckenden Fläche: helle Logos auf der
dunklen Vereinsfarbe, dunkle auf Weiß. Wer die Web-App schon installiert hat, sieht ein neues Symbol, sobald der Browser
das Manifest neu liest (Chrome nach einigen Tagen, Safari erst nach erneutem Hinzufügen).

## Was nicht aus dem Image kommt

- Das App-Symbol und der Name unter dem Symbol der **nativen** App sind Teil der veröffentlichten App (eine App für alle
  Vereine); das Vereinsdesign erscheint nach dem Verbinden mit dem Verein.
