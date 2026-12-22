# Neue Startseite und Navigation – Entwurf

Stand 2026-12-22, Basis `main` 854e313 (0.7.0). Status: **freigegeben am 2026-12-22 nach Ansicht der Vorschau** (`~/.clubforge-local/prototyp/oberflaeche.html`).
Prototyp: `~/.clubforge-local/prototyp/index.html` (Abschnitt „Die Startseite sollte zuerst fragen“).
Schwesterdokumente: [Push, Diagnose, Store](2026-12-22-push-diagnose-store-design.md), [Plugin-System](2026-12-22-plugin-system-design.md).

**[N]** = vom Auftraggeber entschieden, **[E]** = Festlegung dieses Entwurfs, änderbar bei der Freigabe.

## 1. Anlass und Ziel

`app/index.tsx` ist Kalender und Startseite zugleich: Um die Tage stehen Regeln, nächster Start, Neuigkeiten, Gruppen-Hinweis,
Integrationskarten und Umfragen, je Ansicht in anderer Reihenfolge. Die Rückmeldung vom 2026-10-26 („überladen“) führte zur Ansicht
„Minimalistisch“, der Grund blieb. Mit Plugins kämen weitere Karten dazu.

**Ziel:** Wer die App öffnet, sieht in einem Blick, was als Nächstes ansteht und wo eine Antwort fehlt. Der Kalender ist wieder nur Kalender. Plugins
haben einen festen Platz und können nichts verdrängen.

**Nicht-Ziele:** neue Technik, neues Aussehen, Umbau von Chats, Termin- und Gruppenseiten, frei gestaltbare Startseite je Person.
**Gescheitert wäre es,** wenn Zusagen mehr Tipps brauchen als heute, alte Links brechen oder „Heute“ selbst zur Sammelseite wird.

## 2. Ansätze

| Ansatz | Bewertung |
|---|---|
| A. Kalender behalten, Blöcke nur sortierbar machen | kleinster Eingriff, löst die Vermischung nicht |
| **B. „Heute“ und Kalender trennen, Gruppen, Mitglieder und Apps unter „Verein“** | gewählt **[N: Richtung aus dem Prototyp]** |
| C. Alles neu, frei belegbare Übersicht | hoher Aufwand, jede Person sieht etwas anderes, schwer zu erklären |

## 3. Navigation

| Reiter | Adresse | Inhalt |
|---|---|---|
| Heute | `/` | § 4 |
| Kalender | `/kalender` (neu) | heutige Ansichten Liste, Woche, Monat, ohne fremde Blöcke |
| Chats | `/chats` | unverändert |
| Verein | `/verein` (neu) | Gruppen, Mitglieder, Neuigkeiten, Apps, Vereinsseiten, Verwaltung (nur Admins) |
| Ich | `/profil` | unverändert, ohne den Eintrag Verwaltung |

- **Alle alten Adressen bleiben**, auch `/rudel`, `/verzeichnis`, `/termin/…`. Nur `/` zeigt etwas anderes. Mitteilungen, Mails und Teilen-Links
  verweisen auf Einzelseiten und ändern sich nicht; Links auf den Kalender im Code zeigen künftig auf `/kalender`.
- „Verein“ beginnt mit den eigenen Gruppen, damit sie einen Tipp entfernt bleiben. Der Reiter heißt immer „Verein“; Gruppen und Mitglieder
  behalten die Begriffe des Vereins.
- **Ab Desktop** listet die Seitenleiste ohne Zwischenseite: Heute, Kalender, Chats, Gruppen, Mitglieder, darunter „Apps“, darunter Verwaltung und
  Profil. Der Platz reicht, ein Sammelpunkt „Verein“ wäre dort ein Umweg.
- Glocke und Suche bleiben im Kopf.
- **Apps [E]:** Plugin-Seiten stehen am Handy unter „Verein › Apps“, am Desktop in der Seitenleiste. Keine belegt einen eigenen Reiter. Damit entfällt
  die Regel „ein Reiter darf eine Plugin-Seite sein“ aus dem Plugin-Entwurf.

## 4. „Heute“

Feste Reihenfolge, leere Abschnitte erscheinen nicht:

1. **Hinweise, die nicht warten können:** Regeln bestätigen, Absage eines zugesagten Termins innerhalb von 48 Stunden, wichtige Neuigkeit.
2. **Als Nächstes:** der nächste zugesagte Termin wie heute „Dein nächster Start“, dazu weitere zugesagte Termine desselben Tages als Zeilen.
3. **Antworten:** Termine ohne eigene Antwort mit den Knöpfen „Dabei“ und „Nicht dabei“ in der Zeile. Danach bleibt die Zeile kurz mit
   „Rückgängig“ stehen. Darunter offene Umfragen als Zeilen.
4. **Neu im Verein:** höchstens drei Neuigkeiten, „Alle“.
5. **Apps:** Karten von Plugins (`home.card`), höchstens drei, weitere unter „Verein › Apps“.

**Was als offene Antwort gilt [E].** In einem Verein mit zehn Trainings je Woche wäre „alle ohne Antwort“ eine unlesbare Liste. Es zählen Termine der
nächsten 14 Tage, die nicht abgesagt und deren Anmeldung offen ist, wenn eines zutrifft:

- Die Person ist persönlich eingeladen oder verantwortlich.
- Sie hat bei derselben Serie in den letzten acht Wochen mindestens einmal zugesagt.
- Es ist ein einzelner Termin (keine Serie) einer eigenen Gruppe.

Gezeigt werden drei, sortiert nach Anmeldeschluss, sonst Beginn; der Rest über „Alle offenen“ (`/kalender` mit Filter „Ohne Antwort“). Alles wird aus
der lokalen Datenbank berechnet, ohne Server und offline. Rückfragen wie Kommentar, Gäste oder volle Termine führen auf die Terminseite; bei vollen
Terminen heißt der Knopf „Warteliste“.

**Nichts los:** „Heute“ sagt es und bietet den Kalender an; ohne Gruppe bietet es „Gruppen entdecken“ an (heute `CalendarGroupsHint`).

## 5. Kalender

Ansichten, Wochenleiste, Filter, Vorschauen und „Termin anlegen“ ziehen unverändert um. „Dein nächster Start“, Neuigkeiten, Umfragen, Karten und Regeln
entfallen dort. Neuer Filter „Ohne Antwort“ neben „Alle“ und „Meine“. Gemerkte Ansicht und Woche bleiben erhalten.

**Desktop:** In der Liste öffnet sich ein Termin rechts daneben, wie heute bei Chats und Gruppen (`SplitFrame`, ab derselben Breite). Woche und Monat
bleiben ganzbreit.

## 6. Schnellsuche am Desktop

⌘K bzw. Strg+K öffnet die vorhandene Suche als Fenster über der Seite, mit Pfeiltasten und Enter. Zusätzlich findet sie Seiten, Apps und
Verwaltungsbereiche. Kein neuer Suchdienst.

## 7. Darstellung und Barrierefreiheit

- Bausteine, Farben, Schriften und Breitenstufen aus SPEC-darstellung bleiben. „Minimalistisch“ zeigt dieselben Abschnitte ohne Flächen, „Gut lesbar“ gilt
  unverändert.
- Jede Tippfläche mindestens 44 px, jede Antwort im Screenreader mit Titel und Datum des Termins.
- „Heute“ steht ohne Netz sofort; Ziel unter 300 ms nach dem Öffnen der Datenbank.

## 8. Anpassung durch den Verein

Grundlage für `layout` im Plugin-Entwurf § 4.1: Die Abschnitte 3 bis 5 auf „Heute“ und die Einträge unter „Verein“ lassen sich umordnen, „Neu im
Verein“ und „Apps“ ausblenden. Abschnitte 1 und 2 stehen fest. Gebaut wird hier das Register der Blöcke mit der Standardreihenfolge; die
Verwaltungsseite dazu gehört zu Plugin-Welle 1.

## 9. Einführung

- Kein Schalter für die alte Startseite: Zwei Aufbauten müssten sonst dauerhaft gepflegt werden. Beim ersten Öffnen zeigt ein schließbarer Hinweis, wo
  Kalender, Gruppen und Mitglieder jetzt sind (`dismissed_hints`). **[E]**
- Vor dem Release auf einer Testinstanz mit einigen Mitgliedern ausprobieren. Fragen: Finden sie Kalender und Gruppen ohne Hilfe? Stimmen die
  vorgeschlagenen Antworten?

## 10. Prüfung

- Vitest für die Regel aus § 4 (Serie, Einladung, Frist, Absage, voller Termin, Sommerzeit) und die Reihenfolge der Blöcke.
- E2E: Zusage von „Heute“ auch offline, Rückgängig, alte Adressen, Filter „Ohne Antwort“, Schnellsuche nur mit Tastatur. Bestehende Tests nutzen
  `nav-kalender`, `nav-rudel` und `nav-verzeichnis`; die Kennungen bleiben an den Zielen, am Handy führt der Weg über „Verein“.
- Bildvergleich bei 390, 768 und 1280 px, hell, dunkel, „Minimalistisch“ und „Gut lesbar“.

## 11. Aufteilung

| Schritt | Inhalt |
|---|---|
| 1 | `/kalender` herauslösen, `index.tsx` (1393 Zeilen) in Bausteine teilen, ohne sichtbare Änderung |
| 2 | Regel für offene Antworten in core, „Heute“, Blockregister |
| 3 | Reiter, Seitenleiste, „Verein“ |
| 4 | Termin neben der Liste, Schnellsuche |
| 5 | Texte, Hinweis, SPEC-darstellung und SPEC.md, E2E |

Schritt 1 läuft allein, danach 2 bis 4 parallel. Keine Migration, kein Server-Umbau. Zielversion 0.8.0, wenn die Freigabe rechtzeitig kommt, sonst 0.9.0;
0.9.0 (Plugins) setzt Schritte 1 bis 3 voraus.
