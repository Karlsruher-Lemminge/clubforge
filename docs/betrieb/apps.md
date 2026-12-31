# Apps: Anmeldung über clubforge

Eigene Apps des Vereins, etwa eine Kasse, können die Anmeldung clubforge überlassen. Mitglieder brauchen dort kein neues
Passwort, und wer austritt, kommt auch dort nicht mehr hinein. Wie man so eine App baut, steht in
[Eigene Apps mit clubforge-Anmeldung](../apps/README.md).

Das Modul **Apps** ist am Anfang aus.

## App eintragen

1. Verwaltung › Module: „Apps“ einschalten.
2. Verwaltung › Apps › „App eintragen“. Die Adressen nennt euch, wer die App betreibt.
3. Einschalten, **was die App erfährt**. Eine Kennung bekommt sie immer, für jede App eine andere. Schaltet nur ein, was sie
   wirklich braucht:

   | Angabe | Bedenkt dabei |
   |---|---|
   | Name | meist nötig |
   | E-Mail-Adresse | geht nur hinaus, wenn sie bestätigt ist und niemand anderes sie nutzt. Bestätigt ist sie, sobald sich die Person damit angemeldet hat |
   | Rollen in dieser App | für Rechte wie „Kasse“ |
   | Gruppen | ohne private, archivierte und „Alle Mitglieder“ |
   | Mitglieds-ID | verbindet die App mit eurer Mitgliederverwaltung. Nur für Apps, die damit abgleichen |

4. **Geheimnis kopieren** und dem Betreiber der App sicher übergeben. Es ist nur einmal zu sehen. Geht es verloren oder
   gerät in falsche Hände: „Neues Geheimnis“; das alte gilt sofort nicht mehr.
5. **Freigeben:** alle oder eine Auswahl aus Vereins-Admins, Vereinsrollen, Gruppen und Personen. Ohne Freigabe kommt niemand
   hinein.
6. Bei Bedarf **Rollen** anlegen und festlegen, wer sie hat. Den Schlüssel, z. B. `kasse`, gibt die App vor.

Freigegebene Apps finden Mitglieder unter **Ich › Apps › Apps mit Vereinskonto** und am Computer in der Seitenleiste. Ist für jemanden keine
freigegeben, fehlt der Eintrag. Sie öffnen sich im Browser. Vom
Handy aus meldet man sich dort beim ersten Mal noch einmal an, denn der Browser kennt die Sitzung der App nicht. Beim
ersten Öffnen sieht jede Person, was hinausgeht, und erneut, wenn eine Angabe dazukommt.

## Apps, die für Mitglieder handeln

Manche Apps sollen mehr können als anmelden, etwa im Trainingsplan die eigenen Termine zeigen oder zusagen. Unter **Was sie im
Namen der Person darf** legt ihr fest, was höchstens geht. Am Anfang ist nichts eingeschaltet.

- Gebraucht wird auch das Modul „Zugriff für Programme“. Schaltet ihr es aus, ruht der Zugriff aller Apps. Die Freigaben dort
  gelten für Keys und Assistenten, nicht für Apps: Bei Apps zählt, wer die App nutzen darf.
- Jede Person stimmt bei der Anmeldung selbst zu und bekommt dazu eine Mail. Beenden kann sie den Zugriff unter Ich › Apps.
- Die App kann nie mehr als die Person selbst und sieht nichts aus privaten Bereichen. „Mitglieder und Teilnehmende“ gibt ihr
  Namen anderer: Schaltet das nur ein, wenn sie es braucht.
- Nehmt ihr ein Recht weg, endet der Zugriff aller, die es erlaubt hatten, sofort. Schaltet ihr es später wieder ein, fragt
  clubforge jede Person neu.
- Wer was erlaubt oder beendet hat, steht im Protokoll.

## Wer den Zugang verliert

| Ereignis | Folge |
|---|---|
| Austritt, App-Sperre, gelöschtes App-Konto, Freigabe entzogen, App ausgeschaltet | keine neue Anmeldung, und clubforge meldet die Person binnen Sekunden bei der App ab |
| Rolle in der App entzogen | ebenso; die nächste Anmeldung gilt ohne die Rolle |
| Abgemeldet bei clubforge oder „Alle Sitzungen beenden“ | Anmeldungen aus dieser Sitzung enden auch in den Apps |
| Gruppe oder Vereinsrolle verlassen, über die Freigabe oder Rolle in der App lief | wie entzogen: clubforge meldet die Person ab |
| Gruppe, Vereinsrolle, Name oder Mailadresse geändert, Freigabe bleibt | keine Abmeldung; die App erfährt es bei der nächsten Anmeldung |
| Rolle dazubekommen | gilt ab der nächsten Anmeldung |

Das Abmelden klappt nur, wenn die App eine **Abmeldeadresse** hat. Fragt danach, besonders bei Apps mit Geld- oder
Personendaten. Nimmt die App eine Abmeldung nicht an, versucht clubforge es bis zu achtmal über rund 15 Stunden; danach steht
bei der App ein Warnhinweis. Schaltet ihr nur das **Modul** aus, sind neue Anmeldungen gesperrt, laufende in den Apps gehen
weiter.

## Datenschutz

- Betreibt jemand anderes die App, klärt vorher, auf welcher Grundlage die Daten dorthin gehen, und schließt bei Bedarf einen
  Vertrag zur Auftragsverarbeitung. Der Hinweis beim ersten Öffnen informiert nur, er ist keine Einwilligung.
- Was die App speichert, löscht clubforge nicht. Nach der Anonymisierung einer Person steht ihre Kennung 90 Tage unter
  Verwaltung › Apps › „Gelöschte Personen“. Gebt sie an den Betreiber weiter.
- Fristen: [Datenschutz](datenschutz.md).

## Betrieb

**Adresse des Vereins:** Sie steckt im Aussteller. Ändert ihr sie, müssen alle Apps neu eingerichtet werden.

**Fällt clubforge aus**, kann sich bei keiner App jemand neu anmelden. Laufende Sitzungen dort gehen weiter. Fragt bei
wichtigen Apps nach einem Notzugang.

**Schlüssel:** clubforge unterschreibt Anmeldungen mit einem eigenen Schlüssel im Volume `api-keys`. Er ist im
[Backup](backups.md) enthalten. Ein Wechsel ist nicht regelmäßig nötig. Wer ihn möchte:

```bash
docker compose -f deploy/compose.yaml exec api python -m clubforge.admin oidc-rotate-key
```

Der neue Schlüssel unterschreibt ab dem nächsten Tag, damit alle Apps ihn vorher kennen; der alte verschwindet eine Woche danach
beim nächsten Start der API. Ist der Schlüssel in falsche Hände geraten, löscht `--now` ihn sofort. Startet danach API
und Worker neu, sonst unterschreiben sie bis zu einer Minute mit dem alten weiter, und dann die Apps: Viele merken sich die
Schlüssel bis zu einem Tag und nehmen so lange auch gefälschte Anmeldungen mit dem alten an.

```bash
docker compose -f deploy/compose.yaml restart api worker
```

**Fremde Software** wie Nextcloud, BookStack oder DokuWiki haben wir noch nicht ausprobiert. Sie muss OpenID Connect mit
Authorization Code und `RS256` können. Zwei Schalter helfen bei älterer Software: „PKCE verlangen“ ausschalten und „Auch
unbestätigte Adressen“. Vorsicht bei Software, die Konten über die E-Mail-Adresse zuordnet: Lasst den zweiten Schalter dort aus,
sonst landet jemand mit einer falsch eingetragenen Adresse im Konto einer anderen Person.
