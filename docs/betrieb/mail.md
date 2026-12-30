# Mail

clubforge versendet Benachrichtigungen (Einladungen, Erinnerungen, Erwähnungen) auf Wunsch per E-Mail, dazu die Mails
der **Anmeldung per Link oder Code** ([Anmeldung](anmeldung.md)). Ohne SMTP-Zugang wird **keine Mail versendet**: Die
Benachrichtigungen in der App und per Push funktionieren trotzdem, der Anmeldeweg „Link per Mail“ aber nicht (die
Verwaltung zeigt ihn als nicht verfügbar). Ohne Zitadel und ohne eingerichteten Anbieter wie Google ist SMTP deshalb
Pflicht; für den Notfall gibt `deploy/admin.sh --link <adresse>` einen Anmelde-Link ohne Mail aus.

## SMTP einrichten

In `/opt/clubforge/deploy/.env` (der Installer schreibt die Platzhalter; `install.sh --smtp-host ...` setzt sie gleich):

```
CF_SMTP_HOST=smtp.beispiel-mailanbieter.de
CF_SMTP_PORT=587
CF_SMTP_USER=benachrichtigung@mein-verein.example
CF_SMTP_PASSWORD='geheim'
CF_SMTP_SECURITY=starttls            # none | starttls | ssl
CF_MAIL_FROM="Mein Verein <noreply@mein-verein.example>"
```

Dann übernehmen:

```bash
cd /opt/clubforge/deploy && docker compose up -d api worker
```

Hinweise:

- **Port 587 (starttls)** oder 465 (ssl) des Mailanbieters. Viele Cloud-Anbieter sperren ausgehend Port 25 (und teils
  465); bei Hetzner sind 25 und 465 für neue Konten gesperrt. Port 587 funktioniert.
- Das Passwort in einfachen Anführungszeichen schreiben, wenn es Sonderzeichen enthält.
- Einen Mailserver auf dem Vereinsserver selbst zu betreiben ist nicht vorgesehen; ein Relay des Domain-Anbieters oder ein
  Mailversanddienst mit EU-Rechenzentrum ist einfacher und zustellsicherer.

## Absender: SPF, DKIM, DMARC

Damit die Mails nicht im Spam landen, muss die **Absender-Domain** (`mein-verein.example` in `CF_MAIL_FROM`) den Versand
erlauben:

| Eintrag | Zweck | Wo er herkommt |
|---|---|---|
| **SPF** (TXT auf der Domain) | Welche Server dürfen für die Domain senden | Der Mailanbieter nennt den `include:...`-Eintrag |
| **DKIM** (TXT bzw. CNAME unter `selektor._domainkey`) | Mails sind signiert | Der Mailanbieter erzeugt den Schlüssel; Einträge übernehmen |
| **DMARC** (TXT auf `_dmarc`) | Was mit Mails ohne gültiges SPF/DKIM passiert | Anfangs `v=DMARC1; p=none; rua=mailto:postmaster@mein-verein.example`, später strenger |

Prüfen lässt sich das mit einer Testmail an ein Postfach bei einem großen Anbieter (Kopfzeilen „SPF: pass“, „DKIM: pass“)
oder mit einem der frei verfügbaren Prüfdienste für Mailzustellung.

## Aussehen und Zeitpunkt

Mails tragen Name, Logo und Farben des Vereins und unten Links zu Impressum und Datenschutz (Verwaltung › Auftritt).
Der Betreff sagt schon, worum es geht, zum Beispiel „Fällt aus: Lauftreff, Do 7. Januar“.

Die Übersicht (täglich oder montags) geht nicht an alle gleichzeitig raus: Jede Person hat eine feste Minute zwischen 7
und 8 Uhr. Das schont die Grenzen des Mailanbieters. Wer noch nie angemeldet war, bekommt keine Mails, solange der Verein
das so eingestellt hat.

## Mail der Anmeldung per Link

Die Mail mit dem Code im Betreff („482 913 ist dein Code“) schickt die API direkt nach der Anfrage (nicht der Worker), mit Link und sechsstelligem
Code, beides 15 Minuten gültig. Sie kommt nur, wenn die Adresse genau einem aktiven Mitglied gehört; die Anmeldeseite
antwortet in jedem Fall gleich. Je Adresse höchstens 3 Mails in 15 Minuten und 10 am Tag. Kommt keine Mail an: Adresse in
der Mitgliederquelle prüfen, Spam-Ordner, dann das Log der API (`docker compose logs api | grep -i mail`).

## Mail der Anmeldung (Zitadel)

Nur mit Zitadel (`--login` beim Installieren). Zitadel verschickt eigene Mails (Willkommens-Mail neuer Mitglieder, Passwort vergessen, E-Mail bestätigen). Den
SMTP-Zugang dafür richtet `zitadel-bootstrap` aus denselben `CF_SMTP_*`-Werten ein. Nach einer Änderung in `.env`:

```bash
cd /opt/clubforge/deploy && docker compose run --rm zitadel-bootstrap
```

Ohne `CF_SMTP_HOST` hat Zitadel keinen Mailversand. Dann funktionieren „Passwort vergessen“ und die Einladungen aus der
[Mitgliederquelle](mitgliederquelle.md) nicht; ein Admin setzt Passwörter in der Zitadel-Verwaltung. Die Einmalpasswörter von
`admin.sh` brauchen keine Mail. Ist `CF_SMTP_HOST` leer, lässt `zitadel-bootstrap` die SMTP-Einstellungen von Zitadel in
Ruhe; ein von Hand in der Zitadel-Verwaltung eingetragener Zugang gilt dann weiter. Ist er gesetzt, wird der Zugang „clubforge“
aktiv und ersetzt einen von Hand aktivierten.

## Web Push

Web-Push-Benachrichtigungen (Browser) brauchen keinen Zusatzdienst. Der Schlüssel (VAPID) wird beim ersten Start erzeugt und liegt
im Volume `api-keys`; er ist Teil jedes Backups (geht er verloren, müssen alle Browser Push neu erlauben). Push für die
Apps läuft über das [Push-Gateway](push-gateway.md) des Projekts und ist nicht Teil der Server-Installation.
