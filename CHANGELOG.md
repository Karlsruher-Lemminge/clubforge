# Änderungen

Alle nennenswerten Änderungen aus Sicht der Nutzenden und der Vereine, die clubforge betreiben.
Format nach [Keep a Changelog](https://keepachangelog.com/de/1.1.0/), Versionierung nach
[Semantic Versioning](https://semver.org/lang/de/) (Regeln: [docs/versionen.md](docs/versionen.md)).

## [Unveröffentlicht]

### Hinzugefügt

- **Mitfahrten.** Wer mit dem Auto zu einem Termin fährt, bietet im Termin freie Plätze an: Abfahrt, Treffpunkt
  (frei oder ein Vereinsort), Plätze, Notiz und Rückfahrt; dabei lässt sich gleich zusagen. Andere sehen die Belegung
  („1 von 3 frei“), steigen mit einem Tipp zu oder wieder aus, auch offline; ist die Fahrt inzwischen voll, sagt die App
  das. Wer fährt, kann die Fahrt ändern, Mitfahrende entfernen und mit Grund absagen. Wird der Termin abgesagt, sind
  seine Fahrten als „Termin abgesagt“ gekennzeichnet und leben wieder auf, wenn die Absage zurückgenommen wird.
- **Hinweis in der Terminliste:** „Du fährst bei … mit, 07:30 ab …“, „Du fährst, 2 Mitfahrende“ oder die freien Plätze.
- **Fahrt-Chat** für die Person, die fährt, und die Mitfahrenden. Wer aussteigt, kann nicht mehr schreiben und sieht
  neue Nachrichten nicht mehr; wer neu zusteigt, liest den bisherigen Verlauf.
- **Benachrichtigungen zu Mitfahrten:** neue Fahrt (an Zugesagte ohne Fahrt), jemand steigt zu oder aus (an die Person,
  die fährt), Fahrt geändert und Fahrt abgesagt oder aus der Fahrt entfernt (an die Mitfahrenden, kurz vor der Abfahrt
  mit hoher Priorität).
- **Umfragen und Terminfindung** in Kanälen, Themen, Event-Chats, Fahrt-Chats und Direktnachrichten: Über das Symbol neben dem
  Eingabefeld entsteht eine Umfrage als Nachricht. Abstimmung mit Einfach- oder Mehrfachauswahl (2–20 Optionen), optional
  anonym, mit Frist, „Mitglieder dürfen Optionen ergänzen“ und Ergebnissen sofort, nach der eigenen Stimme oder nach dem
  Ende. Abgestimmt wird direkt in der Nachricht, auch offline; die Stimme lässt sich bis zur Frist ändern. Wer die Umfrage
  angelegt hat, kann sie beenden und wieder öffnen. In Kanal und Thema braucht es das Recht „Umfragen anlegen“.
- **Terminfindung** mit Datum, Datum und Zeit oder Zeitspanne, Antworten Ja / Wenn nötig / Nein, Ergebnis-Matrix und
  markierter bester Option. „Termin anlegen“ öffnet das Termin-Formular vorbelegt und kann alle mit „Ja“ direkt als
  „Dabei“ vormerken (sie werden benachrichtigt).
- **Offene Umfragen** auf der Startseite: Umfragen, bei denen man noch nicht abgestimmt hat.
- Benachrichtigungen „Neue Umfrage in abonnierter Unterhaltung“ und „Umfrage-Erinnerung“ (24 Stunden vor der Frist an
  alle, die noch nicht abgestimmt haben), einzeln einstellbar.
- **Neuigkeiten.** Wer darf (Vorstand für den ganzen Verein, Rudel-Admins für ihr Rudel), schreibt Ankündigungen mit Titel
  und Text (fett, kursiv, Links, Listen, Überschriften) an den Verein oder an ein oder mehrere Rudel – sofort, als Entwurf
  oder zu einem festen Zeitpunkt. Optionen: oben anheften bis zu einem Datum, Kommentare erlauben, „Wichtig“. Die
  Startseite zeigt angeheftete und die neuesten drei, „Alle Neuigkeiten“ lässt sich nach Rudel filtern; Mitglieder
  reagieren mit Emojis und kommentieren. Benachrichtigung „Neue Neuigkeit“ per Push und Glocke. „Wichtig“ dürfen nur
  Vereinsrollen mit Freigabe (Vorstand) setzen, nach der Rückfrage „An N Personen senden?“; die Mail geht dann an alle in
  der Zielgruppe, auch an Personen, die Mails abgeschaltet haben. Neuigkeiten erscheinen in der Suche.
- **Anhänge.** Bilder und Dateien (PDF, Office, ZIP, GPX) in Nachrichten (bis 10), an Terminen und Events (bis 10) und
  an Neuigkeiten (bis 10 Bilder, 20 Anhänge); Bilder bis 10 MB, andere Dateien bis 20 MB. Bilder erscheinen als
  Vorschau, ein Tipp öffnet sie groß. Der Server entfernt Ortsangaben und andere Metadaten aus Fotos und prüft den
  Dateityp am Inhalt, nicht am Namen. Ohne Netz zeigen Bilder einen Platzhalter und Dateien einen Hinweis statt eines
  Fehlers; Strecken mit Höhenprofil sind auch offline da.
- **Strecken (GPX) an Terminen:** Distanz, Höhenmeter, Rundkurs, eine Linie und das Höhenprofil direkt im Termin. Wer
  hochlädt, erfährt, ob die Datei Zeitstempel enthält, und kann Start und Ziel (je 300 m) ausblenden; Zeitstempel,
  Puls und Gerätedaten speichert der Server nicht. Strecken eines Termins ersetzen die des Events. Benachrichtigung
  „Strecke hinzugefügt oder geändert“ an alle mit Zusage (Push nur, wenn der Termin in weniger als 24 Stunden beginnt).
- **Profilbild:** im Profil hochladen oder entfernen; es erscheint in Listen und im Verzeichnis.
- Nachrichten dürfen nur aus Anhängen bestehen; Chat-Liste und Benachrichtigung zeigen dann „📷 Foto“ bzw. „📎 Datei“.
- In der App für iOS und Android: Foto aufnehmen, aus der Mediathek wählen (iPhone-Fotos im HEIC-Format kommen als
  JPEG an) oder eine Datei aus der Dateien-App anhängen.
- **Karten.** Strecken erscheinen auf einer Karte mit Start, Ziel und Zoom auf die ganze Strecke, auf Wunsch im
  Vollbild; tippt man ins Höhenprofil, zeigt die Karte die Stelle samt Distanz und Höhe. Am Termin zeigt eine kleine
  Karte den Vereinsort, bei Mitfahrten den Treffpunkt; „Route planen“ öffnet die Karten-App des Geräts. Die Karte kommt
  vom Server des Vereins, kein fremder Kartendienst sieht, wer was anschaut. Ohne Netz bleibt es bei der Linie ohne
  Hintergrund. In den Apps für iOS und Android braucht die Karte eine neue App-Version.
- **PDF-Vorschau:** PDF-Anhänge zeigen ihre erste Seite statt eines Symbols.

### Betrieb

- Anhänge brauchen S3-kompatiblen Speicher (`CF_S3_*`, empfohlen Hetzner Object Storage, getrennt von den Backups):
  `gen-env.sh --s3-…`, `install.sh`, cloud-init und die OpenTofu-Vorlagen nehmen die Angaben auf, `check.sh` prüft die
  Verbindung. Ohne Angaben läuft alles wie bisher, die App blendet Anhänge aus. Im Testsystem speichert der optionale
  Dienst `s3` (VaultS3, Profil `s3`) die Dateien lokal. Siehe [docs/betrieb/anhaenge.md](docs/betrieb/anhaenge.md).
- Karten sind optional: `deploy/maps.sh --region bw|de|de-alpen` (oder `--bbox`) lädt die Region einmalig in das Volume
  `maps-data` (Baden-Württemberg rund 1 GB, Deutschland 7,4 GB; mit `--maxzoom 14` etwa die Hälfte), Caddy liefert sie
  unter `/maps/` aus. Halbjährlich mit `--force` aktualisieren; `update.sh` lässt die Karte unberührt, `check.sh` prüft
  sie. Siehe [docs/betrieb/karten.md](docs/betrieb/karten.md).
- Das Image enthält `pdftoppm` (poppler-utils) für die PDF-Vorschau; Migration `0025` merkt sich deren Zustand.

## [0.1.1] - 2026-10-14

### Geändert

- **Fertige Images statt Bau auf dem Vereinsserver.** Server, Web-App und Betriebsdateien liegen in einem Image
  (`docker.io/cygnusbn/clubforge`, auch als `ghcr.io/cygnusb/clubforge`; `linux/amd64` und `linux/arm64`). Der Installer
  holt es per `--version`, ohne Git und ohne Zugang zum Repository; `update.sh` zieht neue Versionen, übernimmt die
  Betriebsdateien aus dem Image (eigene `.env`, `caddy/extra/` und eigenes Branding bleiben) und kennt `--rollback`.
  `install.sh` steht auf der Projektseite samt Prüfsumme (kein `curl | bash` nötig). Der Weg über Git (`--ref`, `--repo`)
  bleibt für Entwickler.
- **Eine Web-App für jeden Verein.** Name, Farben, Logo, Favicon und Begriffe liest die Web-App zur Laufzeit aus dem
  Instanz-Manifest des Servers; bis es da ist (erster Besuch), zeigt sie einen neutralen Ladezustand statt eines falschen
  Designs. Seitentitel, Themenfarbe und Tab-Symbol folgen dem Verein. Logos und Favicon liegen in `deploy/branding/` und
  werden von dort ausgeliefert (`CLUB_LOGO`, neu `CLUB_FAVICON`).
- **Vereinsmarke und erste Admin-Person beim Installieren.** `install.sh`, `cloud-init.yaml` und die OpenTofu-Vorlagen nehmen Name,
  Kurzname, Logos (Datei oder https-Adresse), Favicon, Farben, Begriff für Gruppen und die erste Admin-Person entgegen: ein Befehl
  (oder eine `terraform.tfvars`) bis zum laufenden Vereinsserver. Dieselben Werte prägen Web-App, App und die Zitadel-Anmeldeseite.
  Nachträglich ändern mit `deploy/branding.sh`, ohne Neuinstallation.
- `restore.sh` nimmt ohne Angabe das neueste Backup.
- Der Standard-Projektname ist `clubforge` (vorher `clubforge-spike`), lokale Images heißen `clubforge:dev` und `clubforge-e2e:dev`.
  Bestehende Installationen behalten den in `.env` gesetzten `COMPOSE_PROJECT_NAME` und damit ihre Volumes.
- `cloud-init.yaml` und die OpenTofu-Vorlagen holen kein Git mehr: `clubforge_version`, `clubforge_image`,
  `install_url` und `install_sha256` ersetzen `repo_url` und `ref`.

### Behoben

- `install.sh` brach beim Erzeugen des Backup-Schlüssels ohne Meldung ab (gefunden beim Test auf einer Hetzner-VM).
- Push-Nachrichten schlugen auf Instanzen mit Port in der Adresse fehl, wenn kein `CF_VAPID_SUBJECT` gesetzt war.

### Erprobt

- Installation auf Hetzner Cloud (CAX11, Ubuntu 24.04) mit der OpenTofu-Vorlage: echte Let's-Encrypt-Zertifikate,
  Backup und Restore-Probe, siehe [docs/betrieb/erprobt.md](docs/betrieb/erprobt.md).

## [0.1.0] - 2026-10-14

Erste Fassung für den Pilotbetrieb. Funktionen und Schnittstellen können sich noch ändern.

### Hinzugefügt

- **Termine und Serien** mit Zusage, Absage und „vielleicht“, Warteliste, Anmeldeschluss und Teilnehmerlimit;
  Serientermine mit Ausnahmen.
- **Gruppen** („Rudel“, im Verein frei benennbar) und Abteilungen: offen, auf Anfrage oder privat, mit Mitgliedern,
  Verantwortlichen und eigenen Terminen.
- **Chats**: Gruppen- und Terminchats mit Themen, Direktnachrichten, Erwähnungen, Lesestand und Blockieren;
  selbstlöschende Nachrichten.
- **Benachrichtigungen** per Push (App und Browser), E-Mail und Glocke; je Person und Ereignis einstellbar, mit
  Ruhezeit und Erinnerungen.
- **Mitgliederverzeichnis und Profil**: Angaben wie Telefon oder Strava, pro Feld freigegeben für niemanden, die
  eigene Gruppe oder alle.
- **Suche** über Termine, Chats und Mitglieder.
- **Kalender-Abo** (iCal) für Apple, Google und Outlook Kalender, wahlweise nur eigene Zusagen oder alle Termine.
- **Offline zuerst**: Die App liest aus einer lokalen Datenbank; Änderungen werden gesendet, sobald eine Verbindung
  besteht. Rechte werden in der Datenbank erzwungen, nicht nur in der Oberfläche.
- **Mehrere Vereine in einer App**: Verein per Adresse oder Einladungslink verbinden und wechseln; jeder Verein
  betreibt seinen eigenen Server mit eigenem Aussehen, Logo und Begriffen.
- **Web-Ansicht** mit Seitenleiste und dieselbe Oberfläche für iOS, Android und Browser, hell und dunkel.
- **Anmeldung** über Zitadel (OIDC) im Vereinsdesign.
- **Über die App** im Profil: Version der App und des Servers, Lizenz, Hinweis „Bitte App aktualisieren“, wenn ein
  Verein eine neuere App verlangt.
- Projektwebseite mit Einladungsseite; Versionsauskunft des Servers unter `/api/v1/version`.

### Betrieb

- **Installer für einen eigenen Server** (`deploy/install.sh`, Debian 12/13 oder Ubuntu 24.04): drei Hostnamen mit
  automatischem Let's-Encrypt-Zertifikat, Firewall, Sicherheitsupdates, erste Admin-Person per `deploy/admin.sh`.
- **Backups und Wiederherstellung**: tägliches verschlüsseltes Backup beider Datenbanken, optional in
  S3-kompatiblen Speicher; Wiederherstellung auch auf einem neuen Server, Probelauf mit `restore.sh --verify`.
- **Updates** auf eine neue Version mit Rückweg (`deploy/update.sh`) und Gesundheitsprüfung (`deploy/check.sh`).
- **Vorlagen für Hetzner Cloud, AWS und Google Cloud** (OpenTofu, cloud-init) mit Schritt-für-Schritt-Anleitung.
- **Betriebsanleitung** für Vereine unter [docs/betrieb/](docs/betrieb/README.md).

### Bekannte Einschränkungen

- Mitglieder werden noch von Hand angelegt (`deploy/admin.sh --member`); der Abgleich mit easyVerein folgt.
- Der Installer ist bisher nur im Trockenlauf und lokal getestet, noch nicht auf einem frischen Cloud-Server.
- Native Push-Nachrichten (APNs/FCM) und Store-Builds fehlen noch; Push gibt es im Browser.

[Unveröffentlicht]: https://github.com/cygnusb/clubforge/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/cygnusb/clubforge/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/cygnusb/clubforge/releases/tag/v0.1.0
