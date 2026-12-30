# Öffentliche Formulare

Ein Formular für Leute ohne Konto: Probetraining anfragen, Halle mieten, Helfer für das Vereinsfest melden. clubforge baut die Seite aus dem
Manifest, du schreibst dafür kein HTML und brauchst keinen Dienst.

Vollständiges Beispiel: [Anfragen von außen](../rezepte/anfragen-von-aussen.md). Die Felder stehen unter [`PublicForm`](manifest.md#publicform).

## Der Weg einer Einsendung

1. Ein Vereins-Admin öffnet das Formular am Plugin und bekommt den Link, `https://<verein>/form/<plugin>/<formular>`.
2. Jemand füllt es aus. clubforge prüft die Angaben gegen das Schema der Sammlung.
3. Die Einsendung **wartet**. Sie steht noch nicht in der Sammlung: Weder deine Seiten noch dein Dienst, Webhooks, Assistenten oder die Ausfuhr sehen sie.
4. Wer eine Rolle aus `review` hat, bekommt eine Benachrichtigung ohne Inhalt und findet sie in der App im Menü unter **Einsendungen prüfen**, solange welche warten.
5. **Übernehmen** legt einen Datensatz an. Er gehört der Person, die übernimmt, mit allen Prüfungen wie bei einem eigenen Eintrag. **Ablehnen** löscht
   die Einsendung sofort.

Was niemand prüft, verschwindet nach `keep_days` Tagen von selbst. Das steht auch auf der Seite.

## Was gilt

- `owner` der Sammlung ist `club`. Jede Rolle aus `review` steht dort auch unter `write`, als `role:<id>`.
- Das Formular nennt alle Pflichtfelder der Sammlung.
- `kind: member` und Dateien gehen nicht: Von außen soll niemand Mitglieder nennen oder etwas hochladen.
- Übernommen wird als Mitglied: `author` in `read` meint danach die Person, die übernommen hat, nicht die, die geschrieben hat.
- Bei Plugins, die der Verein auf einzelne Gruppen beschränkt hat, lässt sich kein Formular öffnen. Sie dürfen am ganzen Verein nichts anlegen.

**Ändert sich das Formular oder seine Sammlung in einer neuen Fassung, ist es wieder zu.** Der Admin öffnet eine bestimmte Fassung und entscheidet dann neu.
Beispiel: Kommt ein Feld für das Geburtsdatum dazu, soll das niemand übersehen.

## Schutz vor Missbrauch

| Grenze | Wert |
|---|---|
| Einsendungen von einem Anschluss | 10 je Stunde, 30 am Tag |
| Einsendungen je Formular | 60 je Stunde, 200 am Tag |
| Einsendungen, die je Formular warten | 200 |
| Größe einer Einsendung | 200 KB, der Datensatz wie sonst 64 KiB, mit `sync: true` 16 KiB |

Dazu kommen ein unsichtbares Feld für Programme und eine Mindestzeit von drei Sekunden. Ein Rätsel zum Lösen gibt es nicht, und auch kein Skript und kein
Cookie. Ist eine Grenze erreicht, sagt die Seite das; die Eingaben bleiben stehen.

Die Grenze je Formular gilt für alle zusammen: Wer von mehreren Anschlüssen aus Unsinn schickt, kann es bis zu eine Stunde lang blockieren. Schließ
es dann in der Verwaltung und öffne es später wieder; was schon wartet, bleibt.

**Prüfe trotzdem jede Einsendung.** Name und Mailadresse sind Angaben, keine Nachweise. Öffne Links aus Einsendungen nur mit Vorsicht.

## Datenschutz

Frag nur, was ihr wirklich braucht, und sag im `text`, wofür. Bei Kindern fragt ihr die Eltern. Der Link zur Datenschutzerklärung des Vereins steht auf der Seite.
Eine Anfrage von jemandem ohne Konto taucht in keiner Auskunft und in keinem Austritt auf. **Löscht übernommene Einträge deshalb selbst,** sobald
ihr sie nicht mehr braucht. Mehr: [Datenschutz](../datenschutz.md#anfragen-von-außen).
