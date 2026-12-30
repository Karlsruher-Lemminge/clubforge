# Helferplan

Wer hilft bei welcher Veranstaltung? Eine Gruppe plant ihr Jahr, trägt sich ein und sieht, wo noch jemand fehlt. Es kommt ohne Dienst aus: eine Seite, zwei [verknüpfte Sammlungen](../../../docs/plugins/referenz/sammlungen.md#verknüpfte-sammlungen), kein Recht. Deutsch und Englisch, hell und dunkel, in den Farben des Vereins. Es braucht clubforge ab 0.8.19.

## Einrichten

1. `python3 scripts/plugin.py pack plugins/beispiele/helferplan/plugin -o helferplan.zip`, dann in clubforge unter Verwaltung › Plugins hochladen.
2. Bei der Freigabe die Gruppe wählen, zu der der Plan gehört. Sie darf privat sein; dann musst du selbst Mitglied sein.
3. Im Plan unter „Verwaltung“ die Veranstaltungen anlegen. Das können die Admins der Gruppe und die Vereins-Admins.

Soll der Plan anders heißen, ändere `name` und den Titel der Seite im Manifest.

## Benutzen

- **Eintragen:** „Ich übernehme das“ antippen und die Aufgabe wählen: hauptverantwortlich, Helfer oder Lehrling. Alle zählen mit, auch wer selbst startet. Beim ersten Mal fragt clubforge, ob das Plugin dich wiedererkennen darf.
- **Austragen:** bis 14 Tage vorher selbst, danach trägt dich ein Admin der Gruppe aus.
- **Tag offen?** Dann steht die Veranstaltung nur im Plan. Mit dem Tag entsteht der Termin in der Gruppe, und wer eingetragen ist, hat zugesagt. Ändert sich Tag, Uhrzeit oder Ort, folgt der Termin.
- **Zusage im Termin:** zählt als Eintragung als Helfer. Die Aufgabe lässt sich im Plan ändern.
- **Erinnerung:** Fehlt sechs oder zwei Wochen vorher noch jemand, bekommt die ganze Gruppe eine Mitteilung.
- **Neues Jahr:** „Aus dem Vorjahr übernehmen“ legt alle Veranstaltungen ohne Tag und ohne Personen an.

Neue Veranstaltungen brauchen mindestens zwei Leute und eine Person mit Hauptverantwortung, öffentliche vier und bis zu zwei. Beides lässt sich je Veranstaltung ändern.

In der iPhone- und Android-App öffnet sich der Plan im Browser. Der Termin in der Gruppe geht direkt in der App.

## Wer sieht was

Nur Mitglieder der gewählten Gruppe sehen Plan und Namen. Das setzt clubforge durch, nicht die Seite.

## Für Entwickler:innen

| Datei | Zweck |
|---|---|
| `plugin/clubforge-plugin.json` | `private_group` und `link`: Termin, Zusage, Frist, Erinnerung und Plätze regelt der Server |
| `plugin/plan.js` | rechnet, wer fehlt, welches Jahr zuerst kommt und was ins neue Jahr übernommen wird, ohne Seite und Brücke |
| `plugin/app.js` | Laden, Eintragen, Verwalten, Zeichnen |
| `plugin/texte.js` | alle Texte, je Sprache ein Block |

**Andere Frist oder Erinnerung:** `decline_until_days` und `remind_days` im Manifest; die Frist steht außerdem in `plan.js` und in den Texten.

Ausprobieren: `python3 scripts/plugin.py serve plugins/beispiele/helferplan/plugin`. Ada verwaltet dort die Gruppe, Otto gehört dazu, Mia nicht.

Tests, der zweite mit `playwright-core` und Chrome:

```bash
node --test plugins/beispiele/helferplan/test/plan.test.mjs
node plugins/beispiele/helferplan/test/bedienung.mjs . 8792
```
