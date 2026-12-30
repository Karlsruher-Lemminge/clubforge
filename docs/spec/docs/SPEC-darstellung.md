# clubforge – Darstellung: Aufbau, Vereinsmarke und persönliche Einstellungen

> Status: **v1.8** · Stand: 2026-12-29 · Ergänzt [`SPEC-plattform.md`](SPEC-plattform.md) § 2 (Theme) und § 5.1 (Manifest)
>
> Entwurf: Design-Leinwand „clubforge Interface“, Variante A „Startblock“ (53 Bildschirme, App und Verwaltung,
> 2026-10-22), nicht im Repo.

Drei Ebenen, sauber getrennt:

1. **clubforge (Produkt)** bestimmt den **Aufbau**: Bildschirme, Bausteine, Abstände, Rundung, Typografie-Stufen. Darin
   steht keine Vereinsfarbe und keine Vereinsschrift.
2. **Vereinsmarke** (Verwaltung › Verein › Marke) bestimmt das **Aussehen**: Logo, Farben, Schriftpaar und Farbschema.
3. **Person** bestimmt auf ihrem Gerät, **wie sie liest**: hell oder dunkel (sofern der Verein es nicht festlegt),
   „Gut lesbar“ (§ 3.1).

Es gibt weiterhin nur eine App und ein Server-Image.

---

## 0. Entscheidungen und Grundsätze

| Thema | Entscheidung |
|---|---|
| Aufbau | Ein Aufbau für alle: Entwurf „Startblock“. Keine Voreinstellungen und keine Achsen für Kopf, Dichte oder Kalender-Startansicht (v0.2 § 1–3 entfallen, Entscheidung vom 2026-10-23). Die zweite Ansicht „Minimalistisch“ (0.5.0 bis 0.8.9) ist entfallen: Der Standard ist seit 0.8.3 selbst ruhig, zwei Fassungen jedes Bildschirms lohnen nicht (Entscheidung vom 2026-12-26). |
| Was der Verein festlegt | Logo, Farben (hell und dunkel), Begriffe, Module (wie bisher), **Schriftpaar** und **Farbschema** |
| Farbschema | `choice` (Standard): jede Person wählt hell, dunkel oder wie System; der Verein gibt den Start für alle vor, die nichts gewählt haben (wie System, hell oder dunkel). `dark` bzw. `light`: für alle festgelegt, die App blendet die Umschaltung aus und sagt „Vom Verein festgelegt“. |
| Was jede Person festlegt | hell/dunkel (nur bei `choice`), „Gut lesbar“; die Wahl fällt beim ersten Start auf dem Gerät (F-DAR-04) |
| „Gut lesbar“ | immer wählbar, kein Verein kann es sperren: Atkinson Hyperlegible, Text etwa 18 % größer, mehr Kontrast, höhere Zusage-Knöpfe. Die Textgröße des Betriebssystems wirkt zusätzlich. |
| Speicherort der persönlichen Einstellungen | **Nur auf dem Gerät** (Browser bzw. Schlüsselbund), für alle Vereine auf dem Gerät gemeinsam. Der Server erfährt nichts davon. |
| Standard des Produkts | Ohne eigene Marke: clubforge-Farben (Tinte `#1b1714`, Ember `#d9540c`/`#f26a1b`), Fjalla One und Lato, Farbschema `choice`. Vereinsfarben sind nie Standard des Produkts. |
| Barrierefreiheit | Jede Kombination erfüllt WCAG 2.2 AA (`themePairs`, Vitest); „Gut lesbar“ hebt gedämpften Text auf 7:1. |
| Ein Produkt | Kein Verein bekommt eigenen Code. Schriftpaar und Farbschema sind Konfiguration (`club_config.brand`, Startwerte `CLUB_FONT`, `CLUB_SCHEME`). |

---

## 1. Aufbau „Startblock“ (Produkt)

- Seitentitel in der Titel-Schrift, in normaler Groß- und Kleinschreibung.
- Am Handy eine Kopfzeile je Reiter-Seite: Logo des Vereins, Titel, Hauptaktion, Sync-Status, Suche, Glocke.
  Unterseiten haben eine helle Zeile mit Zurück und Titel, ohne Suche und Glocke.
- Flache Flächen ohne Schatten, eine Rundung von 6 px für Flächen, Knöpfe, Felder, Marken und Avatare.
- Große Zahlen in der Titel-Schrift: Uhrzeiten im Kalender, „Dein nächster Start“, Kennzahlen von Strecken.
- Hauptaktion gefüllt in der Primärfarbe, Nebenaktionen mit Rahmen, Links im Akzent.
- Gruppenfarbe als kleines Quadrat vor dem Namen; die Sportfarben des Entwurfs sind die Farben der Gruppen bzw. Termine.
- Im Dunkeln entstehen alle Flächen aus dem Dunkel-Hintergrund der Marke (`deriveDarkSurfaces`, Stufen aus dem Entwurf;
  für `#021934` genau dessen Töne). Im Hellen gelten feste helle Flächen, Kopf und Reiterleiste in der Kopffarbe.
- Kalender: Karte „Dein nächster Start“, Wochenleiste, Liste nach Tagen; Termin anlegen mit Vorlagen aus den
  **eigenen** früheren Terminen; Neuer Chat mit den Personen, mit denen man am häufigsten schreibt.
- Wochenwechsel (Entwurf „Wochenwechsel“): Die Wochenleiste lässt sich wischen (und mit Pfeilen blättern), Grenzen wie
  das Sync-Fenster (−30 Tage … +12 Monate). Am Handy steht der Monat mit der KW als Seitentitel, der Pfeil daneben öffnet die
  Monatsansicht (§ 1.2), in der Liste ab Tablet öffnet „Monat KW“ ein Blatt zum Springen mit Abkürzungen; „Heute“
  erscheint nur abseits der laufenden Woche. Ein Tipp auf einen Tag scrollt die Liste dorthin statt zu filtern. Tage ohne
  Eintrag entfallen, nur ein angetippter leerer Tag steht als „Nichts geplant“ da. Woche am Desktop: Zeitraum als
  Seitentitel mit KW, Pfeile und „Heute“ als Gruppe, Monatsblatt mit wählbaren Wochen über den Pfeil neben dem Titel, ← → und T, Wischen
  mit zwei Fingern.
- Feiertage (Bundesland in der Vereinseinstellung `calendar`, Standard: keine) stehen gedämpft hinter der Tagesüberschrift, in der Woche
  unter dem Tag, im breiten Monat in der Zelle; der Monat am Handy umrandet den Tag. In der ungefilterten Liste steht ein Feiertag ohne Termin
  als eigene Zeile, aber nur zwischen dem ersten und letzten Eintrag. Regeln und Sonderfälle: [Feiertage](../../betrieb/feiertage.md).
- Zeile eines Termins: Beginn, Titel, eine Zeile mit Gruppe und Zusagen, rechts die eigene Antwort in Worten; ohne Antwort
  „Antworten“, solange es noch geht. Vorschauen anderer Gruppen stehen nach der Uhrzeit dazwischen. Der Hinweis zu den
  Gruppen und der Schalter für Vorschauen stehen in jeder Ansicht unter den Terminen, nie darüber.
- Chats: Ungelesenes als eigener Abschnitt über den gelesenen; was man gerade gelesen hat, behält bis zum nächsten Öffnen
  der Liste seinen Platz. Zweispaltig steht rechts die zuletzt gelesene Unterhaltung. Sie gilt erst als gelesen, wenn man
  sie anfasst (Tipp, Fokus), nicht durch das Öffnen der Chats. Gesucht wird über die Lupe im Kopf.
- „Heute“ und Neuigkeiten, Verzeichnis und Protokoll gliedern sich gleich: eine Überschrift je Tag bzw. Buchstabe, darunter Zeilen ohne
  eigene Fläche. Lange Mitgliederlisten haben am Rand eine Leiste mit den Anfangsbuchstaben.
- Gruppen: zwei Reiter „Meine“ und „Entdecken“ mit Anzahl; wer in keiner Gruppe ist, beginnt bei „Entdecken“.
  Die Zeile sagt, worum es geht, wie groß die Gruppe ist und wann sie sich trifft; was es Neues gibt, steht in den Chats.
- Neuigkeit schreiben: zuerst die Zielgruppe mit der Zahl der Personen, dann Titel und Text mit Formatleiste; Kommentare und Anheften
  zugeklappt, „Veröffentlichen“ im festen Fuß. Profil bearbeiten: je Feld eine Zeile mit Wert und Freigabe, die aufklappt.
- Suche vor dem Tippen: zuletzt Gesuchtes (nur auf diesem Gerät, löschbar) und drei Schnellzugriffe (Termine dieser Woche, Erwähnungen, Dateien);
  Filter erst mit Treffern.

### 1.1 Breitenstufen

Grundlage ist allein die Fensterbreite (`useWindowDimensions`), nie der Gerätetyp. Split View, Stage Manager, Foldables
und ein schmales Browserfenster wechseln die Stufe mit der Fenstergröße; Web und native Apps verhalten sich gleich.
Werte und Regeln stehen an einer Stelle (`packages/core/src/layout.ts`, Hooks in `apps/mobile/src/ui/layout.ts`).

| Stufe | Breite | Rahmen | Inhalt |
|---|---|---|---|
| Handy | unter 700 px | Reiterleiste unten (Heute, Kalender, Chats, Verein, Ich), Kopfzeile mit Logo, Sync, Suche, Glocke | eine Spalte; im Kalender legt „+“ im Kopf an; Kalender als Liste, der Pfeil neben dem Titel öffnet den Monat, der auf eine Woche zuklappt |
| Tablet | ab 700 px | wie Handy | Chats, Gruppen und Mitglieder zweispaltig; Kalender mit Liste, Woche (Standard) und Monat; Formulare zweispaltig |
| Desktop | ab 900 px | Seitenleiste (276 px) statt Reiterleiste | wie Tablet, gemessen am Platz neben der Seitenleiste |

- **Zweispaltig** (Chats, Gruppen, Mitglieder, Kalender in der Ansicht „Liste“), sobald neben der Seitenleiste mindestens 700 px bleiben (Handy quer und
  Tablet hochkant ab 700 px, Desktop ab 976 px): links die Liste (gut ein Drittel, 320–380 px), rechts die gewählte Seite.
  Im Kalender ist die Liste breiter: Der Termin rechts nimmt 40 % ein (370–520 px); Woche und Monat bleiben ganzbreit,
  ebenso Anlegen und Bearbeiten.
  Die Adressen bleiben (`/chats/<id>`, `/groups/<id>`, `/members/<id>`, `/events/<id>`), die Liste bleibt beim Wechsel stehen und
  markiert die gewählte Zeile. Der Kanal einer Gruppe zeigt unter `/chats/<id>` die Gruppenseite mit ihren Reitern, links bleiben die Chats. Ohne Auswahl steht rechts, was in dieser Sitzung zuletzt offen war, sonst ein Hinweis. Sync-Status, Suche und Glocke stehen am Tablet nur im
  Kopf der Liste.
- **Schnellsuche** am Rechner (Web und Desktop-App): ⌘K am Mac, sonst Strg+K, öffnet sie über der Seite; ab 900 px steht dazu
  ein Knopf mit dem Kürzel im Kopf der Reiter-Seiten, in der Liste einer zweispaltigen Seite nur das Symbol. Sie findet Seiten,
  Personen, Gruppen, Termine, Apps, Nachrichten und Neuigkeiten, für Vereins-Admins auch die Verwaltung, offline vom Gerät.
- **Kalender:** ab Tablet die Wochenansicht als Standard (SPEC.md F-EVT-01 AK2), Liste und Monat als weitere Ansichten.
  Die Woche nutzt die ganze Breite und zeigt die nächste Woche gleich darunter; Monatsblatt, Legende und Tastenhinweis
  klappen über den Pfeil neben dem Titel auf.
- **Kalender ohne fremde Blöcke:** Nächster Start, Neuigkeiten, offene Umfragen und Integrationen stehen auf „Heute“
  (SPEC.md F-HOME); im Kalender bleibt unter den Tagen der Hinweis zu den Gruppen. „Heute“ und „Verein“ sind
  einspaltig, höchstens 720 px breit; ab 1200 px Fensterbreite hat „Heute“ zwei Spalten.
- **Formulare** (Termin, Neuigkeit) ab 720 px Innenbreite in zwei Spalten: links Titel, Wann, Wo und Für wen bzw. Text
  und Anhänge, rechts das Optionale (§ 1.3) bzw. Zielgruppe und Optionen; beim Termin Zusammenfassung und Knöpfe im
  festen Fuß, bei der Neuigkeit darunter über die ganze Breite.
- Inhalt höchstens 960 px breit (Woche und Monat 1320 px), Lesesatz 720 px.

### 1.2 Monat

- **Handy:** Der Pfeil neben dem Seitentitel („Dezember“) öffnet den Monat und führt zurück zur Liste; ein einmaliger Hinweis sagt das.
  Der Monat hat die gezeigte Woche der Liste im Blick, darüber steht der Filter. Er zeigt
  kompakte Tage (44 px hoch, Punkte in den Gruppenfarben), darunter die Woche des gewählten Tages wie in der Liste, der
  Tag hervorgehoben. Ein Tipp auf einen Tag klappt den Monat auf dessen Woche zu (mit KW, die Pfeile blättern
  Wochen); der Griff unter dem Raster klappt wieder auf, dann blättern die Pfeile Monate. Ein anderer Monat wählt seinen
  ersten Tag mit Terminen.
- **Ab Tablet:** links die Kalenderwochen, im Tag bis zu drei Titel. Ein Klick in den Tag und die KW öffnen die Woche mit
  diesem Tag, der dort hervorgehoben ist; dort steht jeder Termin als Knopf. Die Titel sind kein eigenes Ziel, weil
  Tippflächen 44 px hoch sind (NF-A11Y-01). Eine Tagesliste unter dem Raster gibt es hier nicht. Der Filter „Alle | Meine | Ohne Antwort“
  steht in Woche und Monat in der Zeile der Pfeile.

### 1.3 Termin anlegen und bearbeiten

- **Eine Seite, Zeilen mit Wert:** oben Titel und die Vorlagen aus eigenen früheren Terminen als Leiste kompakter
  Kacheln, darunter die Zeilen Wann, Wo, Für wen, Verantwortlich und Gäste, dann unter „Mehr“ Wiederholung, Zusagen
  (Plätze, Warteliste, Frist), Beschreibung und Weitere („Vielleicht“, Teilnehmerliste, Mindestzahl). Jede Zeile
  zeigt ihren aktuellen Wert und klappt beim Antippen auf. Offen ist „Wann“ und, was zum Anlegen fehlt (Ort leer, keine
  Gruppe gewählt); die Vorgaben des Vereins gelten ohne Öffnen.
- **Tag und Zeit:** Tag (14 Tage) als Schnellwahl, das Datumsfeld erscheint über „Anderer Tag“, der letzte Tag über „Anderer
  Endtag“ (oder wenn der Wert es verlangt, etwa ein mehrtägiger Termin). Beginn und Ende sind Felder; darunter stehen beim
  Anlegen „Übliche Zeiten“ des Vereins als Zeitspanne („19:30–20:30“), ein Tipp setzt beide. Plätze als „ohne Grenze“, 8, 12, 16, 20 und „Andere Zahl“; die
  Warteliste nur mit Grenze. Wiederholung zuerst „Einmalig, Wöchentlich, Täglich“, die übrigen über „Mehr …“.
- **Gäste:** ein Zähler von 0 bis 10 je Zusage, 0 heißt keine.
- **Ganztägig:** ein Schalter unter dem Tag; statt Beginn und Dauer steht dann „Letzter Tag“. Ein einzelner Termin folgt darin seiner Serie.
- **Vorlage:** ersetzt ein ausgefülltes Formular erst nach Rückfrage; ein gewählter Tag bleibt.
- **Serie:** Auf der Seite mit der Wahl „Nur dieser …“ stehen darunter „Serie beenden“ und „Serie löschen“ (F-EVT-05 AK6), beide mit Rückfrage.
- **Bearbeiten wie Anlegen:** Ein einmaliger Termin hat dieselbe Seite ohne Wiederholung, darunter „Absagen“ (zugeklappt)
  und „Löschen“. Wird beim Speichern nur ein Teil übernommen, sagt das die Meldung am Knopf; die Eingaben bleiben, und ein
  zweites „Speichern“ schickt den Rest. „Nur dieser Termin“ einer Serie zeigt, was je Termin abweichen darf (F-EVT-04 AK1): Ort,
  Verantwortliche, Gäste, Plätze, Beschreibung. Jede Zeile sagt „wie in der Serie“ oder „abweichend von der Serie“; dann führt
  „Wieder wie in der Serie“ zurück. Hat die Serie ein Limit, kann ein einzelner Termin eine andere Zahl haben, aber nicht
  „ohne Grenze“.
- **Fester Fuß:** Zusammenfassung (oder der Grund, warum noch nicht angelegt werden kann) und „Anlegen“ bleiben beim
  Scrollen stehen; gesperrt ist „Anlegen“ grau, auch im Standard.

### 1.4 Bedienelemente

Jede Art von Bedienung hat ihre eigene Form, in allen Ansichten dieselbe (`apps/mobile/src/ui/kit.tsx`, Farben in `core/theme.ts`):

- **Aktion** (`Button`): die wichtigste gefüllt in der Vereinsfarbe, weitere in deren heller Tönung. Gesperrt grau, der Grund steht dabei.
- **Auswahl** (`Segmented`): eine Schiene, das Gewählte hebt sich hell ab. Mehrere zugleich: runde Marken mit Haken (`Chip`).
- **Antwort** (`AnswerBar`): ein Feld mit drei Teilen; die Farbe steht für die Antwort und ist in jedem Verein gleich.
- **An/Aus** (`Switch`, `SwitchRow`): an ist grün, nie die Vereinsfarbe.
- Die Vereinsfarbe tragen nur Aktionen, der aktive Reiter und „hier fehlt etwas“; Symbole und Verweise stehen in Textfarbe.
- **Gruppenfarben:** Liegen die Farben zweier Gruppen zu nah beieinander, zeigt die App abgeleitete Töne (`groupTones`). Die gespeicherte Farbe
  bleibt; gerechnet wird aus den Gruppen auf dem Gerät, bei privaten Gruppen kann ein Ton deshalb je Person abweichen.
- **Silbentrennung** im Web, in der Desktop-App und auf Android; iOS bietet React Native keine an.

## 2. Vereinsseite (Verwaltung › Verein › Marke)

**F-DAR-01: Schriftpaar**

- AK1: Auswahl aus einer gebündelten Liste offener Schriften (SIL OFL), je Paar eine Schrift für Überschriften und
  Zahlen und eine für Text (`FONT_SETS` in core, Spiegel in `manifest.py`). Zum Start:
  - `fjalla-lato`: Fjalla One und Lato (Standard des Produkts),
  - `bigshoulders-barlow`: Big Shoulders und Barlow Semi Condensed (Entwurf „Startblock“).
- AK2: Weitere Paare kommen nur als allgemeine Einträge der Liste dazu. Vereinsspezifische oder kommerzielle Schriften
  kommen nie fest in App oder Image.
- AK3: Die App lädt nur den Standard vor dem Start, andere Paare bei Bedarf; bis dahin gilt der Standard.
- AK5: Schrift der Instanz. Eine Schrift, die der Verein selbst lizenziert hat (Hausschrift), legt der Betrieb auf dessen Server ab
  (`deploy/branding/fonts`, von Git ignoriert) und nennt sie in `CLUB_CUSTOM_FONT_*`: Name, je Schnitt (Titel, Text,
  Fett) eine Datei als woff2 (Web, Desktop) und ttf (iOS, Android), Größenfaktoren. Erst dann bietet die Verwaltung das
  Paar `custom` an (sonst lehnt `config.set` es ab), und das Manifest nennt die Dateien (`theme.custom_font`, nur vom
  Host der API, unter dem sha256 des Inhalts, unveränderlich). Die App lädt sie zur Laufzeit; fehlen die Dateien oder
  scheitert das Laden, gilt das Standardpaar, ebenso in älteren Apps. Die Seiten des Servers (Datenschutz,
  Kontolöschung) nutzen sie mit; Mails bleiben bei Lato, die Anmeldeseite bekommt sie über `BRAND_FONT`.
- AK4 (später): eigene Schrift hochladen, mit Prüfung und Aufbereitung in einem isolierten Dienst wie `pdfrender`,
  Lizenzbestätigung und Zeichenprüfung (v0.2 F-DAR-01 AK2–AK4 gelten dafür weiter).

**F-DAR-02: Farbschema**

- AK1: `choice` (Standard), `dark` oder `light`.
- AK2: Bei `dark`/`light` zeigt die Seite „Darstellung“ keine Umschaltung, sondern „Vom Verein festgelegt“.
- AK3: Der Verein kann „Gut lesbar“ nicht sperren.
- AK4: Bei `choice` legt der Verein den Start fest (`scheme_default`: `system`, `dark` oder `light`, Startwert
  `CLUB_SCHEME_DEFAULT`). Wer auf dem Gerät nichts gewählt hat, folgt ihm („Wie der Verein“); eine eigene Wahl geht vor.
  Ältere Apps kennen den Start nicht und folgen dem Gerät.

**Beispiel-Instanz** (Konfiguration der Instanz, nicht des Produkts): Farben `#095291` (Primär), `#021934`
(Dunkel), `#76cae5` (Akzent), `#e8590c` / `#ff8a4c` (Signal), Kopf dunkel `#01101f`, Schrift `custom` (Hausschrift,
ohne Dateien `bigshoulders-barlow`), Farbschema `choice` mit Start `dark`. Als Startwerte über `CLUB_*` (siehe `deploy/gen-env.sh`) oder in der Verwaltung. Die Hausschrift lizenziert der
Verein selbst; ihre Dateien liegen nur auf dessen Server, nie im Repo oder im gemeinsamen Image, und gelten über AK5.

## 3. Personenseite (Ich › Darstellung)

**F-DAR-03: Darstellung wählen**

- AK1: Vorschau oben (Beispiel-Termin), reagiert sofort.
- AK2: „Standard“ oder „Gut lesbar“.
- AK3: Hell oder dunkel: wie der Verein (Vorgabe, nur wenn sein Start nicht „wie System“ ist), hell, dunkel, wie System –
  nur bei Farbschema `choice`.
- AK4: Abschnitt „Vom Verein“ mit Logo, Farben und Schriftpaar und dem Satz, dass der Verein sie festlegt.
- AK5: Hinweis „Gilt nur auf diesem Gerät“. Kein Server-Feld, kein Eintrag im Datenschutz-Verzeichnis.

### 3.1 Wahl beim ersten Start

**F-DAR-04: Darstellung wählen**

- AK1: Erster Start: Ist auf dem Gerät keine Darstellung gespeichert, steht nach der Anmeldung und vor der App einmal die
  Wahl zwischen „Standard“ und „Gut lesbar“, beide mit einem Beispiel in ihrer Darstellung. „Standard“ ist vorgewählt;
  „Weiter“ speichert die Wahl (auch „Standard“). Geräte mit gespeicherter Darstellung fragt die App nicht. Unabhängig vom
  Onboarding (das gilt je Person, die Wahl je Gerät).
- AK2: Geräte, auf denen „Minimalistisch“ gewählt war (bis 0.8.9), zeigen den Standard ohne erneute Frage; „Gut lesbar“ und
  hell/dunkel bleiben, wie sie waren.
- AK3: In der Teilnehmerliste trägt nur eine Marke, wer nicht einfach dabei ist (Vielleicht, Warteliste).
- AK4: Im Browser erscheint der Fokusring nur bei Bedienung mit der Tastatur, nicht nach einem Mausklick.
  In Behältern, die bis zum Rand aus Knöpfen bestehen, liegt er innen (`ringInside`), damit er nicht abgeschnitten wird.

## 4. Technik

- Manifest: `theme.fonts.set` (Schriftpaar, dazu `heading`/`body` als Namen), `theme.scheme`. Unbekannte Werte fallen
  in der App auf den Standard zurück.
- core: `FONT_SETS`, `COLOR_SCHEMES`, `buildTheme` mit den Tokens `chip`, `onChip`, `faint`, `withMoreContrast` für
  „Gut lesbar“; Kontrastpaare in `themePairs`, geprüft für mehrere Marken hell, dunkel und gut lesbar.
- App: `src/display.tsx` (Gerätewerte, `useIsDark`, `DisplayPreview` für Beispiele ohne Wahl),
  `src/ui/display-choice.tsx` (Wahl beim ersten Start), `src/ui/fonts.ts` (logische Familien, Laden je Paar),
  `Text`/`TextInput` im kit lösen Familie und Größe auf. Bildschirme nennen nur Tokens und logische Familien.
- Große Schrift: nativ wirkt die Textgröße des Systems, im Web die Schriftgröße des Browsers (Basis-Schriftgröße, 16 px =
  100 %, gelesen beim Start). Text in Flächen fester Größe (Reiterleiste, Zähler, Wochenleiste, Initialen) und ohnehin
  große Titel und Zahlen wachsen höchstens auf 130 % (`maxFontSizeMultiplier`, `CHROME_TEXT_MAX`), aller andere Text
  unbegrenzt. Tippflächen mindestens 44 px, auch wenn die sichtbare Marke kleiner ist (Reaktionen).

## 5. Offene Punkte

- Endgültige Schrift der Beispiel-Instanz (Vorschlag aus dem Entwurf: Big Shoulders und Barlow Semi Condensed; Sache
  des Vereins).
- Eigene Schrift hochladen (F-DAR-01 AK4) nach dem Pilot.
- Monatsansicht im Kalender (früher Paket D4): umgesetzt nach 0.2.3, als Ansicht neben Liste und Woche, keine Einstellung
  für die Startansicht; nach 0.5.1 am Handy „Kalender“ mit Zuklappen auf die Woche (§ 1.2).

## 6. Änderungsprotokoll

| Version | Datum | Änderung |
|---|---|---|
| 0.1 | 2026-10-16 | Vereinsschrift, Achsen und Voreinstellungen pro Person |
| 0.2 | 2026-10-16 | Entscheidungen: Schrift des Vereins nur in dessen Marke, fünf Voreinstellungen, nur pro Gerät |
| 0.3 | 2026-10-23 | Entwurf „Startblock“ als ein Aufbau für alle; Achsen und Voreinstellungen entfallen; Schriftpaar und Farbschema (sperrbar) in der Marke; „Gut lesbar“ als einzige persönliche Lese-Einstellung neben hell/dunkel; clubforge-Farben als Standard des Produkts |
| 0.4 | 2026-10-23 | Farbschema `choice` mit Start des Vereins (F-DAR-02 AK4): „Wie der Verein“ als Vorgabe der Person |
| 0.5 | 2026-10-23 | Wochenwechsel im Kalender (Handy und Desktop); Tipp auf einen Tag scrollt statt zu filtern |
| 0.6 | 2026-10-24 | Breitenstufen (§ 1.1): Tablet ab 700 px, zweispaltig für Chats, Gruppen und Mitglieder, Woche als Standard ab Tablet, Formulare zweispaltig |
| 0.7 | 2026-10-24 | Große Schrift (§ 4): Schriftgröße des Browsers wirkt, Obergrenze für Flächen fester Größe; Tippflächen 44 px |
| 0.8 | 2026-10-26 | Ansicht „Ruhig“ als einzige Alternative zum Aufbau „Startblock“ (§ 3.1, F-DAR-04), Farbe kräftig; Wahl der Darstellung beim ersten Start auf dem Gerät, „Standard“ bleibt Vorgabe |
| 0.9 | 2026-10-26 | „Ruhig“ für alle Bildschirme (F-DAR-04 AK5); vierte Wahl „Ruhig und gut lesbar“ |
| 1.0 | 2026-10-26 | „Ruhig“ heißt „Minimalistisch“ und ist weiter reduziert (F-DAR-04 AK6 bis AK9): Vereinsfarbe nur für die Hauptaktion, Neuigkeiten und Glocke als Listen, ruhigere Chats, Kalender zuerst |
| 1.1 | 2026-10-26 | Monat (§ 1.2): am Handy „Liste \| Kalender“, Monat klappt auf die Woche zu, runder „Termin anlegen“; ab Tablet KW-Spalte, Tag und KW öffnen die Woche; in Woche und Monat steht der Kalender oben |
| 1.2 | 2026-10-26 | Termin anlegen (§ 1.3): eine Seite mit Zeilen und Werten, Schnellwahl statt doppelter Felder, Optionales zugeklappt, fester Fuß mit „Anlegen“ |
| 1.3 | 2026-12-22 | Startseite „Heute“, Reiter „Verein“, Kalender ohne fremde Blöcke, Filter „Ohne Antwort“ (SPEC.md F-HOME) |
| 1.4 | 2026-12-26 | Unterseiten mit heller Kopfzeile, Listen nach Tag und Buchstabe, Gruppen in zwei Reitern, Neuigkeit mit Zielgruppe zuerst, Suche vor dem Tippen |
| 1.5 | 2026-12-26 | Ansicht „Minimalistisch“ entfällt (§ 3.1), „Gut lesbar“ bleibt |
| 1.6 | 2026-12-29 | Termin bearbeiten auf einer Seite wie das Anlegen, Gäste als Zähler, Verantwortliche und Gäste nicht mehr unter „Mehr“ (§ 1.3) |
| 1.7 | 2026-12-29 | Ganztägig, Rückfrage vor der Vorlage, Serie beenden (§ 1.3); „Ich“: Gruppen als eine Zeile, „Dein Verein“ und „Auf diesem Gerät“ als eigene Abschnitte; Gruppen unter „Verein“ sortiert |
| 1.8 | 2026-12-29 | Termin anlegen: „Übliche Zeiten“ mit Überschrift, als Zeitspanne statt Beginn und Dauer (§ 1.3) |
