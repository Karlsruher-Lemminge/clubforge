# Mitglieder: woher sie kommen

## Stand heute

- **Anmelden** kann nur, wer in der Datenbank als aktives Mitglied steht. Zugeordnet wird über eine
  der E-Mail-Adressen (alle aus der Quelle zählen, nicht nur die erste), siehe [Anmeldung](anmeldung.md).
- **Mitgliederquelle**: easyVerein (Abgleich täglich, auf Wunsch öfter) oder CSV, eingerichtet in der Web-App unter Verwaltung ›
  Mitgliederquelle. Der Abgleich legt Mitglieder an, gleicht sie an, deaktiviert Ausgetretene (mit Probelauf und
  Löschschutz) und mit Zitadel auf Wunsch die Konten dort. Siehe [Mitgliederquelle](mitgliederquelle.md).
- **Ohne Quelle** legt `deploy/admin.sh` eine Person pro Aufruf an und gibt für die erste Admin-Person einen Anmelde-Link aus (siehe [Erster Login](erster-login.md)).
- **Gruppe „Alle Mitglieder“**: Die Datenbank-Migration 0013 legt sie bei jeder Instanz an (offen, mit Kanal); jede neu angelegte Person
  wird automatisch aufgenommen. Vereinsweite Termine hängen daran.
- **Einsortieren**: Verwaltung › Alle Mitglieder zeigt unter „Ohne Gruppe“, wer außer „Alle Mitglieder“ in keiner Gruppe ist. Ein
  Vereins-Admin kreuzt Personen an und fügt sie zusammen einer Gruppe hinzu, auch solche, die sich noch nie angemeldet haben.
  Es geht um höchstens 200 Personen je Aufruf (`rudel.add_members`); die App teilt größere Auswahlen auf.
- **Austritt**: Mit Quelle deaktiviert der nächste Abgleich die Person; ihre Sitzungen enden sofort, ein Zitadel-Konto wird
  gesperrt. 30 Tage danach anonymisiert der Server die Person ([Datenschutz](datenschutz.md)). Ohne Quelle
  gibt es dafür in der Verwaltung keinen Knopf: Ein Vereins-Admin sperrt dort nur den Zugang (Alle Mitglieder › Person ›
  „App sperren“), anonymisiert wird dann niemand. Als ausgetreten gilt die Person erst mit dem Status `inactive`, den
  ohne Quelle nur der Betrieb in der Datenbank setzt. Ein Zitadel-Konto, falls vorhanden, dort selbst sperren.

## Testpersonen nur im Testbetrieb

Im Testbetrieb (`gen-env.sh <hostname>`) legt `zitadel-bootstrap` sechs fiktive Personen mit `example.org`-Adressen und einem
gemeinsamen Passwort an, und `seed` füllt die Datenbank mit einem Testverein (400 Mitglieder, 100.000 Nachrichten; weitere
Themen und eigene Daten: [Testdaten](testdaten.md)).

Im Vereinsbetrieb ist beides **aus**:

- `gen-env.sh --public` schreibt `BOOTSTRAP_TEST_USERS=false`: keine Testpersonen in Zitadel.
- **Den Seed nie ausführen.** `docker compose --profile tools run seed` füllt eine leere Datenbank mit fiktiven Daten. Die
  Werkzeuge im Profil `tools` (Seed, Tests, Mailpit, E2E) gehören nicht auf einen Vereinsserver.

Versehentlich Testpersonen angelegt? Mitglieder mit `@example.org` in der Datenbank löschen und die gleichnamigen Nutzer in
der Zitadel-Verwaltung entfernen.
