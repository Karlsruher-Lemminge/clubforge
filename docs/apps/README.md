# Eigene Apps mit clubforge-Anmeldung

Diese Anleitung ist für alle, die eine App für den Verein bauen, etwa eine Kasse oder eine Trainingsplanung. Die Mitglieder
melden sich dort mit ihrem Vereinskonto an; deine App braucht keine Passwörter, keine Mitgliederliste und keine eigene
Rechteverwaltung. clubforge spricht dafür **OpenID Connect**, das fast jede Bibliothek kennt.

Was der Verein einstellt, steht in [Apps verwalten](../betrieb/apps.md). Zwei vollständige Beispiele zum Kopieren:
[FastAPI mit Authlib](beispiele/fastapi/app.py) und [Node mit openid-client](beispiele/node/server.mjs).

> Eine App erfährt zunächst nur, **wer** da ist. Termine lesen oder zusagen darf sie erst, wenn Verein und Person es ihr
> erlauben: [Im Namen der Person handeln](#im-namen-der-person-handeln).

## In fünf Schritten

1. **Modul einschalten.** Ein Vereins-Admin schaltet unter Verwaltung › Module „Apps“ ein.
2. **App eintragen** unter Verwaltung › Apps. Zum Entwickeln gehen auch Adressen wie `http://localhost:8000/…`, sonst nur
   `https://`. Jede Adresse braucht einen Pfad, mindestens `/`; die Abmeldeadresse muss immer im Internet erreichbar sein.

   | Feld | Beispiel |
   |---|---|
   | Startadresse | `https://kasse.example.org/login` |
   | Rückleitung | `https://kasse.example.org/login/zurueck` |
   | Rückleitung nach dem Abmelden | `https://kasse.example.org/` |
   | Abmeldeadresse der App | `https://kasse.example.org/abgemeldet` |

3. **Drei Werte übernehmen:** Aussteller, Client-ID und Geheimnis. Das Geheimnis erscheint nur einmal. Es gehört in die
   Umgebung des Servers, nie in den Browser, eine App auf dem Handy oder ins Repository.
4. **Freigeben**, wer die App nutzen darf, und einschalten, was sie erfährt. Ohne Freigabe kommt niemand hinein, auch kein
   Vereins-Admin.
5. **Beispiel starten** und anmelden:

   ```bash
   cd docs/apps/beispiele/fastapi
   pip install "authlib>=1.9" fastapi httpx itsdangerous joserfc python-multipart uvicorn
   ISSUER=https://verein.example.org/api/v1/oidc CLIENT_ID=app-… CLIENT_SECRET=cfs_… \
   APP_URL=http://localhost:8000 uvicorn app:app --port 8000
   ```

   ```bash
   cd docs/apps/beispiele/node
   npm install
   ISSUER=https://verein.example.org/api/v1/oidc CLIENT_ID=app-… CLIENT_SECRET=cfs_… \
   APP_URL=http://localhost:8000 npm start
   ```

## Was deine Bibliothek braucht

Die meisten brauchen nur den Aussteller und holen sich den Rest unter
`<Aussteller>/.well-known/openid-configuration`.

| Einstellung | Wert |
|---|---|
| Aussteller (Issuer) | `https://<Adresse des Vereins>/api/v1/oidc` |
| Ablauf | Authorization Code (`response_type=code`) |
| PKCE | `S256`, Pflicht. Der Verein kann es je App abschalten, falls Software es nicht kann |
| Anmeldung der App am Token-Endpunkt | `client_secret_basic` oder `client_secret_post` |
| Signatur des ID-Tokens | `RS256` |
| Scopes | `openid`, dazu `profile` für den Namen und `email` für die Adresse; `api:…` für den [Zugriff im Namen der Person](#im-namen-der-person-handeln) |
| Erneuerungstoken | nur zusammen mit `api:…` |

Die Rückleitung muss **zeichengleich** mit der eingetragenen sein, auch beim Schrägstrich am Ende.

## Was du erfährst

| Angabe | Inhalt | Wann |
|---|---|---|
| `sub` | Kennung der Person, nur für deine App, ändert sich nie | immer |
| `sid` | Kennung dieser Anmeldung, für die Abmeldung | immer, im ID-Token |
| `auth_time` | wann die Person sich zuletzt wirklich angemeldet hat | immer, im ID-Token |
| `name` | Name wie im Verein angezeigt | eingeschaltet und Scope `profile` |
| `email`, `email_verified` | bestätigte Adresse, die keine andere aktive Person nutzt. Lässt der Verein „Auch unbestätigte Adressen“ zu, kann `email_verified` `false` sein | eingeschaltet und Scope `email` |
| `roles` | Liste der Rollen in **deiner** App, z. B. `["kasse"]` | eingeschaltet |
| `groups` | IDs der Gruppen, ohne private, archivierte und „Alle Mitglieder“ | eingeschaltet |
| `external_id` | Kennung aus der Mitgliederverwaltung | eingeschaltet |

- **Erkenne Personen an `sub`**, nie an Name oder E-Mail. Familien teilen sich Adressen, Namen ändern sich, und jede Angabe
  außer `sub` kann fehlen.
- **Bestehende Konten verknüpfst du einmal**, über `external_id` oder von Hand, und merkst dir dann `sub`. Verknüpfst du über
  die E-Mail, prüfe `email_verified`.
- **Rechte kommen aus `roles`.** Der Verein legt die Rollen unter Verwaltung › Apps an und bestimmt, wer sie hat. Du legst
  fest, was sie bedeuten. Eine neue Rolle gilt ab der nächsten Anmeldung.
- Beim ersten Öffnen zeigt clubforge der Person, was hinausgeht. Kommt später eine Angabe dazu oder läuft deine App
  unter einem anderen Host, zeigt es den Hinweis noch einmal. Bis dahin fehlt die Angabe. Mit `prompt=none` kommt so lange
  `consent_required`.
- Verzichtet deine App auf PKCE, muss sie `nonce` schicken und im ID-Token prüfen, sonst kommt `invalid_request`.

## Im Namen der Person handeln

Deine App kann für die angemeldete Person Termine lesen, zusagen oder Neuigkeiten entwerfen, zum Beispiel ihre nächsten Trainings
im Trainingsplan zeigen. Dafür müssen zwei zustimmen:

1. **Der Verein** legt unter Verwaltung › Apps fest, was die App höchstens darf. Standard ist nichts. Außerdem muss das Modul
   „Zugriff für Programme“ eingeschaltet sein.
2. **Die Person** erlaubt es bei der Anmeldung auf einer eigenen Seite. Ist ihre Anmeldung bei clubforge älter als 10 Minuten, meldet sie
   sich dafür neu an. Sie kann sich auch nur anmelden, ohne etwas zu erlauben.

| Scope | Damit geht |
|---|---|
| `api:read` | sichtbare Termine, Gruppen und Neuigkeiten lesen |
| `api:write` | zu- und absagen, Termine anlegen, ändern und absagen, Neuigkeiten entwerfen |
| `api:people` | Namen im Verzeichnis und in Teilnehmerlisten |
| `api:publish` | eigene Entwürfe veröffentlichen |

Frage nur nach dem, was du brauchst, etwa `scope=openid profile api:read`. PKCE ist hier immer Pflicht. **Lies `scope` in der Antwort
des Token-Endpunkts:** Dort steht, was wirklich gilt. Hat der Verein ein Recht nicht freigegeben oder die Person sich nur
angemeldet, fehlt es, und deine App muss ohne auskommen.

```bash
curl https://verein.example.org/api/v1/personal/my_agenda -H "Authorization: Bearer $ACCESS_TOKEN"
```

Alle Funktionen stehen unter [Persönliche API](../api/persoenlich.md). Es gelten immer die Rechte der Person: Was sie in der App nicht
darf, darf deine App auch nicht. Privates bleibt außen vor.

**Token erneuern.** Das Zugangstoken gilt eine Stunde. Danach holst du mit dem Erneuerungstoken ein neues Paar:

```bash
curl https://verein.example.org/api/v1/oidc/token -u "$CLIENT_ID:$CLIENT_SECRET" \
  -d grant_type=refresh_token -d "refresh_token=$REFRESH_TOKEN"
```

- Jedes Erneuerungstoken gilt **einmal**. Speichere das neue, bevor du weiterarbeitest, und erneuere nie zweimal gleichzeitig: Ein
  zweiter Gebrauch gilt als Diebstahl und beendet den Zugriff. Nur wenn die Antwort verloren ging, darfst du es binnen
  30 Sekunden ein einziges Mal wiederholen, solange vom neuen Paar nichts benutzt ist.
- `503 temporarily_unavailable` heißt: Der Verein hat ein Modul ausgeschaltet, der Zugriff ruht nur. Behalte das Token und warte
  `Retry-After` ab.
- `invalid_grant` heißt: Der Zugriff ist vorbei. Schicke die Person neu zur Anmeldung.
- Bewahre beide Token nur auf deinem Server auf, nie im Browser.
- `userinfo` nimmt nur das erste Zugangstoken, und nur 5 Minuten lang.

**Wann der Zugriff endet:** wenn die Person ihn unter Ich › Apps beendet, sich bei clubforge oder über deine App abmeldet, austritt oder
die Freigabe verliert, wenn der Verein der App ein Recht nimmt oder sie ausschaltet, und in jedem Fall 30 Tage nach der Anmeldung. Für Abläufe, die
ohne angemeldete Person weiterlaufen, etwa einen Abgleich in der Nacht, nimm ein [Dienstkonto](../api/anmeldung.md#dienstkonto-und-token).

## Sitzungen und Abmelden

Nach der Anmeldung führt deine App ihre eigene Sitzung. Zwei Dinge sind wichtig:

1. **Höchstens 12 Stunden.** Danach schickst du die Person wieder zu `/login`. Ist sie bei clubforge noch angemeldet, merkt
   sie davon nichts.
2. **Abmeldeadresse einbauen** (Back-Channel Logout). clubforge meldet dort innerhalb von Sekunden, wenn eine Anmeldung nicht
   mehr gilt: Austritt, App-Sperre, gelöschtes Konto, Freigabe oder Rolle entzogen, App ausgeschaltet, bei clubforge abgemeldet. Ohne sie bleibt
   jemand nach dem Austritt in deiner App, bis die Sitzung endet.

**Rechte in deiner App:** Benutze dafür die Rollen der App (`roles`), nicht `groups`. Verliert jemand eine Rolle
der App, meldet clubforge die Person ab. Ändern sich nur Gruppen oder andere Angaben, bleibt sie angemeldet, und deine App
kennt bis zur nächsten Anmeldung den alten Stand.

clubforge schickt ein `POST` mit dem Formularfeld `logout_token`, einem signierten JWT. Prüfe:

- Signatur mit den Schlüsseln aus `jwks_uri`, nur `RS256`
- `iss` ist der Aussteller, `aud` deine Client-ID, `exp` nicht vorbei
- `events` enthält `http://schemas.openid.net/event/backchannel-logout`, `nonce` fehlt

Dann beende alle Sitzungen mit dieser `sid` und antworte mit `200`. Dafür müssen Sitzungen auf dem Server stehen; ein
signiertes Cookie allein lässt sich nicht zurückrufen. Antwortet deine App nicht, versucht clubforge es bis zu achtmal
über rund 15 Stunden. Merke dir `sid` höchstens 30 Tage: Länger verfolgt clubforge eine Anmeldung nicht. Die Adresse muss im
Internet über `https` auf Port 443 erreichbar sein, deshalb lässt sich das auf dem eigenen Rechner nur mit einem Tunnel
ausprobieren.

**Abmelden aus der App:** Beende deine Sitzung und schicke die Person zum `end_session_endpoint` mit `id_token_hint` und
`post_logout_redirect_uri`. clubforge fragt dort, ob sie sich auch beim Verein abmelden möchte. Deine Abmeldeadresse bekommt
auch für diese Anmeldung eine Nachricht; antworte mit `200`, selbst wenn du die Sitzung schon beendet hast.

## Heikle Aktionen

Für eine Auszahlung willst du sicher sein, dass wirklich die Person davorsitzt. Schicke sie mit `max_age=300` (oder
`prompt=login`) erneut durch die Anmeldung und prüfe danach `auth_time` im ID-Token. Prüfe es wirklich: Der Parameter steht in
der Adresse, die Person könnte ihn entfernen.

## Notzugang

Ist clubforge nicht erreichbar, kann sich niemand neu anmelden; laufende Sitzungen gehen weiter. Braucht deine App auch dann
einen Zugang, baue einen, der **ohne** clubforge auskommt und im Alltag geschlossen ist: zum Beispiel einen Befehl auf dem
Server, der einen Link ausgibt, der einmal und nur 15 Minuten gilt. Ein festes zweites Passwort im Alltag ist keine gute Idee:
Es überlebt jeden Austritt.

## Wenn Mitglieder gehen

30 Tage nach dem Austritt anonymisiert clubforge die Person. Ihre `sub` gehört dann niemandem mehr und steht 90 Tage unter
Verwaltung › Apps › Gelöschte Personen. **Deine App löscht nicht von selbst.** Kläre mit dem Verein, was du wie lange
aufbewahren musst, bei Belegen etwa die gesetzliche Frist.

## Fehlersuche

| Was du siehst | Ursache |
|---|---|
| Seite „Das hat nicht geklappt“ | Client-ID falsch, App ausgeschaltet oder gelöscht |
| Seite „Anmeldung abgelehnt“ | `redirect_uri` weicht ab, oft nur ein `/` oder `http` statt `https` |
| Seite „Nicht freigegeben“ | die Person steht nicht in der Freigabe |
| `invalid_request` bei der Rückkehr | meist fehlt `code_challenge` (PKCE) |
| `invalid_client` | Geheimnis falsch oder inzwischen erneuert |
| `invalid_grant` | Code älter als 60 Sekunden, schon benutzt, `redirect_uri` oder PKCE passt nicht. Beim Erneuern: Der Zugriff ist beendet |
| Scope `api:…` fehlt in der Antwort | der Verein erlaubt es der App nicht, das Modul „Zugriff für Programme“ ist aus, oder die Person hat sich nur angemeldet |
| `consent_required`, `login_required` bei `prompt=none` | die Person muss erst sichtbar durch die Anmeldung |
| Name fehlt | Angabe nicht eingeschaltet oder Scope `profile` fehlt |
| E-Mail fehlt | nicht bestätigt oder von mehreren Personen genutzt |
| `404` bei der Discovery, `503 temporarily_unavailable` an `token` und `userinfo` | das Modul „Apps“ ist aus, beim Erneuern auch „Zugriff für Programme“ |

## Grenzen

- Nur Apps mit eigenem Server, die ein Geheimnis bewahren können. Reine Browser- oder Handy-Apps ohne Server gehen nicht.
- Ohne Scope `api:…` gilt das Zugangstoken 5 Minuten und nur für `userinfo`, ein Erneuerungstoken gibt es dann nicht. Das ID-Token enthält dieselben Angaben, du brauchst `userinfo` also
  meist nicht.
- Höchstens 50 Apps je Verein, 10 Rückleitungen und 30 Rollen je App.
