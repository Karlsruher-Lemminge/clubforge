# Fehlerbehebung

Erster Schritt immer: `sudo -u clubforge /opt/clubforge/deploy/check.sh` und, was rot ist, in
`docker compose logs --tail=100 <dienst>` ansehen (in `/opt/clubforge/deploy`). Die Installation protokolliert nach
`/var/log/clubforge-install.log` (nur mit cloud-init bzw. wenn dorthin umgeleitet).

## Häufige Fehler

| Symptom | Ursache | Lösung |
|---|---|---|
| Installer: „DNS stimmt nicht“ | Eintrag fehlt, falsch oder noch nicht verbreitet | [DNS](dns.md) prüfen (`dig`), warten, Installer erneut starten |
| Browser: Zertifikatsfehler / `check.sh`: „kein Zertifikat abrufbar“ | Caddy hat (noch) kein Zertifikat | Siehe [Zertifikat kommt nicht](#zertifikat-kommt-nicht) |
| `docker compose` meldet „unknown tag `!override`“ oder ähnlich | Compose älter als 2.24 | Docker aus dem offiziellen Repository installieren (der Installer tut das) |
| Dienste werden beendet („Killed“, `exit 137`) | Zu wenig Arbeitsspeicher (unter 4 GB) | Größeren Server wählen oder vorübergehend Swap einrichten |
| Installer/Update: „Image … nicht abrufbar“ | Version gibt es nicht, Registry nicht erreichbar oder Docker-Hub-Ratenlimit | Version prüfen (<https://hub.docker.com/r/cygnusbn/clubforge/tags>); mit `--image ghcr.io/cygnusb/clubforge` die andere Registry nehmen |
| Web-App zeigt kurz Name/Farben von „Clubforge“ oder nie die des Vereins | Das Manifest `/.well-known/clubforge.json` fehlt oder die API läuft nicht | `check.sh` (Abschnitt Endpunkte); Name und Farben stehen in `.env` (`CLUB_*`), danach `docker compose up -d --force-recreate api` |
| Logo oder Favicon fehlt | Die Datei liegt nicht in `deploy/branding/` oder `CLUB_LOGO`/`CLUB_FAVICON` zeigt auf einen anderen Namen | Datei nach `deploy/branding/` legen, `CLUB_LOGO=/branding/<datei>` setzen, API neu starten |
| `api` startet nicht, Log nennt OIDC/Zitadel | Zitadel noch nicht fertig (erster Start dauert Minuten) oder Zertifikat fehlt | Warten, `check.sh --wait 600`; sonst Zertifikat-Abschnitt |
| Anmeldung: „Kein aktives Mitglied mit dieser Adresse gefunden“ | Person ist nicht als Mitglied angelegt oder die E-Mail weicht ab | `admin.sh` bzw. `admin.sh --member` mit **derselben** Adresse (Groß-/Kleinschreibung egal) |
| Anmeldung: Zitadel zeigt „Benutzer nicht gefunden“ | Zitadel-Konto fehlt | `admin.sh` erneut aufrufen (legt es an, wenn nur die Datenbankzeile existiert) |
| Passwort vergessen | – | Zitadel-Verwaltung, Nutzer, „Passwort setzen“; oder Mail-Weg einrichten ([Mail](mail.md#mail-der-anmeldung-zitadel)) |
| Verwaltung `/ui/console` liefert 403 | `CONSOLE_ALLOW` schränkt ein | Eigene Adresse in `CONSOLE_ALLOW` eintragen, `docker compose up -d caddy` |
| Platte voll | Logs, Images, Backups | `df -h`; `docker image prune` (entfernt auch die alten Versionen; für `update.sh --rollback` die vorige Version behalten); Backups älter als `BACKUP_KEEP_DAYS` löschen; Platte vergrößern |
| Mails kommen nicht an | SMTP nicht gesetzt oder Absender nicht freigegeben | [Mail](mail.md), `docker compose logs worker` |
| `backup.sh`: „BACKUP_AGE_RECIPIENT fehlt“ | Kein Backup-Schlüssel in der `.env` | Schlüssel erzeugen und eintragen ([Backups](backups.md#verschlüsselung-und-schlüssel)) |
| Neues Handy/Browser zeigt alte Version der Web-App | Service Worker / Cache | Seite neu laden; `sw.js` und `index.html` sind „no-cache“, nach `update.sh` reicht ein Neuladen |

## Zertifikat kommt nicht

Caddy holt das Zertifikat selbst und meldet Fehler im Log:

```bash
docker compose logs --tail=200 caddy | grep -i -E "error|challenge|acme|obtain"
```

Typische Gründe:

1. **Port 80 ist zu.** Let's Encrypt prüft über Port 80. Die Firewall des Anbieters (Hetzner Firewall, AWS Security Group, Google
   Firewall-Regel) und `ufw status` müssen 80 **und** 443 erlauben. Test von außen: `curl -I http://app.mein-verein.de`
   muss Antwort `308` liefern. `check.sh` zeigt „Port 80“ im Abschnitt „Endpunkte“ (von innen, kann Firewalls davor nicht sehen).
2. **DNS zeigt woandershin** oder ein **AAAA-Eintrag** stimmt nicht (Let's Encrypt nimmt IPv6, wenn vorhanden). AAAA entfernen oder
   korrigieren ([DNS](dns.md#ipv6)).
3. **Rate-Limit** von Let's Encrypt nach vielen Fehlversuchen (etwa 5 pro Stunde je Name). Eine Stunde warten, Ursache beheben.
4. **Testumgebung vergessen**: `ACME_CA` in der `.env` zeigt auf `acme-staging`. Zeile entfernen, `docker compose down`,
   `docker volume rm clubforge_caddy-data`, `docker compose up -d`.
5. Ein **Proxy/CDN** vor dem Server (Cloudflare) fängt die Prüfung ab.

Nach der Korrektur holt Caddy das Zertifikat beim nächsten Versuch von selbst (nach Minuten); `docker compose restart caddy`
beschleunigt das.

## Hostnamen nachträglich ändern

Zitadel legt seine Domain bei der ersten Initialisierung fest. Ändert man `LOGIN_HOST` oder die Adressen später, sind
Anmeldungen kaputt. Der Weg über ein neues Zitadel (die Vereinsdaten bleiben):

1. Backup ziehen (`backup.sh`).
2. Stack anhalten, neue Namen in `.env` setzen (`APP_HOST`, `SYNC_HOST`, `LOGIN_HOST`, `*_ORIGIN`, `PUBLIC_HOST`), DNS umstellen.
3. Die Zitadel-Datenbank und die Bootstrap-Daten verwerfen:

   ```bash
   docker compose down
   docker compose up -d postgres
   docker compose exec -T postgres psql -U postgres -c 'DROP DATABASE zitadel WITH (FORCE)' -c 'CREATE DATABASE zitadel'
   docker volume rm clubforge_zitadel-bootstrap
   docker compose up -d
   ```

4. Alle Personen brauchen neue Zitadel-Konten (`admin.sh` pro Person; die Mitgliedszeilen bleiben). Außerdem melden sich Geräte neu
   an, da sich die Adressen geändert haben, und die App muss den Verein neu hinzufügen.

Das ist Handarbeit und trifft alle Mitglieder; deshalb die Namen vorher festlegen.

## Dienste neu starten, Stack neu aufbauen

```bash
cd /opt/clubforge/deploy
docker compose restart api worker            # einzelne Dienste
docker compose up -d                         # Soll-Zustand herstellen
docker compose up -d --force-recreate caddy  # nach Änderungen in der .env
```

Daten gehen dabei nicht verloren (Volumes bleiben). **Nicht** `docker compose down -v` verwenden: das löscht die Volumes
(Datenbank, Schlüssel, Zertifikate).

## Wenn nichts mehr geht

1. `check.sh` und `docker compose ps -a` sichern (Ausgabe speichern).
2. Letztes Backup vorhanden? `ls -l /var/backups/clubforge`.
3. Notfalls neuen Server aufsetzen und aus dem Backup wiederherstellen ([Backups](backups.md#auf-einem-neuen-server-totalausfall-umzug)).
   Das dauert etwa eine Stunde, wenn Schlüssel und Backup bereitliegen.
