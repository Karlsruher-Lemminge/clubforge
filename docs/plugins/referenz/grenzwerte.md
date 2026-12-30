# Grenzwerte

Was darüber liegt, lehnt clubforge ab; den Code nennen die [Fehlercodes](fehlercodes.md). KiB zählt in 1024er-Schritten, KB und MB in 1000er-Schritten.

„Je Person“ gilt nicht für Vereins-Admins und für Personen, die über eine Rolle des Plugins schreiben. Für sie zählen nur die Grenzen je Plugin, eine einzige Person mit Rolle kann eine Sammlung mit `sync: true` also
füllen; danach legt dort niemand mehr etwas an. Große Bestände gehören in Sammlungen mit `sync: false`.

<!-- erzeugt: grenzen -->
### Paket und Manifest

| Was | Grenze |
| --- | --- |
| Manifest | 256 KiB |
| ZIP | 12 MB |
| ZIP entpackt | 10 MiB |
| Dateien im ZIP | 500 |
| Einträge im ZIP mit Ordnern | 1.000 |
| Länge eines Pfads im ZIP | 200 Zeichen |
| Wert einer Einstellung | 4.000 Zeichen |

### Schema einer Sammlung

| Was | Grenze |
| --- | --- |
| Schema als JSON | 16 KiB |
| Ebenen aus Objekten und Listen | 5 |
| Felder über alle Ebenen | 100 |
| Werte in `enum` | 200 |
| Länge eines Textes, auch ohne `maxLength` | 10.000 Zeichen |
| Einträge einer Liste, auch ohne `maxItems` | 500 |
| Betrag einer Zahl | 2^53 − 1 |
| Gemeldete Fehler je Datensatz | 20 |

### Datensätze mit `sync: false`

| Was | Grenze |
| --- | --- |
| Ein Datensatz | 64 KiB |
| Datensätze je Plugin | 50.000 |
| Daten je Plugin | 100 MB |
| Datensätze je Person | 500 |
| Daten je Person | 25 MB |
| Alle Seiten ohne Zustimmung zusammen | 25.000 Datensätze, 50 MB |

### Dateien an Datensätzen

| Was | Grenze |
| --- | --- |
| Eine Datei | 20 MB, Bilder 10 MB; das Manifest kann weniger verlangen (`max_mb`) |
| Dateien je Datensatz | 20 |
| Dateien je Plugin | 5 GB |
| Dateien je Person in einem Plugin | 1250 MB |
| Hochgeladen, aber noch an keinem Datensatz | 1 Tag |

### Datensätze mit `sync: true` und Karten (`/ext`), gemeinsam

| Was | Grenze |
| --- | --- |
| Ein Datensatz | 16 KiB |
| Datensätze je Plugin | 5.000 |
| Daten je Plugin | 2 MB |
| Datensätze an derselben Stelle | 50 |
| Datensätze je Person | 500 |
| Daten je Person | 500 KB |
| Alle Seiten ohne Zustimmung zusammen | 2.500 Datensätze, 1 MB |
| Gelöschtes zählt noch mit | 30 Tage |

### Zugänge

| Was | Grenze |
| --- | --- |
| Plugin-Token (`identity.token`) | 5 Minuten |
| Zugang ohne Person (`access.token`) | 1 Stunde bis 2 Stunden |
| Token des Dienstes (`cfi_…`) | 365 Tage |
| Altes Token nach einem Wechsel | 1 Tag |
| Erinnerung vor dem Ablauf | 30 Tage |

### Dienst

| Was | Grenze |
| --- | --- |
| Anfragen je Token | 120 je Minute (Vorgabe) |
| Benachrichtigungen | 6 je Stunde, davon an den Verein 2 am Tag |
| Benachrichtigungen an einzelne Personen | 30 Personen je Stunde, 20 je Anfrage |
| Benachrichtigungen an eine Rolle | 6 je Stunde und Rolle |
| Nachrichten in Kanälen | 30 je Kanal und Stunde, 300 am Tag |
| Zeitraum bei `GET /events` | 400 Tage |
| Termine je Seite in der Brücke | 500 |
| Zeitraum bei `stats.series` | 36 Monate |
| Antworten je Seite bei `stats.commitments` | 2.000 |
| Knopfdrücke je Person und Karte | 10 je Minute |

### Benachrichtigungen von einer Seite

| Was | Grenze |
| --- | --- |
| Je Person, die die Seite benutzt | 5 je Stunde, 10 am Tag |
| Was eine Person von einem Plugin bekommt, Seite und Dienst je für sich | 10 am Tag, weitere entfallen still |
| Davon ausgelöst von derselben anderen Person | 5 am Tag, weitere entfallen still |

### Webhooks

| Was | Grenze |
| --- | --- |
| Zeit für eine Zustellung, alles zusammen | 15 Sekunden |
| Versuche | 7 |
| Abstände der Versuche | 1 Minute, 5 Minuten, 30 Minuten, 2 Stunden, 6 Stunden, 12 Stunden |
| Versuche bei `MemberAnonymized` und `ConsentRevoked` | 13, die späteren täglich |
| Fehlversuche in Folge bis zum Abschalten | 20 |
| Gelesene Antwort | 4 KiB |

### Brücke

| Was | Grenze |
| --- | --- |
| Aufrufe zugleich | 16 |
| Aufrufe | 100 in 10 Sekunden |
| Größe einer Nachricht | 256.000 Zeichen |
| Verschachtelung einer Nachricht | 16 Ebenen |
| Werte in einer Nachricht | 20.000 |
| Wartezeit auf ein Token | 15 Sekunden |
| Wartezeit auf eine Antwort im Dialog | 10 Minuten |
<!-- Ende erzeugt -->

- **„An derselben Stelle“** meint denselben Besitzer: Am selben Termin, an derselben Gruppe, an derselben Person oder am Verein liegen höchstens 50, alle Sammlungen mit `sync: true` und alle Karten des Plugins **zusammengezählt**, nicht 50 je Sammlung. Eine vereinsweite Liste mit `sync: true` ist also bei 50 Einträgen voll.
- **„Gelöschtes zählt noch mit“** betrifft nur Datensätze mit `sync: true`, die Mitglieder gelöscht haben: Sie belegen 30 Tage lang weiter Platz je Plugin und je Person, an ihrem Besitzer aber nicht mehr. Bei `sync: false` ist der Platz sofort frei.

### Dokumente

| Was | Grenze |
|---|---|
| Dokumente je Plugin | 200 |
| Größe von `content` als JSON | 300.000 Bytes |

### Zusagen und Anwesenheit

| Was | Grenze |
|---|---|
| Zeitraum je Anfrage | 62 Tage |
| Einträge je Antwort | 500 |

### Eigene Termine des Dienstes

| Was | Grenze |
|---|---|
| Schreiben | 60 in einer Minute |
| Neue Termine | 200 am Tag |
| Künftige Termine | 500 |

Was ein Dienst darüber hinaus beachten muss, steht unter [Eigene Termine pflegen](../../api/integration.md#eigene-termine-pflegen).

Grenzen einzelner Felder stehen beim [Manifest](manifest.md), bei den Methoden der [Brücke](bruecke.md) und bei den [Bausteinen](stellen-und-bloecke.md#anzeige-bausteine-des-dienstes).
