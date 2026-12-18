# ADR 0003 – Anmeldung über clubforge selbst: Link per Mail und beliebige OIDC-Anbieter

- Status: **angenommen**
- Datum: 2026-12-18
- Bezug: [SPEC-anmeldung](../spec/docs/SPEC-anmeldung.md), ersetzt SPEC.md § 8.1 und SPEC-v2-architektur § 7 im Ablauf

## Kontext

Bisher meldet sich jede Person über Zitadel an: Die App holt dort per PKCE ein ID-Token, der Server ordnet es über
`zitadel_sub` oder die Adresse aus der Mitgliederquelle einem Mitglied zu. Das hat drei Schwächen gezeigt:

- Mitglieder brauchen ein eigenes Konto mit Passwort in Zitadel. Ohne Provisionierung oder Einladung gibt es das
  Konto nicht („Benutzer im System nicht gefunden“), obwohl die Adresse in der Mitgliederquelle steht.
- Vereine haben schon Konten (Google Workspace, Microsoft, Authentik, Keycloak). Zitadel kann sie als externe Anbieter
  einbinden, aber nur über die Zitadel-Konsole und je Verein von Hand.
- Zitadel ist der größte Dienst im Stack (Datenbank, zwei Container, Bootstrap, eigener Host, eigene Backups).

## Entscheidung

1. **clubforge vermittelt die Anmeldung selbst** (`login_broker.py`). Anmeldewege sind Konfiguration in der Tabelle
   `auth_provider` mit zwei Arten: `email` (Link per Mail mit Code, eingebaut) und `oidc` (jeder OIDC-Anbieter, mit
   Vorlagen für Google, Microsoft, Authentik, Keycloak, Zitadel). Ein Verein ohne eigene Konten braucht nur Mailversand.
2. **Mitgliederquelle und Anmeldewege bleiben getrennt.** Die Quelle liefert Adressen (`member_email`) und optional
   Kennungen (`member_identity`, `origin = source`, z. B. die Google-Workspace-ID aus easyVerein). Die Zuordnung prüft
   erst die Kennung, dann – wenn der Weg es erlaubt – die bestätigte Adresse.
3. **`member_identity` ersetzt `identity_override`** und ist die einzige Quelle der Zuordnung. `member.zitadel_sub`
   bleibt nur die Kennung des von clubforge angelegten Zitadel-Kontos (Provisionierung, Löschen bei Anonymisierung).
4. **Alle Wege enden gleich:** Web bekommt die Sitzung als Cookie, App und Desktop einen Einmal-Code an ihre
   Rückleitung, den sie mit ihrem PKCE-Prüfwert einlösen. Die App spricht nie mehr selbst mit einem Anbieter; dafür
   kennt sie weder Aussteller noch Client-ID. Ein Anbieter wird dadurch nur auf dem Server eingerichtet (eine
   Rückleitungsadresse je Weg), nie in der App.
5. **Zitadel wird optional** (Compose-Profil `zitadel`) und ist dann ein `oidc`-Weg wie jeder andere. Neue Installationen
   kommen ohne Zitadel aus; bestehende behalten es beim Update.
6. Wege verwaltet die Vereins-Verwaltung über REST mit Audit, nicht über Commands, weil Client-Geheimnisse sonst im
   `command_log` landeten. Geheimnisse liegen verschlüsselt (Fernet, eigener abgeleiteter Schlüssel).

Verworfen:

- **Zitadel behalten und dort Google und Passwortlos einrichten:** je Verein Handarbeit in der Konsole, Passkeys statt
  Links, und die Kontenpflicht bleibt. Für hunderte Vereine (Hosting-Spec) nicht tragbar.
- **Authentik oder Keycloak statt Zitadel:** tauscht einen großen Dienst gegen einen anderen; die Zuordnung zur
  Mitgliederquelle bliebe trotzdem in clubforge.
- **Nur Google:** schließt Mitglieder ohne Workspace-Konto aus.
- **easyVerein als Anmeldeweg:** easyVerein bietet keinen OIDC-Anbieter für Vereinsmitglieder an. Kommt einer, ist er
  ein `oidc`-Weg; für Anbieter ohne OIDC bleibt die Schnittstelle `Provider` in `login_broker.py`.

## Folgen

- Neue Tabellen `auth_provider`, `member_identity`, `login_ticket`, `login_attempt` (Migration `0046`); `identity_override`
  entfällt.
- Die App braucht Version 0.7.0 (neuer Ablauf); das Manifest meldet das als `min_app_version`, ältere Apps bitten um ein
  Update.
- Mailversand ist für Vereine ohne eigenen Anbieter Pflicht, mit SPF/DKIM, sonst landen Links im Spam. Für Admins ohne
  Mail gibt es einen Notzugang über die Kommandozeile.
- Die Sicherheit der Anmeldung liegt jetzt in clubforge: einmalige, kurzlebige, gehashte Tokens, Grenzen je Adresse und
  IP, keine Auskunft über Mitgliedschaft, vollständige Prüfung der ID-Tokens. Das prüfen die Tests in
  `test_login_broker.py` und `test_login_email.py`.
- E2E meldet sich im Testmodus weiter über Zitadel an (Testpersonen mit Passwort); der Mail-Link läuft über Mailpit.
