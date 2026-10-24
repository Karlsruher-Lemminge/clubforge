# Mitgliederquelle: easyVerein oder CSV

Wer in clubforge Mitglied ist, bestimmt die **Mitgliederquelle** des Vereins (SPEC.md § 8.2): easyVerein, eine CSV-Datei
oder keine (dann legen Admins Personen einzeln mit `deploy/admin.sh` an). Eingerichtet wird sie in der Web-App unter
**Profil › Mitgliederquelle** (nur Vereins-Admins, nur online).

Die Quelle liefert Name, Eintrittsjahr, Status (aktiv oder ausgetreten), E-Mail-Adressen und Abteilungen. Diese Felder
lassen sich in der App nicht ändern. Anzeigename, Bild und Profilfelder gehören weiter der App. Unabhängig vom Status
der Quelle kann ein Admin den App-Zugang einer Person sperren.

## Ablauf eines Abgleichs

1. Die Quelle wird gelesen (easyVerein über die API, CSV aus der hochgeladenen Datei).
2. Die Datensätze werden über die **externe ID** zugeordnet (easyVerein: Mitglieds-ID, CSV: Spalte `externe_id`).
   Mitglieder, die schon vorher angelegt waren und noch keine externe ID haben, werden einmalig über eine eindeutige
   E-Mail-Adresse verknüpft.
3. Neue Mitglieder werden angelegt. Name, Adressen, Eintrittsjahr und Abteilungen werden angeglichen.
4. Wer ausgetreten ist oder in der Quelle fehlt, wird **deaktiviert**: Die Sitzungen enden sofort, Push-Abos und
   Kalender-Abos werden entfernt. Kommt die Person wieder, wird sie reaktiviert.
5. Die Gruppen der Abteilungen werden angepasst. Gruppen-Admins bleiben in der Gruppe.
6. Danach werden, wenn eingeschaltet, die Konten in Zitadel angelegt, angepasst und gesperrt (siehe unten).
7. Die Admin-Seite zeigt einen Bericht mit allen Änderungen und Konflikten.

Mit easyVerein läuft der Abgleich **stündlich** im Worker, zusätzlich auf Knopfdruck („Jetzt abgleichen“). Eine CSV
wird nur auf Knopfdruck übernommen.

### Probelauf

Ein **Probelauf** rechnet alles durch und ändert nichts. Er zeigt, wer neu ist, wer sich ändert und wer deaktiviert
würde. Ein Probelauf ist Pflicht:

- bevor easyVerein zum ersten Mal oder nach einer Änderung der Einstellungen eingeschaltet wird,
- bevor eine CSV übernommen wird. „Probelauf vom … übernehmen“ verarbeitet genau die geprüfte Datei.

### Löschschutz

Würde ein Lauf mehr als **5 %** der aktiven Mitglieder deaktivieren, bricht er ab und die Vereins-Admins bekommen eine
Benachrichtigung (Mail und Glocke). Das schützt vor einer abgeschnittenen Datei oder einer fehlerhaften Antwort der
API. Stimmen die Austritte wirklich, bestätigt ein Admin im Probelauf die angezeigte Zahl und übernimmt ihn. Die
Bestätigung gilt nur für diese Zahl und diesen Lauf.

### Konflikte

Mehrdeutiges wird nie automatisch aufgelöst. Es landet als Konflikt auf der Admin-Seite:

| Konflikt | Bedeutung | Was tun |
|---|---|---|
| Adresse mehrfach vergeben | Zwei aktive Mitglieder haben dieselbe Adresse (z. B. Familienadresse). Mit ihr kann sich niemand anmelden. | In der Quelle eigene Adressen eintragen |
| Ohne E-Mail-Adresse | Das Mitglied kann sich nicht anmelden | Adresse in der Quelle ergänzen |
| Zuordnung nicht eindeutig | Ein neuer Datensatz passt über die Adresse auf mehrere Bestandsmitglieder | Externe ID beim richtigen Mitglied eintragen bzw. Dublette entfernen |
| Vereins-Admin nicht in der Quelle | Ein Admin fehlt in der Quelle und wird deshalb **nicht** deaktiviert, damit sich niemand aus der Verwaltung aussperrt. Ein Austritt in der Quelle wirkt trotzdem. | Person in der Quelle ergänzen oder Admin-Rolle entziehen |
| Anmeldung abgelehnt | Jemand hat sich mit einem Zitadel-Konto angemeldet, dessen Adresse zu keinem oder mehreren Mitgliedern passt | Auf der Admin-Seite einem Mitglied zuordnen (wird protokolliert) oder die Quelle korrigieren |
| Fehler bei der Anmeldung (Zitadel) | Ein Konto ließ sich nicht anlegen oder ändern | Meldung lesen; der nächste Lauf versucht es erneut |
| Nicht übernommen (Fehler) | Eine Änderung an einem Mitglied scheiterte unerwartet; der Rest des Laufs gilt | Meldung lesen, Datensatz in der Quelle prüfen; der nächste Lauf versucht es erneut |

Erledigte Konflikte verschwinden 30 Tage nach der Erledigung, abgelehnte Anmeldungen schließen sich nach 30 Tagen
([Datenschutz](datenschutz.md#5-speicherdauer-und-löschen-verzeichnis-der-fristen)).

Neue Konflikte und abgebrochene oder fehlgeschlagene Läufe melden sich bei den Vereins-Admins (Benachrichtigung
„Abgleich-Konflikt oder -Fehler“, abschaltbar unter Profil › Benachrichtigungen).

### E-Mail-Adressen

Alle Adressen eines Mitglieds zählen für die Anmeldung, nicht nur die erste. Sie werden vereinheitlicht: Leerzeichen und
unsichtbare Zeichen entfernt, Kleinschreibung, Unicode in Normalform NFC. Ungültige Adressen erscheinen im Bericht als
Warnung. Die Reihenfolge ist die Priorität: Die erste gültige Adresse ist die Login-Adresse in Zitadel.

**Geteilte Adressen bei der ersten Anmeldung.** Haben mehrere Mitglieder dieselbe Adresse und ist genau eines davon
aktiv (z. B. ein Elternteil aktiv, die Kinder ausgetreten), reicht dieser eine Treffer (SPEC.md F-AUTH-02 AK3): Die
erste Anmeldung mit der Adresse wird dauerhaft diesem Mitglied zugeordnet (`zitadel_sub`), gleich wer sie vornimmt.
Ein zweites Konto mit derselben Adresse wird danach abgelehnt („Anmeldung abgelehnt“). Darum möglichst jedem Mitglied
eine eigene Adresse in der Quelle geben. Eine falsche Zuordnung lässt sich in der App noch nicht lösen; im Betrieb
`zitadel_sub` des Mitglieds leeren und seine Sitzungen beenden (Admin-Bereich › Mitglieder), dann neu anmelden.

## easyVerein

1. In easyVerein unter Einstellungen › API einen **API-Schlüssel** mit Lesezugriff auf Mitglieder erzeugen.
2. Auf der Admin-Seite „easyVerein“ wählen, den Schlüssel einfügen und die **Abteilungen** zuordnen: Gruppe in
   easyVerein (Name oder Kürzel) → Abteilung in clubforge. Gruppen ohne Zuordnung nennt der Bericht.
3. Optional: das Feld eines Google-Workspace-Kontos (Name des individuellen Felds in easyVerein). Dessen Adresse zählt
   dann ebenfalls für die Anmeldung.
4. Speichern, **Probelauf**, Bericht prüfen, dann „Abgleich einschalten“.

Gelesen werden nur Mitglieder (keine Anträge), die nicht oder erst in der Zukunft ausgetreten sind. Adressen in dieser
Reihenfolge: Haupt-E-Mail, dienstliche, dienstliche für Rechnungen, private, Workspace.

**Der Schlüssel** liegt verschlüsselt in der Datenbank (mit `CF_SECRET_KEY` aus `deploy/.env`), nicht in `.env`:
easyVerein-Schlüssel laufen ab und müssen erneuert werden. Meldet easyVerein, dass ein neuer fällig ist, holt der Worker
ihn selbst und speichert ihn, bevor er ihn benutzt (der alte gilt danach nicht mehr). Er prüft das täglich, auch wenn
kein Abgleich läuft. Schlägt das fehl (Schlüssel abgelaufen oder widerrufen), meldet sich der nächste Lauf als
fehlgeschlagen; dann einen neuen Schlüssel eintragen. Der Schlüssel ist Teil des Datenbank-Backups; ohne `CF_SECRET_KEY`
lässt er sich nicht entschlüsseln.

## CSV

Für Vereine ohne easyVerein. Die Vorlage gibt es auf der Admin-Seite („Vorlage herunterladen“):

```
externe_id;vorname;nachname;status;eintrittsjahr;email;email_2;abteilungen
1001;Erika;Beispiel;aktiv;2019;erika.beispiel@example.org;;Triathlon|Radsport
```

- Trennzeichen `;` oder `,` (wird erkannt), UTF-8, die erste Zeile sind die Spaltennamen.
- Pflicht: `externe_id`, `vorname`, `nachname`, `email`. `status` leer zählt als aktiv; sonst `aktiv` oder `ausgetreten`.
- `abteilungen` mit `|` getrennt, Namen wie in der Zuordnung auf der Admin-Seite.
- **Die Datei ist immer der vollständige Bestand.** Wer fehlt, wird deaktiviert (mit Löschschutz).
- Fehlerhafte Zeilen (fehlende Pflichtspalte, doppelte ID, unbekannter Status) sperren die Übernahme. Der Probelauf zeigt
  sie mit Zeilennummer.

Die hochgeladene Datei wird nach 7 Tagen gelöscht, die Berichte nach einem Jahr.

## Konten in Zitadel

Mit „Konten in Zitadel anlegen“ gleicht der Worker nach jedem Abgleich die Anmeldekonten an (SPEC-v2 § 7):

- Neue aktive Mitglieder bekommen ein Konto mit **bestätigter** Login-Adresse und den Metadaten `member_id` und
  `external_id`. Gibt es schon ein Konto mit dieser Adresse, wird es verknüpft statt doppelt angelegt, aber nur, wenn
  seine Metadaten `member_id` zum Mitglied passen oder es ohne `member_id` eine bestätigte Adresse hat. Sonst entsteht
  ein Konflikt „Fehler bei der Anmeldung (Zitadel)“: Konto in Zitadel prüfen (löschen oder Adresse bestätigen lassen).
- Mit „Neue Mitglieder einladen“ bekommen sie eine **Willkommens-Mail** mit Link. Darüber legen sie Passkey oder Passwort
  fest. Dafür braucht Zitadel SMTP (siehe [Mail](mail.md#mail-der-anmeldung-zitadel)).
- Ändert sich die erste Adresse in der Quelle, ändert sich die Login-Adresse in Zitadel mit. Bei Konten, die schon vor der
  Quelle bestanden, wird beim ersten Lauf nur der Ausgangsstand gemerkt.
- Nach einer solchen Änderung schickt der Server eine **Info-Mail an die alte und die neue Adresse** (über `CF_SMTP_*`,
  ohne SMTP keine). Sie lässt sich nicht abbestellen. Scheitert der Versand, bleibt die Änderung bestehen, der Bericht
  nennt es als Warnung.
- Ausgetretene werden in Zitadel **deaktiviert**, beim Wiedereintritt reaktiviert. 30 Tage nach dem Austritt
  anonymisiert der Server das Mitglied und löscht das Konto ([Datenschutz](datenschutz.md#5-speicherdauer-und-löschen-verzeichnis-der-fristen)).
- Mitglieder ohne oder mit geteilter Adresse bekommen kein Konto (siehe Konflikte).
- Jeder Lauf ist wiederholbar. Fehler stehen im Bericht und als Konflikt.

Die **Selbstregistrierung** in Zitadel muss aus sein (Standard). Ist sie an, warnt der Bericht.

Der Worker benutzt dafür den Zugang aus `zitadel-bootstrap` (Volume `zitadel-bootstrap`, schreibgeschützt eingebunden).

**Härtung:** Das ist das PAT des Dienstkontos `clubforge-admin-sa`, das Zitadel beim ersten Start mit Rechten über die
ganze Instanz (IAM-Owner) anlegt, gültig bis 2099. API und Worker lesen es aus demselben Volume. Wer einen der beiden
Container übernimmt, kann damit Zitadel vollständig verwalten (Konten, Login-Richtlinie, Apps). Gebraucht werden
weniger Rechte: Konten der Vereins-Organisation anlegen, ändern, sperren, löschen und einladen (mit Metadaten), die
Login-Einstellungen lesen und, für die Marke der Anmeldeseite aus dem Admin-Bereich (`login_branding`), die
Label-Policy der Instanz setzen. Ein so eingeschränktes Dienstkonto ist möglich (eigenes PAT mit Ablaufdatum in
`admin.pat` bzw. `CF_ZITADEL_PAT`, das Owner-PAT außerhalb des Servers), aber noch nicht getestet und nicht
eingerichtet; `zitadel-bootstrap` braucht für Einrichtung, Marke und SMTP weiter das Owner-PAT.

## Anmeldung per Mail-Link oder Code

Stand Zitadel v4.19 (Login V2): Eine Anmeldung **nur** mit einem Code oder Link per Mail bietet die mitgelieferte
Anmeldeseite nicht. Sie verlangt Passwort, Passkey oder einen externen Anbieter (z. B. Google) und kennt den Mail-Code
nur als zweiten Faktor. Was heute geht:

- Die **Willkommens-Mail** (Einladung) führt per Link in Login V2. Dort legt die Person Passkey oder Passwort fest.
- **Passwort vergessen** schickt einen Code per Mail (braucht SMTP in Zitadel).

Eine echte Mail-Code-Anmeldung bräuchte eine eigene Anmeldeseite über die Session-API von Zitadel. Das ist nicht gebaut,
die Skizze steht unten.

<details>
<summary>Skizze: eigene Anmeldeseite mit Mail-Code (Session-API)</summary>

Im lokalen Stack ausprobiert: Zitadel nimmt eine Sitzung, die nur aus Benutzer und Mail-Code besteht, für die
OIDC-Rückleitung an.

1. Die Anmeldung (`/oauth/v2/authorize`) leitet auf die eigene Seite mit der ID der Auth-Anfrage (Login-V2-Basisadresse
   der Instanz umstellen).
2. Die Seite fragt nach der Adresse und legt eine Sitzung an: `POST /v2/sessions` mit `checks.user.loginName` und
   `challenges.otpEmail.sendCode.urlTemplate`. Zitadel schickt eine Mail mit Code und Link.
3. Die Person gibt den Code ein oder folgt dem Link: `PATCH /v2/sessions/{id}` mit `checks.otpEmail.code`.
4. `POST /v2/oidc/auth_requests/{id}` mit `sessionId` und `sessionToken` liefert die Rückleitung zur App.

Voraussetzungen:

- Jedes Konto braucht Mail-OTP als Methode (`POST /v2/users/{id}/otp_email`). Das ließe sich bei der Provisionierung
  setzen.
- Die Seite braucht ein Dienstkonto mit der Rolle `IAM_LOGIN_CLIENT`.
- Gegen das Ausprobieren von Adressen und Codes müssen die Antworten gleich aussehen und die Versuche begrenzt sein.
- Passkeys und Google-Login müssten auf derselben Seite weiter angeboten werden. Login V2 bliebe als Rückfall.

Das ist eine eigene, sicherheitskritische Oberfläche. Sie ist deshalb nicht Teil dieser Version.

</details>

## Zum Testen

Im Testbetrieb hat der Seed die Quelle schon vorbereitet: externe IDs `EV-…`, Zusatzadressen, eine geteilte
Familienadresse, zwei Konflikte und einen Probelauf. Eine CSV mit wenigen Zeilen löst gegen den Testverein den
Löschschutz aus. Das ist gewollt und zeigt die Bestätigung.
