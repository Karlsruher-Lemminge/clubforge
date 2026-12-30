# Suche

Die Suche der App findet Termine, Nachrichten, Neuigkeiten, Mitfahrten und Dateien über alle Inhalte, die eine Person
sehen darf. Grundlage ist eine **Volltextsuche** in Postgres (`pg_search`): Wortstämme („Läufe“ findet „Lauf“),
Wortanfänge und ab drei Buchstaben Wortteile („Training“ findet „Schwimmtraining“); Tippfehler, wenn sonst nichts zu
finden ist. Dazu pflegen Vereins-Admins unter Verwaltung › Suche **Synonyme** („Rad = Radsport = Fahrrad“), sie gelten
auch offline. Das braucht nichts weiter und läuft immer.

„Beste zuerst“ ordnet Treffer vom Gerät und vom Server nach derselben Regel: erst das Wort am Wortanfang, dann Synonyme
und Tippfehler, dann Wortteile, zuletzt Treffer nur nach Bedeutung; darin Titel vor Text und das zeitlich Nächste zuerst.
Kommt das Suchwort selbst nicht vor, steht am Treffer, warum er da ist („Synonym“, „ähnlich geschrieben“, „ähnlich“).

## Semantische Suche (optional)

Die semantische Suche findet Termine, Nachrichten, Neuigkeiten und Mitfahrten (nicht Dateien) zusätzlich nach
**Bedeutung**: „Hauptversammlung“ findet die „Mitgliederversammlung mit
Wahl des Vorstands“, „Vorstandswahl“ ebenso, „Flasche verloren“ die Nachricht „Wer hat meine Trinkflasche gesehen?“.
Ein kleines Sprachmodell (multilingual-e5-small, 384 Dimensionen) rechnet dafür aus jedem Inhalt einen Vektor; die
Suche verbindet die Treffer beider Wege (Reciprocal Rank Fusion). Das Modell läuft **auf dem eigenen Server** im
Dienst `embeddings`; kein Text und keine Suchanfrage geht an Dritte ([Datenschutz](datenschutz.md#semantische-suche)).

```bash
cd /opt/clubforge/deploy
./embeddings.sh             # Modell laden (rund 130 MB, mit Prüfsumme), Dienst einschalten, API und Worker neu starten
./embeddings.sh --force     # Modell neu laden
./embeddings.sh --remove    # Dienst aus, Modell und Vektoren löschen
```

Das Skript trägt `embeddings` in `COMPOSE_PROFILES` und `CF_EMBEDDINGS_URL=http://embeddings:8080` in die `.env` ein.
Danach rechnet der Worker den Bestand im Hintergrund nach, das Neueste zuerst; neue und geänderte Inhalte kommen
innerhalb von Sekunden dazu. Bis alles gerechnet ist, findet die Suche nach Bedeutung nur einen Teil, nach Wörtern
weiterhin alles. Den Stand zeigt `check.sh` im Abschnitt „Semantische Suche“ („… Einträge noch ohne Vektor“).

Für einen Verein lässt sich die semantische Suche in der Verwaltung (Suche) abschalten, ohne den Dienst zu entfernen.
Die App zeigt den Schalter nur, wenn der Server den Dienst eingerichtet hat (Manifest `semantic_search`).

### Bedarf

| | |
|---|---|
| Arbeitsspeicher | rund 550 MB beim Nachrechnen (Grenze im Dienst: 1 GB), im Leerlauf weniger |
| CPU | zwei Threads (`CF_EMBEDDER_THREADS`); gemessen 50 bis 70 Texte je Sekunde, 100.000 Nachrichten in rund einer halben Stunde |
| Platte | Modell rund 130 MB (Volume `embeddings-model`); Vektoren in der Datenbank etwa 3 KB je Inhalt (mit Index; 100.000 Nachrichten rund 300 MB) |
| Suchanfrage | ein Vektor je Anfrage, gemessen 12 ms (Median); antwortet der Dienst nicht binnen 2 s, sucht die App nur im Volltext |

Gemessen auf einem Testsystem mit 10 Kernen (arm64); auf einem kleinen Server (2 vCPU) dauert das erste Nachrechnen
entsprechend länger, die Suche bleibt bedienbar.

### Was das Modell kann und was nicht

Das kleine Modell erkennt verwandte Begriffe und Umschreibungen, vor allem bei gemeinsamen Wortteilen oder geläufigen
Wörtern („Hauptversammlung“ ↔ „Mitgliederversammlung“, „Grillen“ ↔ „Wir grillen nach dem Training“). Fachbegriffe
und Vereinsjargon ohne gemeinsamen Wortteil verbindet es oft nicht: „Langlauf“ und „Loipe“ liegen für das Modell nicht
näher beieinander als „Langlauf“ und „Kassenprüfung“. Dafür bleiben die **Synonyme** in der Verwaltung das Mittel der
Wahl.

Treffer nur nach Bedeutung zählen, wenn sie nah genug sind: Kosinus-Abstand höchstens `CF_EMBEDDINGS_MAX_DISTANCE`
(Standard 0,175) und höchstens `CF_EMBEDDINGS_MARGIN` (Standard 0,03) hinter dem besten sichtbaren Treffer. Die Werte sind
auf multilingual-e5-small abgestimmt (passende Treffer lagen bei 0,11 bis 0,17, unpassende ab etwa 0,18); ändern nur, wer
die Wirkung an eigenen Daten prüft.

### Anderer Dienst

`CF_EMBEDDINGS_URL` darf auch auf einen eigenen [text-embeddings-inference](https://github.com/huggingface/text-embeddings-inference)
(TEI) zeigen; der Dienst `embeddings` spricht dieselbe Schnittstelle (`POST /embed`, `GET /health`). TEI gibt es für
die CPU nur für amd64, deshalb bringt clubforge einen eigenen, schlanken Dienst mit (ONNX Runtime, im selben Image), der
auch auf arm64 läuft. Das Modell muss Vektoren mit 384 Werten liefern; ein anderer Name in `CF_EMBEDDINGS_MODEL` lässt
den Worker alle Vektoren neu rechnen.

### Backups und Updates

Die Vektoren liegen in der Datenbank und sind Teil jedes Backups; das Modell ist es nicht. Nach einer Wiederherstellung
auf einem neuen Server meldet `check.sh` den fehlenden Dienst: `./embeddings.sh` erneut ausführen. `update.sh` lässt
Modell und Vektoren unberührt.
