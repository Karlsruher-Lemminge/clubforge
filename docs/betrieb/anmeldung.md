# Anmeldung

Seit 0.7.0 vermittelt clubforge die Anmeldung selbst (Spezifikation: [SPEC-anmeldung](../spec/docs/SPEC-anmeldung.md)).
Wer sich anmelden darf, bestimmt weiter die [Mitgliederquelle](mitgliederquelle.md). Wie sich eine Person ausweist,
legen die **Anmeldewege** fest, die ein Vereins-Admin in der Web-App unter **Verwaltung › Anmeldung** einrichtet:

| Weg | Was die Person tut | Voraussetzung |
|---|---|---|
| **Link per Mail** (eingebaut) | Adresse eingeben, Link in der Mail öffnen oder den sechsstelligen Code eintippen | [Mailversand](mail.md) |
| **Google**, **Microsoft** | Mit dem Konto beim Anbieter anmelden | App beim Anbieter registrieren (unten) |
| **Authentik**, **Keycloak**, anderer OIDC-Dienst | Mit dem Vereinskonto anmelden | Client im eigenen Dienst |
| **Zitadel** | Passwort, Passkey oder Google über Zitadel | Installation mit `--login` (Compose-Profil `zitadel`) |

Sind Google oder Microsoft aktiv, lässt sich der **Link per Mail** nicht abschalten (Vorgabe der App-Stores: neben sozialen
Konten braucht es einen gleichwertigen Weg). Mit Authentik, Keycloak oder Zitadel allein geht das weiter. Ohne
[Mailversand](mail.md) ist der Link zwar eingeschaltet, aber niemand bekommt ihn: Die Verwaltung warnt dann, denn wer kein
Konto bei einem der anderen Wege hat, kommt nicht hinein.

Die App zeigt je aktivem Weg einen Knopf. Eine Person kann mehrere Wege nutzen; verknüpfte Konten sieht sie unter
**Ich › Anmeldewege**, dort kann sie weitere verknüpfen und selbst verknüpfte wieder lösen.
Verknüpfen geht nur mit einer Anmeldung, die höchstens 10 Minuten alt ist; die App führt durch die neue Anmeldung. Meldet der
Anbieter eine ältere, weil er nicht neu gefragt hat, hilft es, sich dort abzumelden oder den Link per Mail zu nehmen. Über
jede Änderung kommen Mail und Glocke.

Apps bis 0.8.0 bitten den Anbieter nicht um eine neue Anmeldung. Nennt er dann nicht, wann er die Person angemeldet hat
(`auth_time`), reicht das zum Verknüpfen nicht, auch wenn man sich vorher bei ihm abgemeldet hat. Dort hilft nur, die App
zu aktualisieren oder sich ab- und mit dem Link per Mail wieder anzumelden.

**Was das nicht verhindert:** clubforge bittet den Anbieter um eine neue Anmeldung (`prompt=login`, `max_age`), erzwingen
kann es sie nicht. Nennt er kein `auth_time`, fällt nicht auf,

- wenn er die Bitte übergeht. Google schreibt, dass es Bitten um eine erneute Anmeldung
  [nicht unterstützt](https://developers.google.com/identity/siwg/security-bundle).
- wenn jemand am Gerät die Adresse zum Anbieter verändert und die Bitte herausnimmt.

Wer an einem offenen Gerät mit noch laufender Sitzung beim Anbieter sitzt, kann dann trotzdem einen eigenen Anmeldeweg
verknüpfen; Mail und Glocke melden es der Person. Nennt der Anbieter `auth_time`, fällt beides auf. Allgemein verlangen
lässt es sich nicht: Google liefert es nur auf eigene Anforderung und mit einer Einstellung, die von Haus aus aus ist,
Microsoft nur als eigens eingeschaltete Angabe
([optional claims](https://learn.microsoft.com/en-us/entra/identity-platform/optional-claims-reference)). Beide wären sonst
ausgesperrt.

## Zweiter Schritt (Passkey oder Code)

Nach dem Link per Mail oder der Anmeldung beim Anbieter fragt clubforge noch einmal nach: mit einem **Passkey** (Gesicht,
Finger oder PIN des Geräts) oder einem Code aus einer **Authenticator-App**. Einmal je Gerät, danach bleibt es angemeldet.
Einschalten kann ihn jede Person unter Ich › Anmeldewege. Beim ersten Mal gibt es zehn Ersatzcodes.

- **Vereins-Admins brauchen ihn immer.** Unter Verwaltung › Anmeldung legt ein Schalter je Vereinsrolle fest, wer ihn noch
  braucht, dazu einer für alle Mitglieder. Dort steht auch, wie viele ihn schon haben.
- **Wer Plugins betreut, braucht ihn auch**, denn neue Fassungen können sofort laufen
  ([Plugins betreiben](../plugins/betrieb.md#wer-darf-plugins-betreuen)).
- **Niemand wird überrumpelt:** Wer ihn neu braucht, wird beim nächsten Öffnen gefragt und darf ihn sieben Tage lang
  verschieben. Danach geht es erst nach dem Einrichten weiter. Einrichten geht immer, auch nach der Frist.
- Einrichten und Ändern verlangen eine frische Anmeldung. Jede Änderung meldet clubforge der Person per Mail.
- Passkeys gelten für die Adresse der Instanz. **Nach einem Wechsel des Hostnamens funktionieren sie nicht mehr**; dann helfen
  Authenticator-App und Ersatzcodes. App und Desktop-App öffnen für den Passkey kurz den Browser.
- Nicht betroffen sind Zugänge mit eigenem Schlüssel: Keys für Programme, verbundene Assistenten, Integrationen und das
  Kalender-Abo. Neue Assistenten verbindet nur, wer den zweiten Schritt bestätigt hat.

**Gerät verloren?**

1. Ersatzcode eingeben („Ersatzcode verwenden“) und unter Ich › Anmeldewege das alte Gerät entfernen.
2. Ohne Ersatzcode setzt ein **anderer Vereins-Admin** den zweiten Schritt zurück: Verwaltung › Mitglieder, Person öffnen,
   „Zurücksetzen“. Vorher prüfen, dass die Bitte wirklich von der Person kommt. Sie wird überall abgemeldet, bekommt
   eine Mail und hat wieder sieben Tage Zeit; das Protokoll hält es fest.
3. Gibt es keinen anderen Admin, geht es auf dem Server:

   ```bash
   cd /opt/clubforge/deploy
   sudo -u clubforge ./admin.sh --reset-second-factor vorstand@mein-verein.example
   ```

Am besten hat der Verein mindestens zwei Vereins-Admins.

## Fremde am Gerät: Sitzungen beenden und Wege lösen

**Verwaltung › Mitglieder › Alle Sitzungen beenden** meldet eine Person überall ab;
auch noch nicht benutzte Anmelde-Links und -Codes gelten nicht mehr. Hat jemand an ihrem offenen Gerät einen
eigenen Anmeldeweg verknüpft, käme er darüber sofort wieder hinein. Die Rückfrage nennt deshalb die selbst verknüpften Wege
und löst sie auf Wunsch mit; vorausgewählt ist das nicht. Dazu zählen auch Wege, die beim ersten Anmelden über die Adresse
entstanden sind: Die entstehen beim nächsten Anmelden von selbst wieder. Wege aus der Mitgliederquelle und von Admins
zugeordnete bleiben. Je gelöstem Weg bekommt die Person Glocke und Mail.

Käme sie ohne diese Wege nicht mehr hinein, lehnt clubforge das Lösen ab. Es zählt, ob ein anderer nutzbarer Weg zugeordnet
ist oder der Link per Mail an eine Adresse geht, die kein anderes Mitglied hat. Dann hilft es, die Adresse zu ergänzen oder die App
zu sperren.

Der persönliche **Kalender-Link bleibt gültig**. Hatte ihn jemand Fremdes, erzeugt die Person unter Ich › Kalender-Abo einen neuen oder beendet das Abo.

## Wie clubforge die Person erkennt

1. Kennt clubforge das Konto schon (gespeicherte Kennung des Anbieters), gilt diese Zuordnung.
2. Sonst, wenn der Weg „Über die Adresse zuordnen“ erlaubt: Die vom Anbieter **bestätigte** Adresse muss zu genau einem
   aktiven Mitglied gehören (alle Adressen aus der Quelle zählen). Teilen sich mehrere eine Adresse, zählt die Person, die
   ein Admin dafür [festgelegt](mitgliederquelle.md#e-mail-adressen) hat. Danach merkt sich clubforge die Kennung.
3. Sonst wird die Anmeldung abgelehnt und erscheint als Konflikt der Mitgliederquelle; ein Admin kann das Konto dort einem
   Mitglied zuordnen.

Der Link per Mail geht nur an eine Adresse, die genau einem aktiven Mitglied gehört oder für eine Person festgelegt ist
(Punkt 2). Die Seite antwortet immer gleich, damit niemand ausprobieren kann, wer Mitglied ist.

## Google Workspace (nur Konten der Vereinsdomain)

1. In der [Google Cloud Console](https://console.cloud.google.com/) mit einem Konto der Workspace-Organisation ein
   Projekt anlegen (oder ein vorhandenes nehmen).
2. **OAuth-Zustimmungsbildschirm** bzw. „Google Auth Platform“: Nutzertyp **Intern**. Damit können sich nur Konten
   eurer Workspace-Organisation anmelden, und Google verlangt keine Prüfung der App. Bereiche: `openid`, `email`,
   `profile`.
3. **Clients › Client erstellen**, Typ **Webanwendung**. Unter „Autorisierte Weiterleitungs-URIs“ die
   Rückleitungs-Adresse eintragen, die clubforge beim Einrichten anzeigt:
   `https://app.mein-verein.example/api/v1/auth/oidc/google/callback` (der letzte Teil vor `/callback` ist der Kurzname des
   Wegs). Client-ID und Client-Geheimnis kopieren.
4. In clubforge: **Verwaltung › Anmeldung**, in der Zeile **Google** auf „Einrichten“. Die Seite zeigt die
   Weiterleitungs-URI zum Kopieren und die Felder für Client-ID und Geheimnis. Für die Domain unter „Weitere Einstellungen“
   - unter „Verlangte Angaben im Token“ `hd=mein-verein.example` (Google setzt `hd` nur bei Workspace-Konten; private
     Gmail-Konten werden damit abgelehnt),
   - unter „Weitere Parameter“ `hd=mein-verein.example` (Google bietet dann gleich nur Konten dieser Domain an) und
     `prompt=select_account`.
5. Speichern, „Verbindung prüfen“, dann den Schalter in der Zeile einschalten.

Mitglieder, deren Workspace-Adresse in der Mitgliederquelle steht (z. B. als Workspace-Feld bei easyVerein), werden beim
ersten Mal über die Adresse erkannt. Steht dort nur die Kennung des Kontos, lässt sie sich unter
„Anmelde-Kennungen aus Zusatzfeldern“ übernehmen ([Mitgliederquelle](mitgliederquelle.md#easyverein)); sie muss dem
`sub` entsprechen, das Google liefert, nicht der Adresse.

Das Client-Geheimnis liegt verschlüsselt in der Datenbank (mit `CF_SECRET_KEY`) und ist Teil des Datenbank-Backups.


## Google mit privaten Konten (gmail.com)

Sollen sich Mitglieder mit ihrem eigenen Google-Konto anmelden, gelten dieselben Schritte wie oben mit drei Unterschieden:

1. In der Google Cloud Console unter **Google Auth Platform › Zielgruppe** den Nutzertyp auf **Extern** stellen und die App
   **veröffentlichen** (Status „In Produktion“). Im Status „Test“ kommen nur eingetragene Testpersonen hinein. Für `openid`,
   `email` und `profile` verlangt Google keine Prüfung.
2. In clubforge beim Anmeldeweg **kein** `hd` eintragen, weder unter „Verlangte Angaben im Token“ noch unter „Weitere Parameter“,
   und die erlaubten Domains leer lassen.
3. „Über die Adresse zuordnen“ eingeschaltet lassen.

Hinein kommt trotzdem nur, wessen Adresse in der [Mitgliederquelle](mitgliederquelle.md#e-mail-adressen) steht, egal in welchem
der angehakten Felder. `gmail.com` und `googlemail.com` gelten als dasselbe Postfach.

## Microsoft, Authentik, Keycloak, andere

Gleicher Ablauf: beim Anbieter einen vertraulichen Client (Authorization Code) mit der angezeigten Rückleitungs-Adresse
anlegen, in clubforge die passende Vorlage wählen und den Aussteller ergänzen:

| Vorlage | Aussteller |
|---|---|
| Microsoft (Entra ID) | `https://login.microsoftonline.com/<Mandanten-ID>/v2.0` |
| Authentik | `https://<host>/application/o/<slug>/` |
| Keycloak | `https://<host>/realms/<realm>` |
| anderer Dienst | Adresse, unter der `/.well-known/openid-configuration` liegt (nur https) |

„Erlaubte Domains“ beschränkt auf Adressen bestimmter Domains, „Verlangte Angaben“ auf Konten mit bestimmten Angaben im
Token (z. B. `groups=mitglieder`).

## Zitadel

Mit `--login` beim Installieren läuft Zitadel als eigener Dienst unter einem eigenen Namen. Der Weg `zitadel` liest
Aussteller und Zugang aus der Einrichtung des Servers; ohne Zitadel steht er in der Verwaltung als „Zitadel läuft
nicht“ und erscheint nicht auf der Anmeldeseite. Zitadel-Verwaltung und Konten: [Erster Login](erster-login.md),
[Mitgliederquelle](mitgliederquelle.md#konten-in-zitadel).

Bestehende Installationen (vor 0.7.0) behalten Zitadel: `update.sh` trägt das Compose-Profil `zitadel` in `deploy/.env`
ein (und `CF_LOGIN_SITE=zitadel` für die Anmeldeseite in Caddy).

**Zitadel abschalten**, wenn es nicht mehr gebraucht wird:

1. Einen anderen Weg einrichten (Mailversand für „Link per Mail“ oder Google & Co.) und die Anmeldung damit prüfen.
2. Unter Verwaltung › Mitgliederquelle „Anmeldung vorbereiten (Zitadel)“ ausschalten.
3. In `deploy/.env` `zitadel` aus `COMPOSE_PROFILES` nehmen (leer lassen, wenn sonst nichts darin steht) und die Zeile
   `CF_LOGIN_SITE` löschen. Dann:

   ```bash
   cd /opt/clubforge/deploy
   docker compose stop zitadel-api zitadel-login && docker compose rm -f zitadel-api zitadel-login
   docker compose up -d && ./check.sh
   ```

API und Worker lesen das Profil (`CF_COMPOSE_PROFILES`): Der Weg `zitadel` steht danach als „Zitadel läuft nicht“ in der
Verwaltung und verschwindet von der Anmeldeseite, auch wenn die alten Zugangsdaten noch im Volume liegen. Backups
enthalten die Zitadel-Datenbank ab dann nicht mehr; Datenbank und Volumes bleiben bis zum Löschen von Hand erhalten
(Rückweg: Profil wieder eintragen). `update.sh` schaltet Zitadel nicht wieder ein (`CF_ZITADEL_MIGRATED=1`).

## Notzugang

Geht der Mailversand nicht oder hat sich ein Admin ausgesperrt:

```bash
cd /opt/clubforge/deploy
sudo -u clubforge ./admin.sh --link vorstand@mein-verein.example
```

gibt einen Anmelde-Link aus (15 Minuten, einmal), ohne Mail und ohne Grenzen, nur für aktive
Mitglieder; Gesperrte können damit nur ihr App-Konto löschen. Wer Zugriff auf den Server hat, kann sich damit als jede Person anmelden; der Befehl gehört deshalb nur in
die Hände der Technik. Einen eingerichteten zweiten Schritt überspringt der Link nicht; den setzt
`./admin.sh --reset-second-factor <adresse>` zurück.

## Fehlerbilder

| Meldung in der App | Ursache |
|---|---|
| „Für diesen Verein ist gerade keine Anmeldung eingerichtet“ (kein Knopf) | Kein Weg verfügbar: SMTP fehlt und kein Anbieter aktiv. Mailversand einrichten oder Notzugang |
| „Zu dieser Adresse gibt es kein aktives Mitglied“ | Adresse des Kontos steht bei keinem aktiven Mitglied; Konflikt in der Mitgliederquelle prüfen |
| „Diese Adresse gehört zu mehreren Mitgliedern“ | Geteilte Adresse in der Quelle; jeder Person eine eigene geben oder unter Verwaltung › Mitgliederquelle festlegen, wer sie benutzt |
| „Mit diesem Konto ist die Anmeldung hier nicht möglich“ | Konto außerhalb der erlaubten Domain bzw. ohne verlangte Angabe (`hd`) |
| „Der Code stimmt nicht“ beim zweiten Schritt, obwohl er richtig abgetippt ist | Uhr des Handys oder des Servers geht falsch (erlaubt sind etwa 30 Sekunden); Uhrzeit automatisch stellen. Jeder Code gilt nur einmal |
| „Zu viele Versuche“ beim zweiten Schritt | Fünf falsche Codes; nach 15 Minuten geht es weiter |
| „Der Link ist abgelaufen oder wurde schon verwendet“ | Link älter als 15 Minuten oder schon benutzt; neu anfordern |
