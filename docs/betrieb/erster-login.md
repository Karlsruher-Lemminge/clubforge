# Erster Login und Admin

Nach der Installation gibt es **noch keine Person, die sich anmelden kann**, außer ihr habt dem Installer
`--admin-first/--admin-last` mitgegeben (dann existiert die erste Admin-Person schon; ihr erster Zugang steht auf der
Konsole bzw. in `/root/clubforge-erste-anmeldung.txt`). Anmelden darf nur, wer als aktives Mitglied in der Datenbank
steht. Wie man sich ausweist, legen die Anmeldewege fest ([Anmeldung](anmeldung.md)): ab Werk der **Link per Mail** an
eine Adresse des Mitglieds, dazu Anbieter wie Google, die Vereins-Admins in der Verwaltung einrichten, und auf Wunsch
Zitadel (`--login` beim Installieren).

`deploy/admin.sh` legt die erste Person an:

```bash
cd /opt/clubforge/deploy
sudo -u clubforge ./admin.sh vorstand@mein-verein.example Vera Vorstand
```

Ausgabe ohne Zitadel (gekürzt):

```
Fertig. Anmeldung unter https://app.mein-verein.example mit „Link per Mail“ und der Adresse vorstand@mein-verein.example.
Ohne Mailversand oder für den ersten Zugang dieser Link (15 Minuten gültig, einmal):
  https://app.mein-verein.example/api/v1/auth/email/link?t=…
```

1. Den Link öffnen und „Anmelden“ drücken, oder `https://app.mein-verein.example` öffnen, „Link per Mail“ wählen und die
   Adresse eingeben (braucht [Mailversand](mail.md)).
2. Die Person ist **Vereinsadmin** (`is_club_admin`): sie kann Gruppen anlegen, Mitglieder einsortieren, Anmeldewege
   einrichten (Verwaltung › Anmeldung) und alles verwalten, was die Rolle erlaubt.

Abgelaufen oder verloren? `./admin.sh --link vorstand@mein-verein.example` gibt jederzeit einen neuen Link aus, ohne Mail
(Notzugang, z. B. wenn der Mailversand nicht geht).

Mit Zitadel legt der Befehl zusätzlich ein Zitadel-Konto mit **Einmalpasswort** an, das beim ersten Login geändert
werden muss. Das Einmalpasswort steht nur in der Ausgabe; ein zweiter Aufruf mit derselben Adresse ändert es nicht
(„existiert bereits“), dann in der Zitadel-Verwaltung (siehe unten) ein neues setzen.

Der Befehl ist wiederholbar: Gibt es die Mitgliedszeile schon, wird sie zum Vereinsadmin gemacht.

Als Vereinsadmin brauchst du innerhalb von sieben Tagen einen [zweiten Schritt beim Anmelden](anmeldung.md#zweiter-schritt-passkey-oder-code)
(Passkey oder Authenticator-App). Die App fragt danach. Bewahre die Ersatzcodes gut auf.

## Weitere Personen

Am einfachsten kommen alle anderen aus der Mitgliederquelle: easyVerein oder eine CSV-Datei, in der Web-App unter
Verwaltung › Mitgliederquelle ([Mitglieder](mitglieder.md)). Einzelne Personen ohne Quelle:

```bash
sudo -u clubforge ./admin.sh --member tom@mein-verein.example Tom Trainer
```

legt ein normales Mitglied an (mit Zitadel ebenfalls mit Einmalpasswort). Die Person tritt Gruppen selbst bei oder wird von einem
Admin hinzugefügt.

## Die Zitadel-Verwaltung (nur mit Zitadel)

Zitadel hat eine eigene Verwaltungsoberfläche, die ihr für Passwort-Zurücksetzen, Mail-Vorlagen der Anmeldung und
Sperren braucht:

- Adresse: `https://login.mein-verein.example/ui/console`
- Benutzer: `zitadel-admin` (falls die Anmeldeseite einen Zusatz wie `@zitadel.login.mein-verein.example` verlangt, den sie
  anzeigt, diesen anhängen)
- Passwort: `ZITADEL_ADMIN_PASSWORD` aus `/opt/clubforge/deploy/.env`

**Zugriff beschränken.** Die Verwaltung ist standardmäßig aus dem ganzen Internet erreichbar (nur das Passwort schützt sie).
Besser auf die eigene Adresse beschränken: in `deploy/.env`

```
CONSOLE_ALLOW="203.0.113.7/32"
```

(mehrere Bereiche durch Leerzeichen, IPv6 möglich) und `docker compose up -d caddy`. Die Anmeldung der Mitglieder ist davon
nicht betroffen: Öffentlich sind nur die Anmeldeseite (`/ui/v2/login`) und was OIDC braucht (`/.well-known/`, `/oauth/v2/`,
`/oidc/v1/`, `/assets/v1/`, `/idps/callback/`). Alles andere von Zitadel – Console, alle Verwaltungs-, v2- und
gRPC-Schnittstellen, `/debug` – beantwortet Caddy für andere Adressen mit 403 (Positivliste). Ohne feste
Adresse: Zugriff über einen SSH-Tunnel wäre möglich, aber Caddy sieht dann die Docker-Adresse; in dem Fall `CONSOLE_ALLOW`
kurzzeitig öffnen.

Das Zitadel-Admin-Konto braucht ihr selten. Das Passwort steht nur in der `.env`; die `.env` ist Teil jedes Backups.

## Aussehen anpassen

Name und Farben des Vereins stehen in der `.env` (`CLUB_NAME`, `CLUB_PRIMARY`, `CLUB_LOGO`, ...; erläutert in den Kommentaren
der Datei). Logos kommen nach `deploy/branding/` und werden mit `CLUB_LOGO=/branding/<datei>` eingebunden. Nach Änderungen:

```bash
cd /opt/clubforge/deploy
docker compose build web && docker compose run --rm web && docker compose up -d api   # Web-App und Manifest
docker compose run --rm zitadel-bootstrap && docker compose restart zitadel-login      # nur mit Zitadel: Anmeldeseite
```

## Die App auf dem Handy

Die mobile App (iOS und Android) findet den Verein über die Adresse `https://app.mein-verein.example` (Instanz-Manifest
`/.well-known/clubforge.json`). Das Handy braucht nur diese Adresse bzw. einen Einladungslink bzw. QR-Code der
[Einladungsseite](../../site/join/index.html).
