# clubforge – Darstellung: Aufbau, Vereinsmarke und persönliche Einstellungen

> Status: **v0.3** · Stand: 2026-10-24 · Ergänzt [`SPEC-plattform.md`](SPEC-plattform.md) § 2 (Theme) und § 5.1 (Manifest)
>
> Entwurf: Design-Leinwand „Lemmingbau Interface“, Variante A „Startblock“ (53 Bildschirme, App und Verwaltung,
> 2026-10-22).

Drei Ebenen, sauber getrennt:

1. **clubforge (Produkt)** bestimmt den **Aufbau**: Bildschirme, Bausteine, Abstände, Rundung, Typografie-Stufen. Darin
   steht keine Vereinsfarbe und keine Vereinsschrift.
2. **Vereinsmarke** (Verwaltung › Verein › Marke) bestimmt das **Aussehen**: Logo, Farben, Schriftpaar und Farbschema.
3. **Person** bestimmt auf ihrem Gerät, **wie sie liest**: hell oder dunkel (sofern der Verein es nicht festlegt) und
   „Gut lesbar“.

Es gibt weiterhin nur eine App und ein Server-Image.

---

## 0. Entscheidungen und Grundsätze

| Thema | Entscheidung |
|---|---|
| Aufbau | Ein Aufbau für alle: Entwurf „Startblock“. Keine festen „Designs“, keine Voreinstellungen, keine Achsen für Kopf, Dichte oder Kalender-Startansicht (v0.2 § 1–3 entfallen, Entscheidung vom 2026-10-23). |
| Was der Verein festlegt | Logo, Farben (hell und dunkel), Begriffe, Module (wie bisher), **Schriftpaar** und **Farbschema** |
| Farbschema | `choice` (Standard): jede Person wählt hell, dunkel oder wie System; der Verein gibt den Start für alle vor, die nichts gewählt haben (wie System, hell oder dunkel). `dark` bzw. `light`: für alle festgelegt, die App blendet die Umschaltung aus und sagt „Vom Verein festgelegt“. |
| Was jede Person festlegt | hell/dunkel (nur bei `choice`) und „Gut lesbar“ |
| „Gut lesbar“ | immer wählbar, kein Verein kann es sperren: Atkinson Hyperlegible, Text etwa 18 % größer, mehr Kontrast, höhere Zusage-Knöpfe. Die Textgröße des Betriebssystems wirkt zusätzlich. |
| Speicherort der persönlichen Einstellungen | **Nur auf dem Gerät** (Browser bzw. Schlüsselbund), für alle Vereine auf dem Gerät gemeinsam. Der Server erfährt nichts davon. |
| Standard des Produkts | Ohne eigene Marke: clubforge-Farben (Tinte `#1b1714`, Ember `#d9540c`/`#f26a1b`), Fjalla One und Lato, Farbschema `choice`. Vereinsfarben sind nie Standard des Produkts. |
| Barrierefreiheit | Jede Kombination erfüllt WCAG 2.2 AA (`themePairs`, Vitest); „Gut lesbar“ hebt gedämpften Text auf 7:1. |
| Ein Produkt | Kein Verein bekommt eigenen Code. Schriftpaar und Farbschema sind Konfiguration (`club_config.brand`, Startwerte `CLUB_FONT`, `CLUB_SCHEME`). |

---

## 1. Aufbau „Startblock“ (Produkt)

- Seitentitel in der Titel-Schrift, Großbuchstaben über die Darstellung (`textTransform`), nicht im Text.
- Am Handy eine Kopfzeile je Reiter-Seite: Logo des Vereins, Titel, Hauptaktion, Sync-Status, Suche, Glocke.
- Flache Flächen ohne Schatten, eine Rundung von 6 px für Flächen, Knöpfe, Felder, Marken und Avatare.
- Große Zahlen in der Titel-Schrift: Uhrzeiten im Kalender, „Dein nächster Start“, Kennzahlen von Strecken.
- Hauptaktion gefüllt in der Primärfarbe, Nebenaktionen mit Rahmen, Links im Akzent.
- Gruppenfarbe als kleines Quadrat vor dem Namen; die Sportfarben des Entwurfs sind die Farben der Gruppen bzw. Termine.
- Im Dunkeln entstehen alle Flächen aus dem Dunkel-Hintergrund der Marke (`deriveDarkSurfaces`, Stufen aus dem Entwurf;
  für `#021934` genau dessen Töne). Im Hellen gelten feste helle Flächen, Kopf und Reiterleiste in der Kopffarbe.
- Kalender: Karte „Dein nächster Start“, Wochenleiste, Liste nach Tagen; Termin anlegen mit Vorlagen aus den
  **eigenen** früheren Terminen; Neuer Chat mit den Personen, mit denen man am häufigsten schreibt.
- Wochenwechsel (Entwurf „Wochenwechsel“): Die Wochenleiste lässt sich wischen (und mit Pfeilen blättern), Grenzen wie
  das Sync-Fenster (−30 Tage … +12 Monate). „Monat KW“ öffnet ein Blatt zum Springen mit Abkürzungen, „Heute“ erscheint
  nur abseits der laufenden Woche. Ein Tipp auf einen Tag scrollt die Liste dorthin statt zu filtern; Tage der Woche
  ohne Termin stehen als „Nichts geplant“ da. Am Desktop: Zeitraum als Titel mit KW, Pfeile und „Heute“ als Gruppe,
  Monatsblatt mit wählbaren Wochen, ← → und T, Wischen mit zwei Fingern.

### 1.1 Breitenstufen

Grundlage ist allein die Fensterbreite (`useWindowDimensions`), nie der Gerätetyp. Split View, Stage Manager, Foldables
und ein schmales Browserfenster wechseln die Stufe mit der Fenstergröße; Web und native Apps verhalten sich gleich.
Werte und Regeln stehen an einer Stelle (`packages/core/src/layout.ts`, Hooks in `apps/mobile/src/ui/layout.ts`).

| Stufe | Breite | Rahmen | Inhalt |
|---|---|---|---|
| Handy | unter 700 px | Reiterleiste unten, Kopfzeile mit Logo, Sync, Suche, Glocke | eine Spalte; „Termin anlegen“ schwebt über der Reiterleiste; Kalender als Liste (Monat über den Knopf im Kopf) |
| Tablet | ab 700 px | wie Handy | Chats, Gruppen und Mitglieder zweispaltig; Kalender mit Liste, Woche (Standard) und Monat; Formulare zweispaltig |
| Desktop | ab 900 px | Seitenleiste (276 px) statt Reiterleiste | wie Tablet, gemessen am Platz neben der Seitenleiste |

- **Zweispaltig** (Chats, Gruppen, Mitglieder), sobald neben der Seitenleiste mindestens 700 px bleiben (Handy quer und
  Tablet hochkant ab 700 px, Desktop ab 976 px): links die Liste (gut ein Drittel, 320–380 px), rechts die gewählte Seite.
  Die Adressen bleiben (`/chats/<id>`, `/rudel/<id>`, `/verzeichnis/<id>`), die Liste bleibt beim Wechsel stehen und
  markiert die gewählte Zeile. Ohne Auswahl steht rechts ein Hinweis. Sync-Status, Suche und Glocke stehen am Tablet nur im
  Kopf der Liste.
- **Kalender:** ab Tablet die Wochenansicht als Standard (SPEC.md F-EVT-01 AK2), Liste und Monat als weitere Ansichten.
  Monatsblatt und Legende links neben der Woche erst ab 1000 px neben der Seitenleiste, schmaler die Legende als Zeile
  über den Tagen.
- **Formulare** (Termin, Neuigkeit) ab 720 px Innenbreite in zwei Spalten: links Was und Wann bzw. Text und Anhänge,
  rechts Für wen und Zusagen bzw. Zielgruppe und Optionen; Zusammenfassung und Knöpfe darunter über die ganze Breite.
- Inhalt höchstens 960 px breit (Woche und Monat 1320 px), Lesesatz 720 px.

## 2. Vereinsseite (Verwaltung › Verein › Marke)

**F-DAR-01: Schriftpaar**

- AK1: Auswahl aus einer gebündelten Liste offener Schriften (SIL OFL), je Paar eine Schrift für Überschriften und
  Zahlen und eine für Text (`FONT_SETS` in core, Spiegel in `manifest.py`). Zum Start:
  - `fjalla-lato`: Fjalla One und Lato (Standard des Produkts),
  - `bigshoulders-barlow`: Big Shoulders und Barlow Semi Condensed (Entwurf „Startblock“).
- AK2: Weitere Paare kommen nur als allgemeine Einträge der Liste dazu. Vereinsspezifische oder kommerzielle Schriften
  kommen nie fest in App oder Image.
- AK3: Die App lädt nur den Standard vor dem Start, andere Paare bei Bedarf; bis dahin gilt der Standard.
- AK4 (später): eigene Schrift hochladen, mit Prüfung und Aufbereitung in einem isolierten Dienst wie `pdfrender`,
  Lizenzbestätigung und Zeichenprüfung (v0.2 F-DAR-01 AK2–AK4 gelten dafür weiter).

**F-DAR-02: Farbschema**

- AK1: `choice` (Standard), `dark` oder `light`.
- AK2: Bei `dark`/`light` zeigt die Seite „Darstellung“ keine Umschaltung, sondern „Vom Verein festgelegt“.
- AK3: Der Verein kann „Gut lesbar“ nicht sperren.
- AK4: Bei `choice` legt der Verein den Start fest (`scheme_default`: `system`, `dark` oder `light`, Startwert
  `CLUB_SCHEME_DEFAULT`). Wer auf dem Gerät nichts gewählt hat, folgt ihm („Wie der Verein“); eine eigene Wahl geht vor.
  Ältere Apps kennen den Start nicht und folgen dem Gerät.

**Beispiel Instanz Lemmingbau** (Konfiguration der Instanz, nicht des Produkts): Farben `#095291` (Primär), `#021934`
(Dunkel), `#76cae5` (Akzent), `#e8590c` / `#ff8a4c` (Signal), Kopf dunkel `#01101f`, Schrift `bigshoulders-barlow`,
Farbschema `dark`. Als Startwerte über `CLUB_*` (siehe `deploy/gen-env.sh`) oder in der Verwaltung.

## 3. Personenseite (Profil › Darstellung)

**F-DAR-03: Darstellung wählen**

- AK1: Vorschau oben (Beispiel-Termin), reagiert sofort.
- AK2: „Standard“ oder „Gut lesbar“.
- AK3: Hell oder dunkel: wie der Verein (Vorgabe, nur wenn sein Start nicht „wie System“ ist), hell, dunkel, wie System –
  nur bei Farbschema `choice`.
- AK4: Abschnitt „Vom Verein“ mit Logo, Farben und Schriftpaar und dem Satz, dass der Verein sie festlegt.
- AK5: Hinweis „Gilt nur auf diesem Gerät“. Kein Server-Feld, kein Eintrag im Datenschutz-Verzeichnis.

## 4. Technik

- Manifest: `theme.fonts.set` (Schriftpaar, dazu `heading`/`body` als Namen), `theme.scheme`. Unbekannte Werte fallen
  in der App auf den Standard zurück.
- core: `FONT_SETS`, `COLOR_SCHEMES`, `buildTheme` mit den Tokens `chip`, `onChip`, `faint`, `withMoreContrast` für
  „Gut lesbar“; Kontrastpaare in `themePairs`, geprüft für mehrere Marken hell, dunkel und gut lesbar.
- App: `src/display.tsx` (Gerätewerte, `useIsDark`), `src/ui/fonts.ts` (logische Familien, Laden je Paar),
  `Text`/`TextInput` im kit lösen Familie und Größe auf. Bildschirme nennen nur Tokens und logische Familien.
- Große Schrift: nativ wirkt die Textgröße des Systems, im Web die Schriftgröße des Browsers (Basis-Schriftgröße, 16 px =
  100 %, gelesen beim Start). Text in Flächen fester Größe (Reiterleiste, Zähler, Wochenleiste, Initialen) und ohnehin
  große Titel und Zahlen wachsen höchstens auf 130 % (`maxFontSizeMultiplier`, `CHROME_TEXT_MAX`), aller andere Text
  unbegrenzt. Tippflächen mindestens 44 px, auch wenn die sichtbare Marke kleiner ist (Reaktionen).

## 5. Offene Punkte

- Endgültige Schrift der Instanz Lemmingbau (Vorschlag aus dem Entwurf: Big Shoulders und Barlow Semi Condensed; Sache
  des Vereins).
- Eigene Schrift hochladen (F-DAR-01 AK4) nach dem Pilot.
- Monatsansicht im Kalender (früher Paket D4): umgesetzt nach 0.2.3, als Ansicht neben Liste und Woche (am Handy über
  den Knopf im Kopf), keine Einstellung für die Startansicht.

## 6. Änderungsprotokoll

| Version | Datum | Änderung |
|---|---|---|
| 0.1 | 2026-10-16 | Vereinsschrift, Achsen und Voreinstellungen pro Person |
| 0.2 | 2026-10-16 | Entscheidungen: Schrift der Lemminge nur in deren Marke, fünf Voreinstellungen, nur pro Gerät |
| 0.3 | 2026-10-23 | Entwurf „Startblock“ als ein Aufbau für alle; Achsen und Voreinstellungen entfallen; Schriftpaar und Farbschema (sperrbar) in der Marke; „Gut lesbar“ als einzige persönliche Lese-Einstellung neben hell/dunkel; clubforge-Farben als Standard des Produkts |
| 0.4 | 2026-10-23 | Farbschema `choice` mit Start des Vereins (F-DAR-02 AK4): „Wie der Verein“ als Vorgabe der Person |
| 0.5 | 2026-10-23 | Wochenwechsel im Kalender (Handy und Desktop); Tipp auf einen Tag scrollt statt zu filtern |
| 0.6 | 2026-10-24 | Breitenstufen (§ 1.1): Tablet ab 700 px, zweispaltig für Chats, Gruppen und Mitglieder, Woche als Standard ab Tablet, Formulare zweispaltig |
| 0.7 | 2026-10-24 | Große Schrift (§ 4): Schriftgröße des Browsers wirkt, Obergrenze für Flächen fester Größe; Tippflächen 44 px |
