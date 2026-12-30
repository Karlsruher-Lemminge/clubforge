# Google-Gruppen (optional)

Wer im Verein Google Workspace nutzt, kann Google-Gruppen auf Gruppen in der App abbilden: Wer in der Google-Gruppe
`helfer@example.org` ist, kommt automatisch in die Gruppe „Helferteam“, auch wenn sie privat ist. Standard ist aus.
Ebenso bekommen Personen über eine Google-Gruppe eine **Vereinsrolle**, etwa „Vorstand“. Eine Google-Gruppe kann zu
mehreren Gruppen und Rollen führen. Der Abgleich liest nur. In Google ändert er nichts.

## Was passiert

- **Aufnehmen:** Wer in Google dabei ist und in der App ein aktives Mitglied, kommt in die Gruppe, immer als „Mitglied“,
  nie als Admin. Eine offene Beitrittsanfrage gilt damit als angenommen.
- **Entfernen:** Wer die Google-Gruppe verlässt, verlässt auch die Gruppe in der App, aber nur, wenn die Mitgliedschaft
  aus Google stammt. Von Hand Aufgenommene bleiben. Wer inzwischen Admin der Gruppe ist, bleibt ebenfalls; die Seite zählt
  diese Personen.
- **Wer schon Mitglied ist,** bleibt unverändert, auch mit seiner Rolle.
- **Austreten und Entfernen in der App** geht für Mitgliedschaften aus Google nicht, solange der Abgleich eingeschaltet
  ist: Der nächste Lauf nähme es zurück.
- **Vereinsrollen** folgen denselben Regeln: Wer die Google-Gruppe verlässt, verliert die Rolle, von Hand vergebene bleiben.
  Solange der Abgleich läuft, lässt sich eine Rolle aus Google in der App nicht wegnehmen. Vereins-Admin wird über Google
  niemand.
- **Untergruppen** zählen mit. „Alle in der Organisation“ als Mitglied einer Google-Gruppe geht nicht, weil Google dort
  nicht sagt, wer das ist.
- **Gruppen einer Abteilung,** die sich aus der Mitgliederquelle füllen, lassen sich auch zuordnen. Es bleibt, wer auf
  einem der beiden Wege dazugehört.

Der Abgleich läuft stündlich, kurz nach einer Anmeldung (höchstens alle zwei Minuten) und mit „Jetzt abgleichen“. Die
Anmeldung wartet nie darauf. Google selbst meldet Änderungen in Untergruppen
[bis zu zehn Minuten später](https://developers.google.com/workspace/admin/directory/v1/guides/manage-group-members).

## Wer erkannt wird

Eine Person gilt als erkannt, wenn ihr Google-Konto als Anmeldeweg verknüpft ist oder wenn ihre Adresse in der
Mitgliederquelle steht. Das sind dieselben Regeln wie bei der Anmeldung. Übersprungen und gezählt werden Adressen, die zu
mehreren Mitgliedern passen, und Personen, bei denen ein anderes Google-Konto verknüpft ist. Sie werden weder
aufgenommen noch entfernt. Adressen ohne aktives Mitglied nennt die Seite nur als Zahl.

Streicht die Mitgliederquelle eine Adresse, ist die Person darüber nicht mehr zu erkennen und verlässt die Gruppe.

## Einrichten

Schritt 3 kann nur ein **Super Admin** eures Workspace.

1. **Schnittstelle einschalten.** In der [Google Cloud Console](https://console.cloud.google.com/) ein Projekt wählen oder
   anlegen und unter „APIs und Dienste“ die **Admin SDK API** aktivieren.
2. **Dienstkonto anlegen.** Unter „IAM und Verwaltung“ › „Dienstkonten“ ein Dienstkonto anlegen, ohne Rollen im Projekt.
   Unter „Schlüssel“ einen **JSON-Schlüssel** erstellen. Die Datei ist ein Passwort. Das Dienstkonto vom
   [Google-Kalender](google-kalender.md) geht auch, ein eigenes ist sauberer.
3. **Leserecht geben.** In der [Admin-Konsole](https://admin.google.com/) unter „Konto“ › „Administratorrollen“ bei
   **Groups Reader** „Admin zuweisen“ › „Dienstkonten zuweisen“ wählen und die Adresse des Dienstkontos eintragen
   (endet auf `…iam.gserviceaccount.com`). Google beschreibt das unter
   [Assign specific admin roles](https://knowledge.workspace.google.com/admin/users/assign-specific-admin-roles).
4. **In der App hinterlegen.** Als Vereins-Admin Verwaltung › Mitglieder › **Google-Gruppen** öffnen, den Inhalt der
   JSON-Datei einfügen und speichern. Die Datei danach löschen.
5. **Zuordnen und einschalten.** Die Domain eures Workspace eintragen, dann lädt die Seite eure Google-Gruppen. Unter „Frei“
   eine antippen, Gruppen und Rollen ankreuzen, speichern und den Abgleich einschalten.

Die Liste zeigt je Google-Gruppe, wohin sie führt: eckige Marken sind Gruppen, runde sind Rollen. Vor dem Speichern steht im
Blatt, wie viele Personen der Google-Gruppe die App erkennt. Technische Gruppen wie `postmaster` lassen sich ausblenden. Fehlt
eine in der Liste, etwa aus einer zweiten Domain, geht sie über „Adresse eintippen“.

Eine private Gruppe kann nur zuordnen, wer selbst darin ist. „Alle Mitglieder“ und archivierte Gruppen gehen nicht. Je
Gruppe und je Rolle ist eine Google-Gruppe möglich; sollen es mehrere sein, in Google eine übergeordnete Gruppe anlegen.

### Zur Rolle „Groups Reader“

Google beschreibt sie als Rolle, die
[Gruppen lesen, aber nicht ändern darf](https://knowledge.workspace.google.com/admin/users/prebuilt-administrator-roles),
und erlaubt, einem Dienstkonto jede Rolle außer Super Admin zu geben.
[Domainweite Delegierung ist nicht nötig](https://workspaceupdates.googleblog.com/2020/08/use-service-accounts-google-groups-without-domain-wide-delegation.html).
Dass genau diese Rolle für das Lesen der Mitglieder reicht, schreibt Google nirgends ausdrücklich. Meldet die Seite „darf
diese Gruppe nicht lesen“, obwohl Adresse und Rolle stimmen, hilft eine eigene Rolle mit dem Recht, Gruppen zu lesen. Die
App fragt nur zwei Lesezugriffe an und kann damit nichts ändern: `admin.directory.group.member.readonly` für den Abgleich und
`admin.directory.group.readonly` für die Liste auf der Seite.

## Wenn etwas nicht stimmt

Bei einem Fehler, einer unvollständigen Antwort oder einer nicht lesbaren Untergruppe wird **niemand entfernt**. Die Seite
zeigt je Zuordnung den letzten Lauf, die Zahlen und den Fehler.

**Bremse:** Erkennt ein Lauf niemanden mehr oder müssten mehr als zwei Personen und zugleich mehr als ein Viertel der aus
Google Aufgenommenen gehen, hält er an („wartet auf dich“). Aufgenommen wird weiter. „Trotzdem entfernen“ gilt nur für
genau diese Personen; ändert sich die Liste vorher, fragt die Seite neu.

| Meldung | Was tun |
|---|---|
| lehnt den Schlüssel ab | Schlüssel in Google gelöscht oder Dienstkonto gesperrt: neuen hinterlegen |
| Admin SDK API nicht aktiviert | Schritt 1, danach einige Minuten warten |
| darf diese Gruppe nicht lesen | Schritt 3; ist die Rolle auf bestimmte Gruppen begrenzt, muss diese dabei sein |
| gibt es nicht | Adresse prüfen, nicht den Namen eintragen |
| Untergruppe nicht lesbar | meist eine Gruppe aus einer fremden Domain: in Google entfernen |
| zu groß | je Zuordnung höchstens 10.000 Personen und 100 Gruppen samt Untergruppen: kleinere Google-Gruppe nehmen |

**Abschalten** oder Schlüssel löschen entfernt niemanden. Beim Entfernen einer Zuordnung fragt die Seite, ob die aus
Google Aufgenommenen bleiben oder gehen. Wer bleibt, gilt danach als von Hand aufgenommen.

## Datenschutz

Wer in Google eine zugeordnete Gruppe verwaltet, entscheidet damit, wer in der App hineinkommt und dort die Chats liest,
auch bei privaten Gruppen. Bei einer Rolle vergibt diese Person deren Rechte, etwa wichtige Neuigkeiten zu verschicken. Prüft vorher, wer das in Google darf und ob dort jemand von selbst beitreten kann.

An Google gehen nur die Domain, die Adressen der zugeordneten Google-Gruppen und die Kennungen ihrer Untergruppen, nichts über
Mitglieder der App. Die Mitgliederliste aus Google wird nur im Arbeitsspeicher verglichen; gespeichert werden Zahlen und die
Mitgliedschaften. Mehr dazu: [Datenschutz](datenschutz.md#google-gruppen).
