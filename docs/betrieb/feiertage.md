# Feiertage im Kalender

Der Kalender zeigt auf Wunsch die gesetzlichen Feiertage eines Bundeslands: in Liste, Woche und Monat, als gedämpfter
Name am Tag. Eingeschaltet wird das unter **Verein › Verwaltung › Standardwerte › Feiertage im Kalender**. Ohne
Auswahl zeigt der Kalender keine Feiertage. Feiertage ändern nichts an Terminen: Serien laufen auch an diesen Tagen weiter.

Die Tage rechnet die App selbst aus (`packages/core/src/holidays.ts`), ohne Internet und ohne fremden Dienst. Andere
Länder als Deutschland gibt es bisher nicht.

## Sonderfälle

| Feiertag | Regel in der App |
|---|---|
| Buß- und Bettag | nur Sachsen, Mittwoch vor dem 23. November |
| Fronleichnam | Baden-Württemberg, Bayern, Hessen, Nordrhein-Westfalen, Rheinland-Pfalz, Saarland. In Sachsen und Thüringen gilt er nur in einzelnen Gemeinden: dort als Schalter |
| Mariä Himmelfahrt | Saarland. In Bayern gilt er nur in Gemeinden mit überwiegend katholischer Bevölkerung: dort als Schalter |
| Friedensfest (8. August) | nur in der Stadt Augsburg: in Bayern als Schalter |
| Oster- und Pfingstsonntag | nur Brandenburg, die anderen Länder führen sie nicht als eigene Feiertage |
| Internationaler Frauentag | Berlin ab 2019, Mecklenburg-Vorpommern ab 2023 |
| Weltkindertag (20. September) | Thüringen ab 2019 |
| Reformationstag | Brandenburg, Mecklenburg-Vorpommern, Sachsen, Sachsen-Anhalt, Thüringen; ab 2018 auch Bremen, Hamburg, Niedersachsen, Schleswig-Holstein; 2017 einmalig überall |
| Einmalige Tage in Berlin | 8. Mai 2020, 8. Mai 2025, 17. Juni 2028 |

Ändert ein Land sein Feiertagsgesetz, braucht es eine neue Version der App.
