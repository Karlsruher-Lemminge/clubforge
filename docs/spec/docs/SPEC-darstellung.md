# clubforge – Darstellung: Vereinsmarke, Vereinsschrift und persönliche Einstellungen

> Status: **Entwurf v0.2** · Stand: 2026-10-16 · Ergänzt [`SPEC-plattform.md`](SPEC-plattform.md) § 2 (Theme) und
> § 5.1 (Manifest)
>
> Entwürfe: Design-Leinwand „clubforge Designvarianten“ (vier Kalender-Varianten und der Bildschirm „Darstellung“)

Der Verein bestimmt, **wie seine App aussieht**: Logo, Farben, Begriffe und neu eine eigene Schrift. Jede Person bestimmt,
**wie sie die App liest**: Aufbau, Schrift, Textgröße, Dichte, Kontrast sowie hell oder dunkel. Beides greift ineinander,
ohne dass es mehr als eine App oder ein Server-Image gibt.

---

## 0. Entscheidungen und Grundsätze

| Thema | Entscheidung |
|---|---|
| Was der Verein festlegt | Logo, Farben, Begriffe, Module (wie bisher), **Vereinsschrift** (neu) und die **Standard-Darstellung** für neue Geräte |
| Was jede Person festlegt | Voreinstellung bzw. Aufbau, Schrift, Textgröße, Dichte, Kontrast, hell/dunkel, erste Kalenderansicht, weniger Bewegung |
| Was niemand ändert | Vereinsfarben und Logo erscheinen in jeder Darstellung. Eine Person kann sie nicht ersetzen, nur der Kontrastmodus darf sie für die Lesbarkeit abdunkeln oder aufhellen. |
| Speicherort der persönlichen Einstellungen | **Nur auf dem Gerät**, je Verein. Der Server erfährt nichts davon; kontoweites Synchronisieren ist nicht vorgesehen. |
| Varianten | **Keine festen „Designs“**, sondern wenige Bausteine (Achsen, § 2) und daraus gebündelte **Voreinstellungen** (§ 3). Echte eigene Bildschirm-Aufbauten gibt es nur, wo der Inhalt es verlangt (§ 2.1). |
| Barrierefreiheit | Jede Kombination muss WCAG 2.2 AA erfüllen; der Kontrastmodus zielt auf AAA bei Text. Die Textgröße des Betriebssystems wirkt immer zusätzlich. |
| Ein Produkt | Kein Verein bekommt eigenen Code. Vereinsschrift und Standard-Darstellung sind Konfiguration im Admin-Bereich. **Keine Vereinsschrift steckt fest in App oder Image**; auch die Schrift eines Pilotvereins kommt nur über dessen Marke (F-DAR-01). |
| Standardschrift des Produkts | Fjalla One (Überschriften, Zahlen) und Lato (Text), beide SIL OFL, gebündelt. Sie gelten für jeden Verein ohne eigene Schrift und für die clubforge-Oberfläche vor der Vereinswahl. |

---

## 1. Wie viele Varianten sind sinnvoll?

Die Leinwand zeigt vier Varianten:
1. Vereinsheim
2. Spielplan
3. Klartext
4. Wochenplan

Vier fest gestaltete Komplett-Designs wären die falsche Einheit:
- **Aufwand wächst mit jeder Variante**, nicht mit jeder Einstellung: Jeder eigene Aufbau eines Bildschirms braucht eigenen Code,
  eigene E2E-Prüfung, eigene Screenshots für Doku und Stores und eigene Prüfung auf Barrierefreiheit.
- **Die Unterschiede liegen meist auf wenigen Achsen**:
  - Klartext ist im Kern „große, gut lesbare Schrift + mehr Abstand + mehr Kontrast + große Zusage-Knöpfe“.
  - Spielplan ist im Kern „kräftiger Kopf mit Wochenleiste + große Uhrzeiten + nächster Termin hervorgehoben“.

  Das lässt sich frei kombinieren statt als Paket festzuschreiben.
- **Mehr als vier wären dann billig**: Eine neue Voreinstellung ist nur ein neues Bündel von Werten, kein neuer Code.

**Ergebnis:**
- **Achsen** (§ 2): wenige, unabhängig voneinander, jede für sich getestet.
- **Bildschirm-Aufbauten**: genau so viele, wie der Inhalt verlangt. Für den Kalender sind das **drei**: Liste, Woche und
  Monat. Liste und Woche gibt es heute schon, der Monat fehlt. Alles andere teilt dieselben Bausteine.
- **Voreinstellungen** (§ 3): zum Start **fünf**, als Einstieg in „Darstellung“. Wer will, stellt danach einzelne Achsen um.
  Weitere Voreinstellungen kosten fast nichts und können später dazukommen, wenn der Pilot zeigt, dass sie fehlen.
  Eigene Voreinstellungen eines Vereins sind nicht vorgesehen (§ 6 AK4).

---

## 2. Achsen

Jede Achse hat einen Standardwert und ist einzeln umschaltbar. Der Verein legt den Standard der Achsen für neue Geräte über die
Standard-Voreinstellung fest (§ 4 AK5); die Person überschreibt einzelne Achsen.

| Achse | Werte | Wirkt auf |
|---|---|---|
| **Kalender-Aufbau** (erste Ansicht) | Liste · Woche · Monat | Startansicht des Kalenders; umschalten geht im Kalender jederzeit |
| **Kopf** | Schlicht (Vereinsfarbe als Leiste) · Kräftig (Vereinsfarbe als Fläche, Wochenleiste und nächster Termin groß; nur Farbe, kein Bild oder Muster) | Kopf von Kalender und Startseiten der Reiter |
| **Schrift** | Vereinsschrift · Gut lesbar (Atkinson Hyperlegible) · Systemschrift | alle Texte; siehe § 5 |
| **Textgröße** | Klein · Normal · Groß · Sehr groß (≈ 0,9 / 1 / 1,18 / 1,4) | Schriftgrade aller Stufen; zusätzlich zur Systemeinstellung |
| **Dichte** | Kompakt · Normal · Luftig | Abstände, Zeilenhöhen, Höhe von Listenzeilen (Tippfläche nie < 44 px) |
| **Zusagen** | Kurz (ein Knopf in der Zeile) · Deutlich („Zusagen“ und „Absagen“ als große Knöpfe) | Terminlisten und Termin-Detail |
| **Kontrast** | Normal · Mehr | Linien, Sekundärtexte, Rahmen; Vereinsfarben für Text auf ≥ 7:1 angepasst |
| **Hell/dunkel** | Wie System · Hell · Dunkel | Farbschema |
| **Bewegung** | Normal · Weniger | Übergänge und Animationen; folgt ohne Einstellung der Systemvorgabe |

### 2.1 Eigene Aufbauten nur, wo nötig

Folgende Bildschirme bekommen je Kalender-Aufbau eigenen Code:
- Kalender: Liste, Woche, Monat.
- Termin-Detail: nur die Zusage-Leiste je nach Achse „Zusagen“.

Alle anderen Bildschirme (Chats, Gruppen, Mitglieder, Profil, Verwaltung) reagieren nur auf Schrift, Größe, Dichte, Kontrast und
Farbschema über die gemeinsamen Bausteine im kit.

---

## 3. Voreinstellungen

Eine Voreinstellung setzt mehrere Achsen auf einmal. Die Namen beschreiben, was man bekommt; die Leinwand-Namen stehen nur zur
Zuordnung dabei.

| Voreinstellung | Kalender | Kopf | Schrift | Größe | Dichte | Zusagen | Kontrast | Leinwand |
|---|---|---|---|---|---|---|---|---|
| **Standard** | Liste | Schlicht | Vereinsschrift | Normal | Normal | Kurz | Normal | 1 Vereinsheim |
| **Sportlich** | Liste | Kräftig | Vereinsschrift | Normal | Kompakt | Kurz | Normal | 2 Spielplan |
| **Gut lesbar** | Liste | Schlicht | Gut lesbar | Groß | Luftig | Deutlich | Mehr | 3 Klartext |
| **Wochenplan** | Woche | Schlicht | Vereinsschrift | Normal | Kompakt | Kurz | Normal | 4 Wochenplan |
| **Kompakt** | Liste | Schlicht | Systemschrift | Klein | Kompakt | Kurz | Normal | – |

- Nach Änderung einer einzelnen Achse zeigt „Darstellung“ „Eigene Einstellung (auf Basis von Sportlich)“ und einen Knopf
  „Zurücksetzen“.
- Hell/dunkel und Bewegung gehören zu keiner Voreinstellung; sie folgen dem System, bis die Person sie ändert.

---

## 4. Vereinsseite (Verwaltung › Verein › Marke)

**F-DAR-01: Vereinsschrift**

Als Vereins-Admin hinterlege ich die Schrift unseres Vereins, z. B. die von unserer Webseite, damit die App aussieht wie der
Rest unseres Auftritts.

- AK1: **Rollen**:
  - Eine Schrift für **Überschriften und Zahlen** (Datum, Uhrzeit) und optional eine für **Text**.
  - Ohne Text-Schrift gilt die Standard-Textschrift der App.
  - Pro Rolle gibt es eine Datei je Schnitt, mindestens „Normal“; für Text zusätzlich „Fett“, sonst rechnet das System den
    fetten Schnitt künstlich, mit Hinweis.
- AK2: **Formate**: WOFF2, WOFF, TTF und OTF. Höchstens 4 Dateien, je ≤ 1 MB.
- AK3: **Prüfung und Aufbereitung auf dem Server**:
  - Die Datei wird geparst, auf die nötigen Tabellen reduziert und als WOFF2 (Web) bzw. TTF (Apps) neu geschrieben, auf die
    Zeichen für Deutsch und Englisch einschließlich Ziffern und Satzzeichen gekürzt; Varianten (`fvar`) werden auf die
    gewählten Schnitte festgelegt.
  - Nur die neu geschriebenen Dateien werden ausgeliefert, das Original verworfen.
  - Fehlen Zeichen (z. B. ä, ö, ü, ß, €), lehnt der Server mit Liste der fehlenden Zeichen ab.
  - Schriftdateien sind ein bekannter Angriffsweg. Die Aufbereitung läuft deshalb wie `pdfrender` in einem Dienst ohne Netz
    und ohne Geheimnisse, mit Zeit- und Speicherlimit.
- AK4: **Lizenz**:
  - Beim Hochladen bestätigt der Admin: „Wir dürfen diese Schrift in unserer App an Mitglieder ausliefern (Web und App).“
  - Die Hilfe erklärt, dass Webfont-Lizenzen oft nicht für Apps gelten und offene Schriften (SIL OFL) unproblematisch sind.
  - Ohne Bestätigung wird nicht gespeichert.
- AK5: **Kuratierte Liste**:
  - Statt hochzuladen kann der Admin aus einer kleinen Liste offener Schriften wählen. Diese liefert das Image mit, sie
    brauchen keinen Upload.
  - Die Liste ist eine Auswahl, keine Vollständigkeit: z. B. Fjalla One, Lato, Barlow Condensed, Barlow Semi Condensed, Big
    Shoulders Text, Sofia Sans Condensed, Saira Condensed, Public Sans, Bricolage Grotesque, Instrument Sans, Atkinson
    Hyperlegible, Source Serif 4.
  - Es sind ausschließlich offene Schriften (SIL OFL o. ä.). Vereinsspezifische oder kommerzielle Schriften kommen nie in die
    Liste, sondern nur per Upload in die Marke des jeweiligen Vereins.
- AK6: **Vorschau**: Die Marke-Seite zeigt Logo, Farben und Schrift an einem Beispiel-Termin, hell und dunkel, bevor
  gespeichert wird.
- AK7: **Auslieferung**:
  - Das Manifest (SPEC-plattform § 5.1) nennt `fonts.heading` bzw. `fonts.body` mit Familienname, Schnitten, URL und
    Prüfsumme.
  - Die App lädt die Dateien beim Verbinden mit dem Verein bzw. nach Änderung und hält sie offline vor (Native: Datei plus
    `expo-font`; Web: `@font-face` mit `font-display: swap`).
  - Bis sie geladen sind, gilt die Standardschrift mit angeglichenen Metriken, damit nichts springt.
- AK8: **Mehrere Vereine auf einem Gerät**: Jeder Verein bringt seine Schrift mit; beim Wechsel wechselt sie mit.
- AK9: **Protokoll**: Änderungen an der Marke stehen im Verwaltungsprotokoll („Schrift: Fjalla One → Eigene Schrift“).
- AK10: **Beispiel Pilotverein** (Instanz der Karlsruher Lemminge, nur deren Konfiguration):
  - **Webseite:** karlsruher-lemminge.de nutzt Stand 2026-10-16 **AF Module Text OT** von Dirk Wachowiak (Copyright 2008,
    „All rights reserved“, also kommerziell).
    - Regular steht für Text, Bold für Titel, Navigation und Hervorhebungen, Titel in Großbuchstaben.
    - Für Tabellen kommt AF Module Classic OT Mono Bold bzw. Regular dazu.
    - Fjalla One und Lato lädt das Basis-Theme ebenfalls, die Webseite überschreibt sie aber.
  - **Merkmale:** schmal, gleichmäßige Strichstärke, eckige Rundungen, gerade Enden, technisch-modulare Anmutung.
  - **Entscheidung:** In der App nutzt die Instanz eine **freie Schrift mit ähnlicher Anmutung** aus der kuratierten Liste
    statt AF Module. So entfällt die Lizenzfrage für Apps.
  - **Kandidaten** nach Vergleich am 2026-10-16:
    - **Barlow Condensed** (Überschriften, Zahlen) mit **Barlow Semi Condensed** (Text): am nächsten im Textbild, viele
      Schnitte, gut lesbar.
    - **Big Shoulders Text**: am nächsten bei Überschriften (eckig, schmal), für Fließtext zu eng.
    - **Sofia Sans Condensed**: ähnlich schmal, etwas weicher.
    - Libre Franklin, die Ersatzschrift der Webseite, ist deutlich breiter und sieht anders aus.
  - Die Wahl trifft der Verein in seiner Marke. Ins Produkt kommt nichts davon fest; die Kandidaten sind allgemeine
    Einträge der kuratierten Liste.

**F-DAR-02: Standard-Darstellung des Vereins**

- AK1: Der Admin wählt die Voreinstellung (§ 3), mit der neue Geräte starten. Standard ist „Standard“.
- AK2: Eine Änderung wirkt nur auf Geräte, deren Person noch nichts selbst gewählt hat.
- AK3: Der Verein kann **keine** Achse sperren. Gut lesbare Schrift, Textgröße und Kontrast bleiben für alle wählbar.

---

## 5. Schrift: Verein und Person

- Die Achse **Schrift** (§ 2) hat drei Werte:
  1. **Vereinsschrift** (Standard): die Schrift aus F-DAR-01; ohne eigene Schrift die Standardschrift der App
     (Fjalla One und Lato).
  2. **Gut lesbar**: Atkinson Hyperlegible für alles, auch Überschriften. Ist im Image gebündelt.
  3. **Systemschrift**: San Francisco, Roboto bzw. die Systemschrift des Browsers. Gut für Kompaktheit und sehr große
     Textgrößen.
- Die Person überschreibt damit nur die **Schrift**, nicht Farben oder Logo. Das Logo bleibt eine Grafik und ändert sich nie.
- Ziffern in Kalender und Uhrzeiten nutzen in jeder Schrift Tabellenziffern (`tnum`), wo die Schrift sie hat.
- Eine Vereinsschrift, die bei kleinen Größen schlecht lesbar ist (z. B. sehr schmale Display-Schriften), gilt nur für
  Überschriften ab 20 px. Darunter nimmt die App automatisch die Text-Schrift. Die Vorschau in F-DAR-01 AK6 zeigt das.

---

## 6. Personenseite (Profil › Darstellung)

**F-DAR-03: Darstellung wählen**

Als Mitglied stelle ich die App so ein, wie ich sie gut lesen und schnell bedienen kann, ohne dass sie aufhört, wie mein
Verein auszusehen.

- AK1: **Aufbau der Seite** (Entwurf auf der Leinwand):
  - Oben „Vom Verein“ mit Logo, Farben und Schrift, mit dem Satz, dass der Verein sie festlegt.
  - Darunter die Voreinstellungen als Karten mit Mini-Vorschau, dann die einzelnen Achsen: Schrift, Textgröße, Dichte,
    Zusagen, Kontrast, hell/dunkel, Kalender zeigt zuerst, weniger Bewegung.
- AK2: **Sofort sichtbar**: Jede Änderung wirkt sofort, auch auf der Seite selbst. Ein Beispiel-Termin oben zeigt das Ergebnis.
- AK3: **Zurücksetzen** auf die Standard-Darstellung des Vereins mit einem Knopf.
- AK4: **Nur pro Gerät**:
  - Der Hinweis „gilt nur auf diesem Gerät“ steht auf der Seite.
  - Beim Abmelden bleibt die Darstellung erhalten, beim Entfernen des Vereins vom Gerät wird sie gelöscht.
  - Über Geräte hinweg wird nichts abgeglichen. Das ist Absicht: kein Server-Feld, kein Datenschutz-Eintrag.
- AK5: **Pro Verein**: Mit mehreren Vereinen auf einem Gerät gilt die Darstellung je Verein. Der Knopf „Für alle Vereine auf
  diesem Gerät übernehmen“ überträgt sie.
- AK6: **Erster Start**: Die Einführung (Onboarding) bietet nach dem Gruppen-Schritt eine kurze Frage „Wie möchtest du die
  App lesen?“ mit den Voreinstellungen Standard, Gut lesbar und Wochenplan. Überspringen ist möglich.

---

## 7. Technik (Vorschlag)

- **Tokens**:
  - `buildTheme` (core) bekommt neben den Vereinsfarben ein Objekt `prefs` (die Achsen) und liefert Farben, Typo-Skala,
    Abstände, Radien und Komponenten-Varianten.
  - Komponenten lesen nur Tokens, nie Achsen direkt. Ausnahme sind die Aufbauten aus § 2.1, die die Achse selbst prüfen.
- **Kontrast**: Die Funktionen zur Kontrastsicherung (Text auf Vereinsfarbe, Vereinsfarbe als Text) liegen in core und sind mit
  Vitest über ein Raster von Farben geprüft: helle, dunkle und gesättigte Vereinsfarben, hell und dunkel, Kontrast normal und
  mehr.
- **Speicher**:
  - Die Einstellungen liegen in einer lokalen Tabelle, wie heute `dismissed_banner`, je Verein.
  - Kein Sync-Stream, kein Server-Feld, kein Eintrag im Datenschutz-Verzeichnis nötig.
- **Schrift-Pipeline** (F-DAR-01 AK3):
  - fontTools im isolierten Dienst;
  - Ausgabe WOFF2 und TTF mit Prüfsumme;
  - Ablage wie Logo und Favicon (Marken-Assets, `Sha`).
  - Gebündelt im Image sind die Standardschriften und die kuratierte Liste.
- **Konfiguration**:
  - `club_config.brand` bekommt `font_heading`, `font_body` (Sha bzw. Kennung aus der kuratierten Liste) und
    `default_preset`.
  - Validierung wie bei den anderen Marken-Feldern, Änderung über `config.set`.
- **Tests**:
  - E2E läuft im Standard, dazu eine neue Spec, die jede Voreinstellung einmal aufruft. Sie prüft Kalender, Termin-Detail
    und Chat, und es darf nichts überlaufen oder abgeschnitten werden.
  - Screenshots aller Voreinstellungen hell und dunkel für Doku und Website.
  - Server-Tests für Upload, Ablehnung bei fehlenden Zeichen, kaputte bzw. bösartige Dateien und die Lizenzbestätigung.

## 8. Umsetzung (Vorschlag)

| Paket | Inhalt |
|---|---|
| D1 | Tokens und `prefs` in core, Kontrastfunktionen, Profil › Darstellung mit Achsen Größe, Dichte, Kontrast, hell/dunkel, Bewegung |
| D2 | Schrift-Achse mit „Gut lesbar“ und „Systemschrift“, Tabellenziffern |
| D3 | Kopf „Kräftig“ mit Wochenleiste und nächstem Termin; Zusagen „Deutlich“; Voreinstellungen und Zurücksetzen |
| D4 | Monatsansicht im Kalender |
| D5 | Vereinsschrift: kuratierte Liste, Upload mit Aufbereitung im isolierten Dienst, Manifest, Laden und offline Vorhalten |
| D6 | Standard-Darstellung des Vereins, Frage in der Einführung |

Reihenfolge: D1 → D2 → D3 → D5 → D6, D4 parallel. D1 bis D3 bringen den größten Nutzen ohne Server-Änderung.

## 9. Entscheidungen vom 2026-10-16

1. **Schrift der Lemminge**:
   - Die Webseite nutzt AF Module Text OT, eine kommerzielle Schrift (F-DAR-01 AK10).
   - Die App nutzt stattdessen eine freie Schrift mit ähnlicher Anmutung, gewählt in der Marke der Instanz Lemmingbau, nie
     fest in App oder Image.
   - Vorschlag: Barlow Condensed mit Barlow Semi Condensed.
2. **Fünf Voreinstellungen** zum Start: Standard, Sportlich, Gut lesbar, Wochenplan, Kompakt.
3. **Nur pro Gerät**, kein kontoweiter Abgleich.
4. **Kopf „Kräftig“** nur mit der Vereinsfarbe, ohne Bild oder Muster.

## 10. Offene Punkte

- Endgültige Schrift für die Instanz Lemmingbau aus den Kandidaten in F-DAR-01 AK10 (Sache des Vereins, nicht des Produkts).
