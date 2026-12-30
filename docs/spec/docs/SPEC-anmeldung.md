# SPEC-anmeldung – Anmeldewege und Login-Vermittlung

Stand: 2026-12-18. Ersetzt SPEC.md § 8.1 (Zitadel als einziger Anmeldedienst) und SPEC-v2-architektur § 3.5/§ 7, soweit
sie den Ablauf der Anmeldung beschreiben. Entscheidung: [ADR 0003](../../adr/0003-anmeldung-vermittlung.md).

## 1. Ziel

clubforge ist eine Lösung für viele Vereine. Vereine haben unterschiedliche Konten: keine, Google Workspace, Microsoft,
ein eigenes Authentik oder Keycloak, später vielleicht easyVerein. Die Anmeldung muss deshalb **ohne Code-Änderung je
Verein** konfigurierbar sein.

Zwei getrennte Achsen:

| Achse | Frage | Umsetzung |
|---|---|---|
| Mitgliederquelle | Wer ist Mitglied, mit welchen Adressen und Kennungen? | `member_source`, `member_email`, neu `member_identity` (Quelle) |
| Anmeldewege | Wie weist sich eine Person aus? | neu `auth_provider`: `email` (eingebaut) oder `oidc` (beliebiger Anbieter) |

clubforge verbindet beide: Eine Anmeldung gehört zu einem Mitglied über eine gespeicherte Kennung (`member_identity`)
oder über eine bestätigte Adresse aus `member_email`.

## 2. Anmeldewege (`auth_provider`)

Eine Zeile je Weg; was sich je Verein unterscheidet, ist Konfiguration, nie Code.

| Spalte | Bedeutung |
|---|---|
| `id` | Kurzname, `^[a-z][a-z0-9-]{1,30}$`, Teil der Rückleitungsadresse (`email` ist reserviert) |
| `type` | `email` oder `oidc` |
| `template` | `google`, `microsoft`, `authentik`, `keycloak`, `zitadel`, `generic` (nur `oidc`) |
| `label`, `icon` | Beschriftung des Knopfs; Symbol `mail`, `google`, `microsoft`, `key` |
| `issuer`, `client_id`, `client_secret_enc` | OIDC; das Geheimnis verschlüsselt (Fernet, `keys.derived_fernet_key("auth-provider")`) |
| `scopes` | Standard `openid email profile` |
| `extra_params` | zusätzliche Parameter der Anmeldung (Google: `hd`, `prompt=select_account`) |
| `link_by_email` | neue Anmeldung darf über eine bestätigte Adresse einem Mitglied zugeordnet werden |
| `allowed_domains` | erlaubte Domains der Adresse (leer = alle) |
| `required_claims` | Pflichtangaben im ID-Token, z. B. `{"hd": "verein.example.org"}` oder `{"groups": "mitglieder"}` (Liste enthält Wert) |
| `settings` | je Art: `email` → `{"sources": [...]}` (welche `member_email.source` einen Link bekommen) |
| `enabled`, `position` | Reihenfolge der Knöpfe |

- **Vorlagen** füllen beim Anlegen vor; danach gilt nur die Zeile. Google: Aussteller `https://accounts.google.com`,
  `required_claims.hd` = Workspace-Domain, `extra_params.hd` und `prompt=select_account`, `link_by_email = true`.
  Microsoft: Aussteller `https://login.microsoftonline.com/<tenant>/v2.0`, Authentik:
  `https://<host>/application/o/<slug>/`, Keycloak: `https://<host>/realms/<realm>`, Zitadel: Aussteller aus `oidc.json`.
- **Zitadel** ist ein gewöhnlicher `oidc`-Weg (`id = zitadel`, Vorlage `zitadel`), den Migration `0046` anlegt. Ohne
  eigenen Aussteller liest die API Aussteller und vertraulichen Web-Client zur Laufzeit aus `oidc.json`; fehlt die Datei
  (Profil `zitadel` aus), ist der Weg nicht verfügbar (Grund `zitadel_missing`) und erscheint nicht auf der
  Anmeldeseite. Die Kontoanlage in Zitadel (`zitadel.provision`) bleibt an `provision_zitadel` der Mitgliederquelle.
- Migration `0046` legt außerdem `email` an (aktiv, alle Quellen). `email` lässt sich nicht löschen (`409 builtin`),
  der letzte aktive Weg nicht abschalten (`409 last_method`), damit eine Instanz nie ohne Anmeldung ist. Ist Google oder
  Microsoft aktiv, muss auch `email` aktiv sein (`409 email_required`, `login_broker.mail_required`).
- Nicht verfügbare Wege (`no_smtp`, `zitadel_missing`, `incomplete`) fehlen in Manifest und `/api/v1/auth/config`;
  die Verwaltung zeigt sie mit Grund.
- Verwalten: REST `/api/v1/admin/auth-providers` (nur Vereins-Admins, Audit `auth_provider.create|update|delete`),
  nicht als Command (Geheimnisse dürfen nicht in `command_log`). Das Geheimnis ist nur schreibbar; die Liste zeigt
  `has_secret` und die Rückleitungsadresse `{public_url}/api/v1/auth/oidc/{id}/callback`.

## 3. Zuordnung (`member_identity`)

| Spalte | Bedeutung |
|---|---|
| `provider`, `subject` | Weg und Kennung (`sub`), eindeutig zusammen |
| `member_id` | Mitglied |
| `email` | zuletzt gesehene Adresse (normalisiert), nur zur Anzeige |
| `origin` | `login` (bei Anmeldung verknüpft), `source` (aus der Mitgliederquelle), `admin` (von Hand) |
| `by_admin`, `reason` | bei `admin` |
| `created_at`, `last_used_at` | |

`member_identity` ersetzt `identity_override` (Migration `0046` übernimmt deren Zeilen als `origin = admin` und die
gesetzten `member.zitadel_sub` als `provider = zitadel, origin = source`). `member.zitadel_sub` bleibt nur die Kennung
des von clubforge angelegten Zitadel-Kontos (Provisionierung, Löschen bei der Anonymisierung); die Provisionierung legt
zusätzlich die Zeile in `member_identity` an.

Regel (`cf_match_identity(p_provider, p_subject, p_email, p_by_email)`, SECURITY DEFINER, ohne Mitglieds-Kontext):

1. Kennung bekannt (`member_identity`) → dieses Mitglied.
2. Sonst, wenn der Weg `link_by_email` erlaubt und die Adresse bestätigt ist: alle Mitglieder mit dieser Adresse in
   `member_email`. Passt die Adresse auf mehrere, entscheidet nur ein einziges aktives darunter, sonst
   `member_conflict` (jede Person braucht eine eigene Adresse). Hat das gefundene Mitglied schon eine **andere** Kennung
   **desselben** Wegs, `identity_conflict`. Andere Wege zählen nicht: mehrere Wege je Mitglied sind gewollt.
3. Sonst `not_member`.

Erfolgreich über die Adresse → neue Zeile `origin = login`. Abgelehnt → `cf_note_login_rejection` mit dem Schlüssel
`<provider>:<subject>` (bei `zitadel` wie bisher nur `<subject>`); die Verwaltung ordnet über `resolve` zu und schreibt
`member_identity (origin = admin)`.

Die Mitgliederquelle darf Kennungen liefern: Zusatzfelder mit `{"field": "Google Workspace ID", "provider": "google"}`
schreiben `member_identity (origin = source)`; der Abgleich ersetzt die Zeilen `origin = source` je Person. Ebenso
Zusatzfelder mit Adressen (`email_fields: [{"field": "...", "source": "workspace"|"other"}]`); `workspace_field` bleibt
als Kurzform gültig.

## 4. Ablauf

Alle Wege enden in `login_broker.finish(member_id, method, client, ...)`:

- **Web:** Sitzung `web` (Cookie `__Host-cf_session`, `auth.set_session_cookie`), Weiterleitung auf `next` (nur lokale Pfade).
- **App und Desktop:** Einmal-Code (`login_ticket kind = grant`, 2 min, an die PKCE-Herausforderung der App gebunden),
  Weiterleitung auf `redirect_uri?code=…&state=…` (nur `org.clubforge.app:/oauth/<host>` dieser Instanz oder
  `CF_NATIVE_REDIRECT_URI`, `login_broker.native_redirects`). Die App löst
  ihn mit `POST /api/v1/auth/native/redeem {code, code_verifier, platform, app_version, device_name}` ein und bekommt
  `NativeSessionOut` (Zugangs- und Refresh-Token wie bisher). Fehler: `redirect_uri?error=<code>&state=…`.

### 4.1 OIDC

- `GET /api/v1/auth/oidc/{id}/start?client=web|native&next=…&challenge=…&state=…&redirect_uri=…&link=…`
  speichert Zustand, Nonce, eigenen PKCE-Prüfwert und die Angaben der App verschlüsselt im Cookie `cf_oidc`
  (10 min, Pfad `/api/v1/auth`) und leitet zum Anbieter.
- `GET /api/v1/auth/oidc/{id}/callback` prüft Zustand, tauscht den Code (Client-Geheimnis), prüft das ID-Token
  (Signatur über JWKS aus der Discovery, `iss`, `aud`, `exp`, `nonce`, Alter ≤ 10 min, einmalig über `id_token_use`),
  `email_verified`, `allowed_domains`, `required_claims`, ordnet zu (§ 3) und ruft `finish`.
- **Verknüpfen** (Ich › Anmeldewege): `POST /api/v1/me/identities/link {provider}` liefert eine Start-Adresse mit
  `link=<ticket>` (`login_ticket kind = link`, 10 min). Der Rückweg prüft die Regeln des Wegs (Domain, Pflichtangaben),
  nicht aber die Adresse, und legt `member_identity (origin = login)` für die angemeldete Person an; gehört die
  Kennung schon jemand anderem: `identity_taken`. Start und Rückweg verlangen eine frische Anmeldung derselben Sitzung
  (`auth.require_fresh_login`, sonst `login_required`). Verknüpfen und Lösen stehen im Audit-Log und kommen als Glocke und
  Pflichtmail. Fehler führen im Web zurück auf die Seite (`?error=<code>`).
  Die Start-Adresse lässt sich weitergeben, deshalb zählt nur die Sitzung, die sie angefordert hat: im Web das Cookie
  desselben Browsers; App und Desktop bekommen `link_code` (2 min) an ihre Rückleitung und lösen ihn mit
  `POST /api/v1/me/identities/link/redeem {code, code_verifier}` und ihrer Sitzung ein. Sonst `link_expired`.
- **Lösen:** `DELETE /api/v1/me/identities/{id}` bzw. für Vereins-Admins `member.end_sessions` mit `unlink_identities`
  (nur `origin = login`). Beides nur, wenn die Person danach noch hineinkommt (`auth_providers.keeps_login`), sonst
  `last_method`: über eine andere Zuordnung mit nutzbarem Weg oder den Link per Mail an eine Adresse nur dieser Person.
- **Frische Anmeldung:** Sitzung höchstens 10 Minuten alt und, falls der Anbieter `auth_time` liefert, auch dieses. Mit
  `fresh=1` am Start bittet clubforge um `prompt=login` und `max_age`. Ohne `auth_time` zählt die Sitzung nur, wenn
  `fresh` verlangt war; das steht im verschlüsselten Cookie `cf_oidc`, nie in der Rückkehr-Adresse. Sonst bekommt
  `idp_auth_at` den festen Wert `auth.IDP_AUTH_UNKNOWN` und die Sitzung gilt nicht als frisch (`provider_stale` bleibt `false`: Der Anbieter wurde nicht gebeten). Der Link per Mail zählt allein über die Sitzung.
  Ältere Apps schicken nie `fresh`; ihnen helfen der Link per Mail oder die neue App, bei einem Anbieter mit `auth_time`
  auch, sich dort abzumelden.
- **Grenze:** Ohne `auth_time` bleibt unbemerkt, wenn der Anbieter die Bitte übergeht oder jemand am Gerät `prompt` und
  `max_age` aus der Adresse zum Anbieter nimmt. Nach OIDC Core § 2 ist `auth_time` bei `max_age` Pflicht, ein Fehlen nach
  `fresh` wäre also erkennbar. Als allgemeine Regel sperrte das aber Google aus (`auth_time` nur über den Parameter
  `claims` und mit Einstellung; „Google does not support Google Account reauth requests“) und Microsoft ohne das optionale
  Claim. Denkbar ist ein Schalter je Weg. `claims_supported` in der Discovery taugt nicht als Zeichen: Microsoft führt
  `auth_time` dort, liefert es aber nur auf Wunsch. Signierte Anfragen (§ 6) schützten vor dem Verändern, sind aber
  freiwillig. Stand der Anbieter-Doku: Dezember 2026; an echten Anbietern nicht geprüft.

### 4.2 Link per Mail

- `POST /api/v1/auth/email/start {email, client, challenge?, state?, redirect_uri?, next?}` antwortet **immer** `202`
  mit derselben Antwort (keine Auskunft, ob die Adresse bekannt ist). Nur wenn die Adresse in `member_email` mit einer
  erlaubten Quelle (`settings.sources`) zu genau einem aktiven, nicht gesperrten Mitglied gehört, entsteht ein
  `login_ticket kind = email` und eine Mail an genau diese Adresse.
- Grenzen zählen **jede** Anfrage, nicht nur Treffer (sonst verriete `429` die Mitgliedschaft): Tabelle `login_attempt`
  (Art, SHA-256 von Adresse bzw. IP, Zeit). Je Adresse 3 Anfragen in 15 min und 10 am Tag, je IP 30 je Stunde
  (`429 rate_limited`). Ältere offene Anfragen bleiben gültig (sonst könnte jede:r fremde Links entwerten).
- Mail: Link `{public_url}/api/v1/auth/email/link?t=<token>` (32 Byte Zufall) und Code (6 Ziffern), beides 15 min,
  einmalig, nur als SHA-256 gespeichert. Versand aus der API nach dem Commit (Hintergrundaufgabe), nie in einer
  Transaktion.
- `GET …/email/link?t=` zeigt nur eine Seite mit dem Knopf „Anmelden“ (Mailprogramme öffnen Links vorab). Erst
  `POST …/email/link` (Formular) löst ein: Web → Sitzung in diesem Browser; App-Anfrage → Seite mit „In der App
  öffnen“ (Einmal-Code an die App, gebunden an deren PKCE) und dem Hinweis auf den Code für andere Geräte.
- Code eingeben: `POST /api/v1/auth/email/verify {email, code}` (Web, setzt die Sitzung) bzw.
  `POST /api/v1/auth/native/email {email, code, platform, app_version, device_name}` (App, liefert `NativeSessionOut`).
  Der Code allein beweist den Zugang zur Mail und funktioniert deshalb auf jedem Gerät. Fehlversuche zählen je Adresse
  (5 in 15 min, 20 am Tag, danach `429`); bei 6 Ziffern sind das höchstens 20 von einer Million am Tag.
- Seiten der API (`templates/login_page.html`) in Vereinsfarben und -schrift wie `/privacy`. Die API setzt die CSP
  selbst (`form-action 'self'`; Caddy ergänzt nur fehlende). Nach dem POST leitet sie nie auf `org.clubforge.app:`
  weiter (Browser prüfen `form-action` auch bei Weiterleitungen), sondern zeigt einen Link.
- Ohne Mailversand (`CF_SMTP_HOST` leer) ist `email` nicht verfügbar (Grund `no_smtp`, § 2) und fehlt unter den Wegen;
  die Verwaltung weist darauf hin, der Notzugang (§ 4.3) geht trotzdem.

### 4.3 Notzugang

`python -m clubforge.admin login-link --email <adresse>` (im Container `api`, über `deploy/admin.sh --link <adresse>`)
gibt einen Link per Mail für 15 min aus (`login_email.emergency_link`), ohne Mail und ohne Grenzen, für Admins ohne
funktionierenden Mailversand. Nur für aktive, nicht gesperrte Mitglieder.

### 4.4 Zweiter Schritt (Migration `0113`, `second_factor.py`)

- Jeder Weg legt wie bisher eine Sitzung an. Hat die Person einen zweiten Schritt und die Sitzung kein `second_factor_at`, ist
  sie `verify`; ist er Pflicht, fehlt er und ist die Frist vorbei, ist sie `setup`. Beide taugen nur für
  `/api/v1/auth/second-factor` und zum Abmelden (`auth.current`: 403 `second_factor_required` bzw. `second_factor_setup`), ihr
  Zugangstoken gilt nicht für den Sync. In der Frist ist sie `ask` und hält nichts auf. Das Feld steht in `TokenOut`.
- Pflicht (`cf_second_factor_required`): Vereins-Admins und Plugin-Betreuer (`0118`) immer, dazu `club_setting` `sign_in` (`second_factor_roles`,
  `second_factor_all`). Frist: sieben Tage ab der ersten Nutzung mit Pflicht (`second_factor_grace`).
- Codes nach RFC 6238 (SHA-1, 30 s, sechs Stellen, ein Schritt Abweichung, jeder nur einmal). Passkeys nach WebAuthn mit der Adresse
  der Instanz als RP ID. Zehn Ersatzcodes, nur gehasht. Fünf Versuche je 15 Minuten und Person, gezählt vor dem Vergleich
  (Stand 0.9.1: höchstens 50 am Tag; Ersatzcodes zählen für sich, 40 je 15 Minuten und 400 am Tag).
- App und Desktop laufen nicht unter der Adresse der Instanz: Sie öffnen dafür eine Seite im System-Browser. Deren Ergebnis zählt
  erst, wenn dieselbe Sitzung es mit ihrem PKCE-Prüfwert einlöst; ein untergeschobener Link bestätigt so keine fremde Anmeldung.
- Den ersten zweiten Schritt richtet ein, wer sich in der letzten Stunde angemeldet hat; alles Weitere verlangt eine frische
  Anmeldung (zehn Minuten). Andere Sitzungen der Person müssen ihn ab dann bestätigen.
- Zurücksetzen durch einen anderen Vereins-Admin oder auf dem Server: entfernt alles, beendet die Sitzungen, neue Frist, Mail, Audit.
- Ob der Anbieter selbst schon zwei Faktoren geprüft hat, zählt nicht: Google sagt es nicht.

## 5. Manifest und App

- Manifest (Schema bleibt 1): `auth: {"methods": [{"id","type","label","icon"}], "redirect_uri_native"}`; `issuer`
  und `client_id_native` entfallen. Das Manifest meldet als `min_app_version` mindestens `0.7.0`: Ältere Apps prüfen
  die Version vor allem anderen und bitten um ein Update. Gespeicherte Manifeste ohne `methods` liest die neue App
  mit leerer Liste und lädt sie beim Start neu.
- Die App zeigt je Weg einen Knopf. `email`: Adresse eingeben → „Wir haben dir eine Mail geschickt“ mit Code-Feld.
  `oidc`: System-Browser auf `start`, Rücksprung über `org.clubforge.app:/oauth/<host>`. Der PKCE-Prüfwert einer
  laufenden Anmeldung liegt im sicheren Speicher, damit ein Link nach einem Kaltstart der App noch einlöst.
- Ich › Anmeldewege: verknüpfte Wege (Weg, Adresse, zuletzt benutzt), verknüpfen, lösen (nicht den letzten
  `login`-Weg, wenn kein Mail-Link möglich ist).
- Verwaltung › Anmeldung: Wege anlegen (Vorlage), bearbeiten, aktivieren, sortieren, Verbindung prüfen (Discovery),
  Quellen des Mail-Links wählen.

## 6. Sicherheit

- Keine Auskunft über Mitgliedschaft (gleiche Antwort, Mail nur bei Treffer).
- Tokens und Codes nur gehasht, einmalig, kurzlebig; Code höchstens 5 Versuche; Vergleich in konstanter Zeit.
- Kein Login per GET; Rückleitungen nur lokal (`next`) bzw. auf die eigene App-Adresse.
- ID-Tokens vollständig geprüft; `email_verified` Pflicht für die Zuordnung über die Adresse; Domain- und
  Pflichtangaben-Regeln auch beim Verknüpfen.
- Sperren und Status wie bisher (`app_blocked`, inaktiv) in `finish` und bei jeder Sitzung.
- Datenbankrechte: `auth_provider` liest cf_api ohne Mitglieds-Kontext (Login, Manifest; RLS `SELECT` für alle,
  Schreiben nur `cf_is_club_admin()`), das Geheimnis verlässt die API nie. `login_ticket` und `login_attempt` haben wie
  `session` keine RLS und kennt nur die API. `member_identity`: RLS für die Person selbst und Vereins-Admins; Zuordnen
  und Verknüpfen bei der Anmeldung über DEFINER-Funktionen (`cf_match_identity`, `cf_link_identity`,
  `cf_email_login_member`).
- `member_identity` und `login_ticket` sind personenbezogen: Anonymisierung (`lifecycle.OWN_ROWS`), Export
  (Anmeldewege der Person), offene Tickets werden nach 1 Tag gelöscht (`lifecycle.retention`).

## 7. Betrieb

- Zitadel ist optional (Compose-Profil `zitadel`, `depends_on … required: false`; Skripte prüfen das Profil mit
  `lib.sh: zitadel_on`, API und Worker mit `settings.zitadel_enabled` über `CF_COMPOSE_PROFILES`, nicht über Dateien im
  Volume, die nach dem Abschalten liegen bleiben). Neue Installationen ohne `--login` kommen ohne Zitadel aus und brauchen Mailversand.
  Bestehende Installationen bekommen das Profil beim Update (`lib.sh: env_migrate_zitadel`: `COMPOSE_PROFILES` um
  `zitadel` ergänzt, mit `LOGIN_HOST` auch `CF_LOGIN_SITE=zitadel`, Merker `CF_ZITADEL_MIGRATED=1`). Der Testmodus
  behält Zitadel (Testpersonen mit Passwort für E2E) und testet den Mail-Link über Mailpit (`50-login-mail`).
- Caddy (Produktivmodus): `Caddyfile.public` importiert `/etc/caddy/login.caddy`; `compose.public.yaml` bindet
  `caddy/login-${CF_LOGIN_SITE:-off}.caddy` dort ein (`zitadel`: Anmeldeseite unter `LOGIN_HOST`, `off`: leer).
- `deploy/admin.sh` legt ohne Zitadel nur das Mitglied an und gibt einen Notzugangs-Link aus.
- `check.sh`, `backup.sh` behandeln Zitadel nur mit aktivem Profil; `restore.sh` nimmt die Zitadel-Dateien, wenn das
  Backup sie enthält. Ohne Zitadel schließt die Anonymisierung vorgemerkte Löschungen von Zitadel-Konten als erledigt
  (`zitadel.ZitadelMissing`).
