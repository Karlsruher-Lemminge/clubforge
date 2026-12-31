# ADR 0004 – Plugin-System: Manifest, abgeschottete Web-Apps und eigene Dienste

- Status: **angenommen**
- Datum: 2026-12-22
- Bezug: Entwurf Plugin-System vom 2026-12-22 (internes Planungsdokument), ersetzt
  [SPEC-plattform § 4](../spec/docs/SPEC-plattform.md) in der Fassung 0.7

## Kontext

Vereine wollen clubforge erweitern: eigene Abläufe (Auslagen), Bots, Auswertungen, angepasste Ansichten. SPEC-plattform § 4 ließ
bisher nur Konfiguration, Module und Integrationen von außen zu und schloss Web-Apps und Plugins aus. Damit landete jeder
besondere Wunsch entweder im Kern, wo ihn alle Vereine mittragen, oder gar nicht in der App.

Der Grund für den Ausschluss bleibt richtig: Fremder Code in API, Worker, Datenbank oder App-Bundle hebelt Rechteprüfung und
Updates aus.

## Entscheidung

1. **Ein Plugin ist ein Manifest**, wahlweise mit Web-Paket (statische Dateien) und Dienst (eigener Container oder externer Server).
   Eine Formular-App braucht nur das Manifest.
2. **Fremder Code läuft nie im Kern.** Web-Pakete laufen in einem Sandbox-iframe ohne eigenen Ursprung, Dienste in einem eigenen Netz
   oder beim Dienstleister. Keine eigenen Tabellen, RLS-Regeln oder Sync-Streams, keine Ausdruckssprache.
3. **Eine Brücke** (`MessagePort`, Version 1) ist der einzige Weg vom Web-Paket zu Daten. Rechte prüft immer der Server; der Host lehnt nur
   früher ab. In iOS und Android öffnet eine Plugin-App den System-Browser, auf dem Desktop vorerst auch.
4. **Zwei Handlungsarten:** als es selbst (Bot) oder im Namen einer Person, dann mit Positivliste, Zustimmung und Bestätigung. Private
   Gruppen und Termine bleiben in beiden Fällen unsichtbar.
5. **Verträge stehen an einer Stelle und werden erzeugt oder gespiegelt:** Manifest, Rechte und Kopfzeilen in Python
   (`server/clubforge/plugins/`), die Brücke in TypeScript (`packages/plugin-sdk`). Tests halten beide Seiten gleich. Innerhalb einer
   Version kommen nur Ergänzungen; eingefrorene Beispiele prüfen das.
6. **Das SDK steht unter MIT** und hängt von nichts aus clubforge ab. `packages/plugin-host` bleibt AGPL und hängt vom SDK ab, nie umgekehrt.

## Befunde der Versuche

### Sandbox in drei Browsern

Wiederholbar mit `e2e/plugin-sandbox/run.sh` (Playwright 1.55 mit Chromium, Firefox und WebKit unter Linux; **nicht** Safari selbst). Jede
Prüfung hat eine Gegenprobe ohne Schutz.

| Frage | Ergebnis |
|---|---|
| Cookie, `localStorage`, IndexedDB, Cache, Elternfenster, Service Worker anmelden | unerreichbar in allen drei, mit der Kopfzeile allein, dem Attribut allein und beiden |
| API mit Sitzung | **lesbar in keinem.** Anfragen sperrt erst die Kopfzeile, das Attribut allein nicht. Über eine Umleitung des eigenen Dienstes kommt trotzdem eine an, **in WebKit mit dem Sitzungs-Cookie**; die Antwort bleibt unlesbar |
| Umleitung (3xx) des eigenen Dienstes | die CSP prüft danach auf demselben Host den Pfad nicht mehr: Nachbardienst lesbar, API erreichbar. Fremde Hosts bleiben gesperrt. Caddy **muss** 3xx von Diensten sperren |
| Umleitung eines **freigegebenen fremden Hosts** zurück auf die App | erreicht Nachbardienst und API in allen drei, hier ohne Cookie. Caddy sieht das nicht; die API darf die Sitzung aus fremdem Zusammenhang nicht annehmen, jeder Dienst muss sein Token verlangen |
| Kodierte Pfade (`/plugins/a/1.0.0/..%2f..%2fandere/api/x`) und `//` | bestehen die CSP in allen drei, auch mit kodiertem Anfang (`/%70lugins/…`). Caddy **muss** sie vor der Zuordnung mit 400 abweisen; die Regel ist mit Caddy 2.10.2 belegt (Schnittstellen § 4) |
| Entzogener `connect_host` bei gleicher Fassung | gilt beim nächsten Laden, weil `no-cache` mit einem ETag über Inhalt **und** Kopfzeilen kommt |
| `'self'` als Quelle | **taugt nicht:** WebKit lädt damit nichts; Chromium und Firefox erlauben damit auch `/api/…` und `/plugins/<andere>/api/…` |
| Ausdrücklicher Pfad `<app>/plugins/<id>/<version>/` als Quelle | funktioniert in allen drei |
| Module, dynamischer Import, Schriften | nur mit `Access-Control-Allow-Origin: *` |
| Eigener Dienst aus dem Rahmen | Anfragen kommen mit `Origin: null`; ohne CORS-Antwort ist der Dienst nicht erreichbar |
| Cookies an den eigenen Dienst | trägt der Rahmen nur das Attribut, schickt WebKit das Sitzungs-Cookie bei GET mit. Caddy **muss** Cookies entfernen |
| Rahmen navigiert nach außen | verhindert erst `frame-src 'self'` der Host-Seite, nicht die Kopfzeile des Pakets |
| Rahmen navigiert zu `/plugins/<andere>/api/…` | `frame-src 'self'` erlaubt es; `Sec-Fetch-Mode: navigate` kommt in allen drei und lässt sich ablehnen |
| Abfluss über Bilder, Formulare, `fetch` | gesperrt; Ausnahme `fetch` mit `keepalive` in Firefox 141, siehe unten |
| Paketseite als eigenes Fenster statt im Rahmen | das Skript läuft, ohne Ursprung und ohne Sitzung, aber unter der Adresse des Vereins. Der Server antwortet bei `Sec-Fetch-Dest: document` mit 404; Browser ohne diese Kopfzeile zeigen die Seite, dort hält nur `sandbox` |
| Weiterleitung, bevor die erste Seite geladen ist | der Host hält das zweite Dokument für das erste. `Welcome` nennt deshalb das Plugin, und das SDK nimmt die Brücke nur unter dessen Adresse an |
| Download eines im Paket erzeugten PDF | klappt; `window.print()` ist in der Sandbox gesperrt |
| Service Worker der App | lässt `/plugins/` durch, sobald der Pfad in `NETWORK` steht (alle drei; Gegenprobe ohne Eintrag scheitert) |

**Was trotzdem hinausgeht.** Gemessen mit Chromium 140, Firefox 141 und WebKit 26.0; Zeilen mit ¹ prüft `run.sh` bei jedem Lauf, die übrigen stammen aus der Sicherheitsprüfung vom 2026-12-22.

| Weg | Chromium | Firefox | WebKit |
|---|---|---|---|
| WebRTC (Name im DNS, STUN) ¹, auch mit `webrtc 'block'` | ja | ja | ja |
| `fetch` mit `keepalive` ¹ | nein | **ja, GET und POST mit Inhalt**; Firefox 155.0.1 sperrt es, ab welcher Version, ist offen | nein |
| `preconnect` | nein (unter Playwright nicht messbar, auch die Gegenprobe verbindet nicht) | nein (ebenso) | ja ¹ |
| `dns-prefetch` (Name im DNS) | nein | ja | nein |
| Klick auf einen Link mit `target=_blank` | nein ¹ | nein ¹ | keine Anfrage ¹, aber die TLS-Verbindung |
| `ui.openExternal` (bis zu 500 Zeichen in der Adresse) | nach Bestätigung | nach Bestätigung | nach Bestätigung |

`keepalive` umgeht `connect-src` ganz, auch zu Nachbardiensten und zur API. Die API lehnt solche Anfragen ab (401), **jeder Dienst muss sein Token verlangen**.

Ohne Zutun der Person kann ein Paket außerdem in der App die Seite wechseln (`ui.navigate`) und eine Datei herunterladen, auch eine mit einem Namen wie von clubforge. Der Host kann eine
Eingabe im fremden Rahmen nicht sehen und beides deshalb nicht daran binden.

**Restrisiko:** Ein bösartiges Paket kann die Daten, die es über die Brücke bekommen darf, an einen fremden Server schicken. Es
kommt dadurch an nichts heran, was ihm nicht freigegeben ist. Die Installation muss deshalb sagen: „Was dieses Plugin lesen darf, kann es
auch weitergeben“; `connect_hosts` ist kein Beweis für das Gegenteil. Die Tests „bekannte Lücke“ schlagen an, sobald ein Browser eine schließt.

### Dialoge gegen Erschleichen

Das Plugin bestimmt, wann ein Dialog der App erscheint, und kennt seine Lage. In allen drei Browsern stimmte das zweite Enter oder der zweite Klick eines Doppelklicks zu. Jede Frage läuft deshalb
über `AskDialog` (`apps/mobile/src/plugins/ask-dialog.tsx`), auch die Bestätigung von `act.run`: Fokus auf der Überschrift, Zustimmen erst nach einer Sekunde ohne Tastendruck, Klick und blockierten Thread, gehaltene Tasten zählen nicht (`packages/plugin-host/src/guard.ts`),
Herausgeber fest über der Überschrift. Ein Nein gilt bis zum Neuladen, sonst fragte das Plugin, bis jemand nachgibt.

Holt das Plugin den Fokus bei offenem Dialog in seinen Rahmen, geht er zurück auf die Überschrift. Beim dritten Mal schließt die App den Rahmen und wertet die Frage als Nein. `inert`, `visibility` und `display`
am Rahmen halten es nicht in jedem Browser ab.

**Bleibt:** Wer länger als eine Sekunde zwischen zwei Klicks wartet, kann noch versehentlich zustimmen.

### Rahmen in der Desktop-App

Wegwerf-App mit Tauri 2.12 unter macOS, Navigationsregel wörtlich aus `apps/desktop`. **Windows ist nicht geprüft.**

- Mit der heutigen CSP blockiert schon `frame-src`. Mit passender CSP ruft WKWebView `on_navigation` auch für Rahmen auf; unsere Regel hält
  das für eine fremde Adresse und öffnete sie im System-Browser.
- Mit einer Ausnahme für `/plugins/` läuft der Rahmen: ohne Ursprung, `MessagePort` geht, `__TAURI_INTERNALS__` ist nicht sichtbar.
- Dagegen steht: `frame-src` steht fest im Bundle und müsste für alle Vereine auf `https:` öffnen, `on_navigation` unterscheidet Haupt- und
  Unterrahmen nicht, und `frame-ancestors` müsste die Herkunft der Desktop-App nennen.

Der Desktop bleibt deshalb in Version 1 beim System-Browser.

## Abweichungen vom Entwurf

| Entwurf | Hier | Grund |
|---|---|---|
| § 8 „kleine Werte zusammengefasst“ | Werte aus weniger als fünf Personen **fehlen**, auch in größeren Summen; nur ganze, abgeschlossene Zeiträume, Quoten in Zehnerstufen | aus Summen und Differenzen ließen sie sich sonst ausrechnen |
| § 8 Verlauf je Person vollständig | ohne Termine mit eingeschränkter Teilnehmerliste; ihre Anzahl wird genannt | sonst umginge die Statistik die Einschränkung |
| § 6.2 und § 8 frei kombinierbar | `stats:pseudonymous` nie zusammen mit `commitments:read` oder `act:commitment.set` | Zeitpunkt und Muster der Zusagen verbinden die beiden Kennungen. Gilt auch gegen früher erteilte Rechte |
| § 6.4 „kein Token“ ohne Identität | `access.token`: Nachweis ohne Person, nur Plugin und Ablauf, im selben Zeitfenster für alle gleich | sonst könnte jede Person mit dem Link schreiben, auch von außerhalb des Vereins |
| § 3.2 Zustimmung bei neuen Rechten | bei jeder Ausweitung | auch Lesekreise, Hosts und Identität geben mehr preis |
| § 6.1 Personen und Rollen benachrichtigen als ein Recht | `notify:roles` getrennt, auch ohne Identität | ein anonymer Kummerkasten erreichte sonst niemanden |
| § 7.2 ohne Statistik-Methode | `stats.series`, `stats.commitments` | die Trainingsstatistik hat keinen Dienst und käme sonst nicht an ihre Daten |
| `visible_to` nur Anzeige | zusätzlich `stats.visible_to`, auf dem Server durchgesetzt | sonst läse jedes Mitglied die Statistik über die Brücke |
| § 7.1 „im Manifest genannte Hosts“ ohne Feld | `connect_hosts` | |
| `visible_to` mit Gruppen | im Manifest nur Plugin-Rollen, Gruppen bei der Installation | Gruppen-IDs gibt es je Verein |
| Rechte für Bots nicht benannt | `events:write`, `news:write`, `chat:write`, `chat:mentions`, `groups:read` | |
| – | reservierte IDs `open`, `return`, `api`, `admin`, `clubforge`, `ui` | `/plugins/open` ist eine Seite der App |
| § 6.3 „dieselbe Kennung“ überall | die Statistik nennt Personen unter einer eigenen Kennung (`stats_subject`) | sonst ließe sich der Verlauf mit `members:read` benennen |
| § 8 ohne Lesezugriff auf Zusagen je Person | Recht `commitments:read`, nur für Dienste und freigegebene Gruppen | Webhooks melden nur Änderungen, nicht den Stand |
| § 8 ohne Ereignis beim Widerruf | `ConsentRevoked` | der Dienst wüsste sonst nicht, dass er löschen muss |
| § 8 „im Netz hängt nur Caddy“ | Netz `internal`, Ausgang nur über einen Proxy je Plugin zu freigegebenen Zielen (`service.egress_hosts`) | ein normales Docker-Netz lässt ins Internet und ins lokale Netz |
| – | ein Rahmen bekommt genau ein Dokument; lädt er ein zweites, schließt die Brücke | sonst erbte eine weitergeleitete Seite den Zugang |
| § 7.1 Stile „nur aus dem Paket“ | dazu `style-src 'unsafe-inline'` | gängige Bibliotheken setzen Stile am Element; Skripte bleiben streng |

Die vier Zeilen zu Kennung, Zusagen, Widerruf und Netz hat die Koordination am 2026-12-22 nach der Freigabe des Entwurfs entschieden; der Auftraggeber
hat sie nicht einzeln bestätigt, ebenso wenig `visible_to` ohne Gruppen und die Zeilen zur Statistik. Regeln im Einzelnen:
[Referenz der Plugins](../plugins/referenz/README.md).

**Eingeschränkte Teilnehmerliste:** Sehen nur Verantwortliche, wer zugesagt hat, gibt kein Weg eine Person an ein Plugin mit Manifest: weder `commitments:read` noch
`CommitmentChanged` noch `stats:pseudonymous`. Dienstkonten ohne Manifest behalten ihr Verhalten; auch dort nennt der Webhook dann nur Zahlen.

**Zurückgestellt:** eine Rückleitungsseite, um Konten bei fremden Diensten zu verknüpfen. Die ID `return` ist dafür reserviert.

## Verworfen

- **Nur beschreibende Plugins:** sicher und offline, aber Auslagen lassen sich damit nicht bauen.
- **Plugin-Code im Server:** größte Freiheit, aber fremder Code neben allen Vereinsdaten.
- **Eigener Host je Plugin statt Sandbox:** braucht DNS und Zertifikat je Plugin; ein Verein soll dafür nichts einrichten müssen.
- **Bibliothek für JSON-Schema:** kennt reguläre Ausdrücke und `$ref`, also genau das, was Fremde nicht liefern dürfen. Der eigene Prüfer
  kann nur die erlaubte Teilmenge.

## Folgen

- Die Brücke muss dauerhaft gepflegt werden; Entfallendes ist zwei Minor-Versionen vorher angekündigt.
- `/plugins/` braucht in beiden Caddyfiles eine eigene Route: ohne `X-Frame-Options`, mit CORS, ohne Cookies, mit eigener Größengrenze, ohne kodierte Pfade und ohne
  Umleitungen von Diensten.
- Ein Dienst im Container kann keine Mails versenden, der Ausgang erlaubt nur HTTPS. Benachrichtigungen laufen über clubforge.
- Der Ausgangs-Proxy prüft Ziele, nicht Inhalte. Gemessen mit `deploy/plugin.sh`: Der Dienst erreicht weder API, Postgres, PowerSync
  noch Host oder Internet direkt, nur Caddy. Dort sieht er die Schnittstelle für Dienste und, wie jeder Browser, die öffentliche Adresse.
- Neue Plugins sind eine Vertrauensentscheidung des Vereins-Admins. Rechte, Zustimmung und Abschottung begrenzen den Schaden, ersetzen sie
  aber nicht.
