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
| Installer/Update: „Image … nicht abrufbar“ | Version gibt es nicht, Registry nicht erreichbar oder Docker-Hub-Ratenlimit | Version prüfen (<https://hub.docker.com/r/clubforgeapp/clubforge/tags>); mit `--image ghcr.io/karlsruher-lemminge/clubforge` die andere Registry nehmen |
| Web-App zeigt kurz Name/Farben von „Clubforge“ oder nie die des Vereins | Das Manifest `/.well-known/clubforge.json` fehlt oder die API läuft nicht | `check.sh` (Abschnitt Endpunkte); Name und Farben stehen in `.env` (`CLUB_*`), danach `docker compose up -d --force-recreate api` |
| Logo oder Favicon fehlt | Die Datei liegt nicht in `deploy/branding/` oder `CLUB_LOGO`/`CLUB_FAVICON` zeigt auf einen anderen Namen | Datei nach `deploy/branding/` legen, `CLUB_LOGO=/branding/<datei>` setzen, API neu starten |
| `api` startet nicht, Log nennt OIDC/Zitadel (nur mit Zitadel) | Zitadel noch nicht fertig (erster Start dauert Minuten) oder Zertifikat fehlt | Warten, `check.sh --wait 600`; sonst Zertifikat-Abschnitt |
| Anmeldung: „Zu dieser Adresse gibt es kein aktives Mitglied“ | Person ist nicht als Mitglied angelegt oder die E-Mail weicht ab | `admin.sh` bzw. `admin.sh --member` mit **derselben** Adresse (Groß-/Kleinschreibung egal) |
| Anmeldung: Zitadel zeigt „Benutzer nicht gefunden“ | Zitadel-Konto fehlt | `admin.sh` erneut aufrufen (legt es an, wenn nur die Datenbankzeile existiert) |
| Handy verloren, zweiter Schritt nicht mehr möglich | – | Ersatzcode, anderer Vereins-Admin oder `admin.sh --reset-second-factor <adresse>` ([Anmeldung](anmeldung.md#zweiter-schritt-passkey-oder-code)) |
| Passwort vergessen (nur mit Zitadel) | – | Zitadel-Verwaltung, Nutzer, „Passwort setzen“; oder Mail-Weg einrichten ([Mail](mail.md#mail-der-anmeldung-zitadel)) |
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
   Firewall-Regel) und `ufw status` müssen 80 **und** 443 erlauben. Test von außen: `curl -I http://app.mein-verein.example`
   muss Antwort `308` liefern. `check.sh` zeigt „Port 80“ im Abschnitt „Endpunkte“ (von innen, kann Firewalls davor nicht sehen).
2. **DNS zeigt woandershin** oder ein **AAAA-Eintrag** stimmt nicht (Let's Encrypt nimmt IPv6, wenn vorhanden). AAAA entfernen oder
   korrigieren ([DNS](dns.md#ipv6)).
3. **Rate-Limit** von Let's Encrypt nach vielen Fehlversuchen (etwa 5 pro Stunde je Name). Eine Stunde warten, Ursache beheben.
4. **Testumgebung vergessen**: `ACME_CA` in der `.env` zeigt auf `acme-staging`. Zeile entfernen, `docker compose down`,
   `docker volume rm clubforge_caddy-data`, `docker compose up -d`.
5. Ein **Proxy/CDN** vor dem Server (Cloudflare) fängt die Prüfung ab.

Nach der Korrektur holt Caddy das Zertifikat beim nächsten Versuch von selbst (nach Minuten); `docker compose restart caddy`
beschleunigt das.

## Eigener Reverse-Proxy vor Caddy

Steht vor Caddy ein eigener Proxy (nginx, Traefik), kommt jede Anfrage von dessen Adresse. Die Grenzen je Anschluss
(Anmelde-Mails, öffentliche Formulare) gälten dann für alle gemeinsam. Deshalb in `.env` die Adresse eintragen, die Caddy
vom Proxy sieht:

```
CF_TRUSTED_PROXIES="172.18.0.1/32"
```

Läuft der Proxy auf demselben Server, ist das die Gateway-Adresse des Docker-Netzes (erste Adresse aus `CF_SUBNET`, sonst
`172.18.0.1`). Der Proxy muss `X-Forwarded-For` setzen, bei nginx mit
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. Danach `docker compose up -d caddy`. Nur Adressen eintragen,
die euch gehören: Ihnen glaubt Caddy, woher eine Anfrage stammt.

Safari, alle Browser auf iPhone und iPad und die Mac-App synchronisieren über WebSocket. Der Proxy muss das auf der
Sync-Adresse durchlassen, bei nginx mit `proxy_http_version 1.1;`, `proxy_set_header Upgrade $http_upgrade;`,
`proxy_set_header Connection "upgrade";` und `proxy_read_timeout 120s;`. Sonst weichen diese Geräte auf HTTP aus, und
Änderungen anderer kommen dort bis zu 20 Sekunden später an.

## Hostnamen nachträglich ändern

Passkeys gelten nur für die alte Adresse; danach helfen Authenticator-App oder Ersatzcodes
([Anmeldung](anmeldung.md#zweiter-schritt-passkey-oder-code)). Was unten zu Zitadel und `LOGIN_*` steht, gilt nur mit Zitadel.

Zitadel übernimmt einen neuen `LOGIN_HOST` beim nächsten Start (Setup-Schritt in `start-from-setup`). Danach gleicht
`zitadel-bootstrap` ab, was Zitadel nur beim Anlegen setzt: Rückleitungen der Web- und der nativen App (die alten
bleiben), den Aussteller in `oidc.json` und die Adresse der Anmeldeseite (Feature `loginV2`). Konten und Vereinsdaten
bleiben.

1. Backup ziehen (`backup.sh`).
2. DNS für die neuen Namen setzen; mit eigenem Reverse-Proxy dort die Namen und Zertifikate eintragen.
3. Neue Namen in `.env` setzen: `PUBLIC_HOST` (wie der App-Name), `APP_ORIGIN`, `SYNC_ORIGIN`, `LOGIN_ORIGIN`,
   `LOGIN_HOST`; holt Caddy die Zertifikate selbst, auch `APP_HOST` und `SYNC_HOST`.
4. `docker compose up -d`. Im Log von `zitadel-bootstrap` stehen „Rückleitungen der App web ergänzt“, „Aussteller
   angepasst“ und „Anmeldeseite angepasst“.
5. Prüfen: anmelden, dazu `check.sh`. Mit Zitadel: `curl https://<login-host>/.well-known/openid-configuration` nennt den
   neuen `issuer`, und die Anmeldung über die App landet auf der neuen Anmeldeseite.

Alle melden sich danach neu an, weil die Sitzungen die alte Adresse tragen. Die native App erreicht den Verein unter der
alten Adresse nur, solange diese auf die neue weiterleitet; sonst den Verein neu hinzufügen. Den alten App-Namen deshalb
eine Zeit lang per Weiterleitung behalten.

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
