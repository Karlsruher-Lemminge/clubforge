# Mitgliederquelle: easyVerein, Dienst oder CSV

Wer in clubforge Mitglied ist, bestimmt die **Mitgliederquelle** des Vereins (SPEC.md § 8.2): easyVerein, ein Plugin
oder Dienst für ein anderes Verwaltungsprogramm, eine CSV-Datei oder keine (dann legen Admins Personen einzeln mit `deploy/admin.sh` an). Eingerichtet wird sie in der Web-App unter
**Verwaltung › Mitgliederquelle** (nur Vereins-Admins, nur online).

Die Einrichtung führt in Schritten: **Quelle**, **Adressen** (bei CSV **Spalten**), **Gruppen**, **Vorschau**. Felder und
Gruppen liest clubforge aus der Quelle, du wählst nur aus. Übernommen wird erst am Ende der Vorschau. Danach zeigt die
Seite den Alltag: Stand, was zu tun ist, wer hineinkommt und die letzten Läufe. Unter „Prüfen, ob eine Adresse
funktioniert“ siehst du sofort, ob sich jemand mit einer Adresse anmelden kann und wenn nicht, warum.

Die Quelle liefert Name, Eintrittsjahr, Status (aktiv oder ausgetreten), E-Mail-Adressen und Abteilungen. Diese Felder
lassen sich in der App nicht ändern. Anzeigename, Bild und Profilfelder gehören weiter der App. Unabhängig vom Status
der Quelle kann ein Admin den App-Zugang einer Person sperren.

### Adressen übernehmen

Auf Wunsch kommt auch die **Anschrift** aus easyVerein oder der CSV ins Profil (Standard aus):

1. Unter **Verwaltung › Profil und Sportarten** das Feld „Adresse“ einschalten.
2. In der Mitgliederquelle „Adressen übernehmen“ einschalten. Es gilt ab dem nächsten Abgleich bzw. der nächsten Datei.

Zuerst sieht jede Person nur ihre eigene Adresse. Freigeben kann nur sie selbst, kein Admin. Der Abgleich hält die Adresse
aktuell und lässt die Freigabe, wie sie ist. In der App lässt sie sich nicht ändern. Wer schon selbst eine Adresse eingetragen
hat, behält sie. Übernommen werden nur vollständige Anschriften (Straße, PLZ, Ort). Schaltest du die Übernahme aus,
löscht clubforge die übernommenen Adressen sofort. Wählst du nur das Feld ab, bleiben sie gespeichert: Niemand sonst sieht sie, und
der Abgleich ändert sie nicht mehr. Braucht ihr sie nicht mehr, schalte deshalb auch die Übernahme aus. Liefert die Quelle gar keine Anschrift (Spalten fehlen, der Schlüssel darf sie
nicht lesen), bleibt alles, wie es ist, und der Bericht weist darauf hin. Ein Dienst oder Plugin liefert keine Anschriften.

Aus easyVerein liest clubforge dafür die private Anschrift des Kontakts (`street`, `zip`, `city`, `country`), und nur bei
eingeschalteter Übernahme. Prüft vorher, ob eure Datenschutzinformation das abdeckt.

### Telefonnummern übernehmen

„Telefonnummern übernehmen“ (Standard aus) füllt genauso das Feld „Telefon“, das der Verein von Haus aus anbietet. Auch hier sieht
jede Person zuerst nur ihre eigene Nummer und gibt sie selbst frei. Aus easyVerein kommt die Handynummer (`mobilePhone`), sonst die private
(`privatePhone`), nie die der Firma. In der CSV heißt die Spalte „Telefon“, „Handy“ oder „Mobil“.

### Geburtstage übernehmen

„Geburtstage übernehmen“ (Standard aus) füllt das Feld „Geburtstag“ aus dem Geburtsdatum (easyVerein: `dateOfBirth`, CSV: Spalte „Geburtsdatum“). Im Profil steht dabei, dass die
Angabe aus der Mitgliederverwaltung kommt. Zuerst sieht jede Person nur ihren eigenen Geburtstag und gibt ihn selbst frei; das Jahr sehen andere nur, wenn sie auch das einschaltet.

### Jahrgang und Geschlecht übernehmen

Manche Apps müssen wissen, wer wo starten darf: in der Frauenliga nur Frauen, in der Mastersliga nur, wer im Wettkampfjahr mindestens 40 wird. Dafür gibt es
„Jahrgang und Geschlecht übernehmen“ (Standard aus). clubforge speichert dann vom Geburtsdatum nur das Jahr, dazu das Geschlecht.

- In clubforge sieht diese Angaben niemand, auch kein Admin. Im Datenexport der Person stehen sie.
- Eine App bekommt sie nie. Sie fragt nur nach festen Bedingungen, die ihr bei der Freigabe seht, und erfährt ja, nein oder unbekannt, und das nur für Personen, die zugestimmt haben.
- Aus easyVerein kommen `dateOfBirth` und das Geschlecht aus der Verbandsmeldung (`integrationLsbGender`, sonst `integrationDosbGender`). In der CSV heißen die Spalten „Geburtsdatum“ (oder
  „Jahrgang“) und „Geschlecht“ (m, w, d).
- Ausschalten löscht die Angaben sofort, ein Austritt mit dem nächsten Abgleich. Prüft vorher, ob eure Datenschutzinformation das abdeckt.

## Ablauf eines Abgleichs

1. Die Quelle wird gelesen (easyVerein über die API, CSV aus der hochgeladenen Datei, ein Dienst liefert sie selbst).
2. Die Datensätze werden über die **externe ID** zugeordnet (easyVerein: Mitglieds-ID, CSV: Spalte `externe_id`).
   Mitglieder, die schon vorher angelegt waren und noch keine externe ID haben, werden einmalig verknüpft, wenn
   E-Mail-Adresse und Name eindeutig passen. Sonst und bei Vereins-Admins entsteht ein Konflikt.
3. Neue Mitglieder werden angelegt. Name, Adressen, Eintrittsjahr und Abteilungen werden angeglichen.
4. Wer ausgetreten ist oder in der Quelle fehlt, wird **deaktiviert**: Die Sitzungen enden sofort, Push-Abos und
   Kalender-Abos werden entfernt. Kommt die Person wieder, wird sie reaktiviert.
5. Die Gruppen der Abteilungen werden angepasst. Gruppen-Admins bleiben in der Gruppe.
6. Danach werden, wenn eingeschaltet, die Konten in Zitadel angelegt, angepasst und gesperrt (siehe unten).
7. Die Admin-Seite zeigt einen Bericht mit allen Änderungen und Konflikten.

Mit easyVerein läuft der Abgleich im Worker im eingestellten Takt (**täglich**, wahlweise alle 6 Stunden oder
stündlich), zusätzlich auf Knopfdruck („Jetzt abgleichen“). Eine CSV wird nur auf Knopfdruck übernommen. Liefert ein
Dienst die Liste, bestimmt er den Takt.

### Probelauf

Ein **Probelauf** rechnet alles durch und ändert nichts. Er zeigt, wer neu ist, wer sich ändert und wer deaktiviert
würde. Ein Probelauf ist Pflicht:

- bevor easyVerein oder ein Dienst zum ersten Mal oder nach einer Änderung der Einstellungen eingeschaltet wird,
- bevor eine CSV übernommen wird. Übernommen wird genau die geprüfte Datei.

In der Einrichtung ist das der Schritt **Vorschau**.

### Löschschutz

Würde ein Lauf mehr als **5 %** der aktiven Mitglieder deaktivieren, bricht er ab und die Vereins-Admins bekommen eine
Benachrichtigung (Mail und Glocke). Das schützt vor einer abgeschnittenen Datei oder einer fehlerhaften Antwort der
API. Stimmen die Austritte wirklich, bestätigt ein Admin im Probelauf die angezeigte Zahl und übernimmt ihn. Die
Bestätigung gilt nur für diese Zahl und diesen Lauf.

### Konflikte

Mehrdeutiges wird nie automatisch aufgelöst. Es landet als Konflikt auf der Admin-Seite:

| Konflikt | Bedeutung | Was tun |
|---|---|---|
| Adresse, die sich mehrere teilen | Zwei aktive Mitglieder haben dieselbe Adresse (z. B. Familienadresse). Mit ihr kann sich niemand anmelden. | In der Quelle eigene Adressen eintragen, oder auf der Seite festlegen, wer sie benutzt |
| Person ohne Mailadresse | Das Mitglied kann sich nicht anmelden | Adresse in der Quelle ergänzen |
| Person bitte prüfen | Ein neuer Datensatz nennt die Adresse eines Bestandsmitglieds mit anderem Namen, von mehreren Bestandsmitgliedern oder eines Vereins-Admins, oder mehrere Datensätze nennen dieselbe Person. Es ändert sich nichts, bis ein Admin entscheidet: Eine Adresse in der Quelle belegt nicht, dass sie der Person gehört. | Auf der Admin-Seite prüfen und verknüpfen (wird protokolliert) oder die Adressen in der Quelle berichtigen |
| Vereins-Admin fehlt in der Quelle | Ein Admin fehlt in der Quelle und wird deshalb **nicht** deaktiviert, damit sich niemand aus der Verwaltung aussperrt. Ein Austritt in der Quelle wirkt trotzdem. | Person in der Quelle ergänzen oder Admin-Rolle entziehen |
| Anmeldung abgelehnt | Jemand hat sich mit einem Konto (Google, Zitadel …) angemeldet, dessen Adresse zu keinem oder mehreren Mitgliedern passt | Auf der Admin-Seite einem Mitglied zuordnen (wird protokolliert) oder die Quelle korrigieren |
| Fehler bei der Anmeldung (Zitadel) | Ein Konto ließ sich nicht anlegen oder ändern | Meldung lesen; der nächste Lauf versucht es erneut |
| Person nicht übernommen | Eine Änderung an einem Mitglied scheiterte unerwartet; der Rest des Laufs gilt | Meldung lesen, Datensatz in der Quelle prüfen; der nächste Lauf versucht es erneut |
| Gelöschtes App-Konto betroffen | Ein neuer Datensatz teilt eine Adresse mit einem gelöschten App-Konto und ist nicht eindeutig, oder Sperreinträge sind nach einem Wechsel von `CF_SECRET_KEY` nicht mehr lesbar | siehe [Selbst gelöschte App-Konten](#selbst-gelöschte-app-konten) |

Erledigte Konflikte verschwinden 30 Tage nach der Erledigung, abgelehnte Anmeldungen schließen sich nach 30 Tagen
([Datenschutz](datenschutz.md#5-speicherdauer-und-löschen-verzeichnis-der-fristen)).

Neue Konflikte und abgebrochene oder fehlgeschlagene Läufe melden sich bei den Vereins-Admins (Benachrichtigung
„Abgleich-Konflikt oder -Fehler“, abschaltbar unter Ich › Benachrichtigungen).

### E-Mail-Adressen

**Gmail:** `gmail.com` und `googlemail.com` sind dasselbe Postfach, Punkte vor dem @ und alles ab einem `+` zählen bei Google
nicht. clubforge behandelt solche Schreibweisen als gleich: Steht in der Quelle `vor.name@googlemail.com`, klappt die
Anmeldung auch mit `vorname@gmail.com`. Eine genau passende Adresse hat immer Vorrang.

Alle Adressen eines Mitglieds zählen für die Anmeldung, nicht nur die erste. Sie werden vereinheitlicht: Leerzeichen und
unsichtbare Zeichen entfernt, Kleinschreibung, Unicode in Normalform NFC. Ungültige Adressen erscheinen im Bericht als
Warnung. Die Reihenfolge ist die Priorität: Die erste gültige Adresse ist die Login-Adresse in Zitadel (falls Zitadel
läuft). Den Link per Mail bekommt jede Adresse, deren Quelle der Weg „Link per Mail“ zulässt (Verwaltung › Anmeldung,
Standard: alle).

**Geteilte Adressen bei der ersten Anmeldung.** Haben mehrere Mitglieder dieselbe Adresse und ist genau eines davon
aktiv (z. B. ein Elternteil aktiv, die Kinder ausgetreten), reicht dieser eine Treffer (SPEC.md F-AUTH-02 AK3): Die
erste Anmeldung über einen Anbieter (Google, Zitadel …) wird dauerhaft diesem Mitglied zugeordnet (`member_identity`),
gleich wer sie vornimmt; ein zweites Konto desselben Anbieters mit derselben Adresse wird danach abgelehnt. Sind mehrere
Mitglieder mit der Adresse aktiv, gibt es keine Anmeldung über die Adresse (auch keinen Link per Mail), sondern einen
Konflikt. Darum jedem Mitglied eine eigene Adresse in der Quelle geben.

Geht das nicht, legt ein Vereins-Admin unter „Das braucht dich“ fest, wer die Adresse benutzt. Ab sofort landet die
Anmeldung damit bei dieser Person, auch per Link. **Wer Zugriff auf das Postfach hat, kommt in ihr Konto.** Die anderen
brauchen weiter eine eigene Adresse. Die Festlegung gilt, solange die Person aktiv ist und die Adresse in der Quelle hat;
„Aufheben“ steht unter „Festgelegte Adressen“. Beides steht im Protokoll, ohne die Adresse.

Verknüpfte Anbieter sieht die Person unter
Ich › Anmeldewege und kann selbst verknüpfte dort lösen.

## easyVerein

1. In easyVerein unter Einstellungen › API einen **API-Schlüssel** mit Lesezugriff auf Mitglieder erzeugen.
2. In clubforge „easyVerein“ wählen, den Schlüssel einfügen, **Verbindung testen**, dann „Weiter“.
3. **Adressen:** clubforge zeigt alle Felder, in denen Mailadressen stehen, auch Zusatzfelder, mit der Zahl der Mitglieder.
   Jedes angehakte Feld zählt für die Anmeldung, per Link und über Google, Microsoft und andere Anbieter. Felder mit
   Adressen anderer Personen (etwa ein Notfallkontakt) schlägt clubforge nicht vor. Ein neues Zusatzfeld gilt erst, wenn
   du es hier anhakst.
4. **Gruppen:** Gruppe in easyVerein → Abteilung in clubforge. Gleiche Namen sind schon zugeordnet. Gruppen ohne Zuordnung
   werden nicht übernommen, der Bericht nennt sie.
5. Optional unter „Weitere Einstellungen“: „Anmelde-Kennungen aus Zusatzfeldern“, eine Zeile je Feld: `Feldname = <Anmeldeweg>`, z. B.
   `Google Workspace ID = google`. Der Wert muss genau die Kennung sein, die der Anbieter bei der Anmeldung liefert
   (bei Google das `sub` des ID-Tokens, nicht die Adresse); dann erkennt clubforge die Person auch ohne passende Adresse.
   Nur Wege, die es in Verwaltung › Anmeldung gibt; der Abgleich ersetzt diese Zuordnungen bei jedem Lauf.
6. **Vorschau** prüfen, Takt wählen, „Übernehmen und einschalten“.

Gelesen werden nur Mitglieder (keine Anträge), die nicht oder erst in der Zukunft ausgetreten sind. Adressen in dieser
Reihenfolge: Haupt-E-Mail, dienstliche, dienstliche für Rechnungen, private, Workspace,
dann die angehakten Zusatzfelder.

**Der Schlüssel** liegt verschlüsselt in der Datenbank (mit `CF_SECRET_KEY` aus `deploy/.env`), nicht in `.env`:
easyVerein-Schlüssel laufen ab und müssen erneuert werden. Meldet easyVerein, dass ein neuer fällig ist, holt der Worker
ihn selbst und speichert ihn, bevor er ihn benutzt (der alte gilt danach nicht mehr). Er prüft das täglich, auch wenn
kein Abgleich läuft. Schlägt das fehl (Schlüssel abgelaufen oder widerrufen), meldet sich der nächste Lauf als
fehlgeschlagen; dann einen neuen Schlüssel eintragen. Der Schlüssel ist Teil des Datenbank-Backups; ohne `CF_SECRET_KEY`
lässt er sich nicht entschlüsseln.

## Anderes Verwaltungsprogramm: Plugin oder Dienst

Für jedes andere Programm kann ein Plugin oder ein Skript die Liste liefern. Es braucht das Recht „Mitgliederliste liefern“
(`members:sync`) und schickt immer die **ganze** Liste, zum Beispiel jede Nacht. Eine Anleitung mit fertigem Skript steht im
[Rezept](../plugins/rezepte/mitglieder-liefern.md).

1. Modul **Integrationen** einschalten und das Plugin installieren oder unter Verwaltung › Integrationen ein Dienstkonto mit
   dem Recht anlegen.
2. In der Mitgliederquelle erscheint es als eigene Kachel. Auswählen, speichern und eine erste Lieferung anstoßen.
3. Gruppen zuordnen, Vorschau prüfen, „Übernehmen und einschalten“.

Bis dahin rechnet clubforge jede Lieferung nur als Probelauf. Danach wirkt jede Lieferung, mit demselben Löschschutz. Hält er
eine Lieferung an, bestätigst du die Zahl auf der Admin-Seite. Das Konto erfährt nur Zahlen, keine Namen aus clubforge. Es
liefert auch die Anmeldeadressen: Wer die Quelle steuert, bestimmt, wer hineinkommt. Gib das Recht nur einem Dienst, dem ihr
eure Mitgliederverwaltung anvertraut.

## CSV

Für jedes Programm, das eine Tabelle ausgeben kann. clubforge erkennt übliche Überschriften wie „Mitgliedsnummer“, „Vorname“
oder „E-Mail“; im Schritt **Spalten** änderst du die Zuordnung. Die Vorlage gibt es auf der Admin-Seite („Vorlage herunterladen“):

```
externe_id;vorname;nachname;status;eintrittsjahr;email;email_2;abteilungen;strasse;plz;ort;land;telefon
1001;Erika;Beispiel;aktiv;2019;erika.beispiel@example.org;;Triathlon|Laufen;Musterweg 1;12345;Musterstadt;;0171 0000000
```

- Trennzeichen `;`, `,` oder Tabulator (wird erkannt), UTF-8, die erste Zeile sind die Spaltennamen.
- Pflicht: `externe_id`, `vorname`, `nachname`, `email`. `status` leer zählt als aktiv; sonst `aktiv` oder `ausgetreten`.
- `abteilungen` mit `|` getrennt, Namen wie in der Zuordnung auf der Admin-Seite.
- `strasse`, `hausnummer` (falls eigene Spalte), `plz`, `ort`, `land` sind optional und zählen nur mit „Adressen übernehmen“.
- `telefon`, `geburtsdatum` (oder Jahrgang) und `geschlecht` sind ebenfalls optional und zählen nur mit dem jeweiligen
  Schalter („Telefonnummern übernehmen“, „Geburtstage übernehmen“, „Jahrgang und Geschlecht übernehmen“).
- **Die Datei ist immer der vollständige Bestand.** Wer fehlt, wird deaktiviert (mit Löschschutz).
- Fehlerhafte Zeilen (fehlende Pflichtspalte, doppelte ID, unbekannter Status) sperren die Übernahme. Der Probelauf zeigt
  sie mit Zeilennummer.

Die hochgeladene Datei wird nach 7 Tagen gelöscht, die Berichte nach einem Jahr.

## Konten in Zitadel

Nur für Instanzen mit Zitadel (`--login` beim Installieren, [Anmeldung](anmeldung.md)). Mit „Anmeldung vorbereiten (Zitadel)“ gleicht der
Worker nach jedem Abgleich die Anmeldekonten an (SPEC-v2 § 7):

- Neue aktive Mitglieder bekommen ein Konto mit **bestätigter** Login-Adresse und den Metadaten `member_id` und
  `external_id`. Gibt es schon ein Konto mit dieser Adresse, wird es verknüpft statt doppelt angelegt, aber nur, wenn
  seine Metadaten `member_id` zum Mitglied passen oder es ohne `member_id` eine bestätigte Adresse hat. Sonst entsteht
  ein Konflikt „Fehler bei der Anmeldung (Zitadel)“: Konto in Zitadel prüfen (löschen oder Adresse bestätigen lassen).
- Mit „Einladung per Mail an neue Konten“ bekommen sie eine **Willkommens-Mail** mit Link. Darüber legen sie Passkey oder Passwort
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
ganze Instanz (IAM-Owner) anlegt, gültig bis 2099. Nur der Worker liest es; die API sieht von Zitadel nur
`oidc.json` (Volume `zitadel-oidc`). Wer den Worker übernimmt, kann damit Zitadel vollständig verwalten (Konten,
Login-Richtlinie, Apps). Gebraucht werden
weniger Rechte: Konten der Vereins-Organisation anlegen, ändern, sperren, löschen und einladen (mit Metadaten), die
Login-Einstellungen lesen und, für die Marke der Anmeldeseite aus dem Admin-Bereich (`login_branding`), die
Label-Policy der Instanz setzen. Ein so eingeschränktes Dienstkonto ist möglich (eigenes PAT mit Ablaufdatum in
`admin.pat` bzw. `CF_ZITADEL_PAT`, das Owner-PAT außerhalb des Servers), aber noch nicht getestet und nicht
eingerichtet; `zitadel-bootstrap` braucht für Einrichtung, Marke und SMTP weiter das Owner-PAT.

## Anmeldung per Mail-Link oder Code

Seit 0.7.0 vermittelt clubforge die Anmeldung selbst: Link und Code per Mail an jede Adresse aus der Quelle, dazu
Google, Microsoft, Authentik, Keycloak oder Zitadel als Anbieter. Einrichtung und Regeln: [Anmeldung](anmeldung.md).

## Mitglieder, die sich noch nie angemeldet haben

Der Abgleich legt alle aktiven Mitglieder an, auch die, die clubforge nie nutzen. Unter Verwaltung › Standardwerte ›
„Namen und Sichtbarkeit“ lässt sich einstellen, dass sie für andere erst nach ihrer ersten Anmeldung erscheinen und
bis dahin keine Mails bekommen (beides getrennt, Standard aus). Die erste Anmeldung steht in `member.first_login_at`;
für Anmeldungen vor 0.7.0 ist sie aus Sitzungen, Commands und bestätigten Verhaltensregeln nachgetragen. Wessen letzte
Sitzung älter als 90 Tage ist und wer nie etwas geschrieben hat, gilt danach als „noch nie angemeldet“, bis er sich
wieder anmeldet. Bestehende Verantwortliche und Eingeladene bleiben eingetragen.

## Selbst gelöschte App-Konten

Mitglieder können ihr App-Konto löschen und im Verein bleiben. In den 30 Tagen Bedenkzeit aktualisiert der Abgleich die
Person weiter, stellt das Konto aber nicht wieder her. Danach ist sie anonymisiert, und ein Sperreintrag (`HMAC`, pseudonym,
nicht anonym) verhindert, dass der nächste Lauf sie neu anlegt. Der Bericht nennt nur die Zahl.

- **Zurückholen:** Verwaltung › Löschanfragen, externe ID eingeben (ohne externe ID bei der Löschung: die Adresse). Der
  nächste Abgleich legt die Person neu an; App- und Schreibsperren gelten weiter.
- **Verfall:** Fehlt die Person 30 Tage in der Quelle oder ist sie dort so lange ausgetreten, entfällt der Eintrag; der
  Bericht nennt die Zahl. Ein einzelner Lauf ohne sie ändert nichts, taucht sie wieder auf, beginnt die Frist von vorn.
  Wer später wieder eintritt, ist ein neues Mitglied.
- **Ohne externe ID** (nie mit der Quelle verknüpft) erkennt der Abgleich die Person nur an einer Adresse. Mit dem ersten
  Treffer merkt er sich die externe ID. Ändern sich vorher alle Adressen, wird sie neu angelegt; teilt ein neues Mitglied
  eine Adresse mit einem gelöschten Konto, wird es im Zweifel nicht angelegt.
- **Wechsel von `CF_SECRET_KEY`:** Die Einträge sind dann unlesbar. Der Abgleich legt niemanden neu an (Bestand läuft
  weiter), bis der alte Schlüssel zurück ist oder ein Vereins-Admin die Einträge unter Löschanfragen verwirft. Dann
  kommen auch Personen zurück, die ihr Konto gelöscht hatten, und ihre Sperren sind verloren.

## Zum Testen

Im Testbetrieb hat der Seed die Quelle schon vorbereitet: externe IDs `EV-…`, Zusatzadressen, eine geteilte
Familienadresse, zwei Konflikte und einen Probelauf. Eine CSV mit wenigen Zeilen löst gegen den Testverein den
Löschschutz aus. Das ist gewollt und zeigt die Bestätigung.
