# Erster Login und Admin

Nach der Installation gibt es **noch keine Person, die sich anmelden kann**, außer ihr habt dem Installer `--admin-first/--admin-last`
mitgegeben (dann existiert die erste Admin-Person schon; das Einmalpasswort steht auf der Konsole bzw. in `/root/clubforge-erste-anmeldung.txt`). Anmelden darf nur, wer als Mitglied in der
Datenbank steht **und** ein Konto in Zitadel (der Anmeldung) hat; beide werden über die E-Mail-Adresse verbunden.
`deploy/admin.sh` legt beides in einem Schritt an:

```bash
cd /opt/clubforge/deploy
sudo -u clubforge ./admin.sh vorstand@mein-verein.de Vera Vorstand
```

Ausgabe (gekürzt):

```
Fertig. Anmeldung unter: https://app.mein-verein.de
  Benutzername: vorstand@mein-verein.de
  Einmalpasswort: Aa1-...   (wird beim ersten Login geändert; nirgends gespeichert)
```

1. `https://app.mein-verein.de` öffnen, „Anmelden“.
2. Mit E-Mail-Adresse und Einmalpasswort anmelden; Zitadel verlangt sofort ein neues Passwort.
3. Die Person ist **Vereinsadmin** (`is_club_admin`): sie kann Gruppen anlegen, Mitglieder einsortieren und alles
   verwalten, was die Rolle erlaubt.

Das Einmalpasswort steht nur in dieser Ausgabe. Verloren? Den Befehl erneut mit derselben Adresse aufrufen ändert das
Passwort **nicht** (es meldet nur „existiert bereits“). Dann in der Zitadel-Verwaltung (siehe unten) ein neues Passwort
setzen.

Der Befehl ist wiederholbar: Gibt es die Mitgliedszeile schon, wird sie zum Vereinsadmin gemacht.

## Weitere Personen

Eine Oberfläche zum Anlegen von Mitgliedern gibt es noch nicht, die Anbindung an die Mitgliederquelle ist geplant (siehe
[Mitglieder](mitglieder.md)). Bis dahin:

```bash
sudo -u clubforge ./admin.sh --member tom@mein-verein.de Tom Trainer
```

legt ein normales Mitglied an, ebenfalls mit Einmalpasswort. Die Person tritt Gruppen selbst bei oder wird von einem
Admin hinzugefügt.

## Die Zitadel-Verwaltung

Zitadel hat eine eigene Verwaltungsoberfläche, die ihr für Passwort-Zurücksetzen, Mail-Vorlagen der Anmeldung und
Sperren braucht:

- Adresse: `https://login.mein-verein.de/ui/console`
- Benutzer: `zitadel-admin` (falls die Anmeldeseite einen Zusatz wie `@zitadel.login.mein-verein.de` verlangt, den sie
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
docker compose run --rm zitadel-bootstrap && docker compose restart zitadel-login      # Anmeldeseite (BRAND_*)
```

## Die App auf dem Handy

Die mobile App (iOS und Android) findet den Verein über die Adresse `https://app.mein-verein.de` (Instanz-Manifest
`/.well-known/clubforge.json`). Das Handy braucht nur diese Adresse bzw. einen Einladungslink bzw. QR-Code der
[Einladungsseite](../../site/join/index.html).
