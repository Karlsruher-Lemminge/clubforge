# Mitglieder: woher sie kommen

## Stand heute

- **Anmelden** kann nur, wer in der Datenbank als aktives Mitglied steht und ein Zitadel-Konto mit derselben E-Mail-Adresse hat.
- **Anlegen** geht bisher mit `deploy/admin.sh` (siehe [Erster Login](erster-login.md)): eine Person pro Aufruf, mit
  Einmalpasswort. Für einen kleinen Verein reicht das; eine Oberfläche zum Anlegen und Importieren gibt es noch nicht.
- **Rudel „Alle Mitglieder“**: Die Datenbank-Migration 0013 legt es bei jeder Instanz an (offen, mit Kanal); jede neu angelegte Person
  wird automatisch aufgenommen. Vereinsweite Termine hängen daran.
- **Mitgliederquelle easyVerein**: Die Spezifikation sieht einen regelmäßigen Abgleich mit easyVerein vor (Mitglieder, Eintritts- und
  Austrittsdaten, Abteilungen). Er ist in dieser Version **noch nicht enthalten**. Bis dahin gilt: Die Mitgliederliste pflegt ihr
  an einer Stelle (easyVerein oder Tabelle) und legt neue Personen mit `admin.sh --member` an.
- Wer den Verein verlässt, wird nicht automatisch gesperrt. Das Sperren geht über den Status des Mitglieds (`inactive`,
  `blocked`; ein inaktives Mitglied verliert beim nächsten Token-Abruf seine Sitzung) und das Löschen des Zitadel-Kontos in der
  Verwaltung. Die Anbindung an die Mitgliederquelle soll das später automatisieren.

## Testpersonen nur im Testbetrieb

Im Testbetrieb (`gen-env.sh <hostname>`) legt `zitadel-bootstrap` sechs fiktive Personen mit `example.org`-Adressen und einem
gemeinsamen Passwort an, und `seed` füllt die Datenbank mit einem Testverein (400 Mitglieder, 100.000 Nachrichten).

Im Vereinsbetrieb ist beides **aus**:

- `gen-env.sh --public` schreibt `BOOTSTRAP_TEST_USERS=false`: keine Testpersonen in Zitadel.
- **Den Seed nie ausführen.** `docker compose --profile tools run seed` füllt eine leere Datenbank mit fiktiven Daten. Die
  Werkzeuge im Profil `tools` (Seed, Tests, Mailpit, E2E) gehören nicht auf einen Vereinsserver.

Versehentlich Testpersonen angelegt? Mitglieder mit `@example.org` in der Datenbank löschen und die gleichnamigen Nutzer in
der Zitadel-Verwaltung entfernen.
