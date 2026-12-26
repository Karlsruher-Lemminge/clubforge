# Mitglieder aus einem anderen Programm liefern

**Ergebnis:** Eure Mitgliederverwaltung bleibt führend. Ein Skript schickt jede Nacht die ganze Liste, clubforge legt Neue an, ändert
Namen, Adressen und Abteilungen und sperrt Ausgetretene.

Für easyVerein brauchst du das nicht, das kann clubforge selbst. Reicht dir ein Abgleich von Hand, nimm eine
[CSV-Datei](../../betrieb/mitgliederquelle.md#csv).

**Grundlage:** [Vorlage `dienst`](../../../plugins/vorlagen/dienst). Du brauchst daraus `clubforge_api.py` und `ed25519.py`.

Datei `clubforge-plugin.json`. Das Plugin hat keine eigenen Seiten, du lädst diese Datei ohne ZIP hoch:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "mitgliederabgleich",
  "version": "1.0.0",
  "min_clubforge": "0.8.9",
  "name": { "de": "Mitgliederabgleich" },
  "description": { "de": "Überträgt die Mitglieder aus unserer Mitgliederverwaltung." },
  "publisher": { "name": "Beispielverein" },
  "scopes": ["members:sync"],
  "service": { "mode": "external" }
}
```

Datei `mitglieder.py`, im selben Ordner wie `clubforge_api.py`. Nur `lesen()` passt du an euer Programm an:

```python mitglieder.py
import sys
import time

import clubforge_api as cf


def lesen() -> list[dict]:
    """Alle Mitglieder aus eurem Programm. Bei einem Fehler abbrechen, nie eine halbe Liste zurückgeben."""
    export = [  # fiktiv; bei dir aus der Schnittstelle oder einem Export
        {"nr": 1001, "vorname": "Ada", "name": "Beispiel", "mail": "ada@example.org", "sparten": ["Laufen"]},
        {"nr": 1002, "vorname": "Otto", "name": "Beispiel", "mail": "otto@example.org", "sparten": ["Laufen", "Rad"]},
        {"nr": 1003, "vorname": "Mia", "name": "Beispiel", "mail": "", "sparten": [], "austritt": "2026-06-30"},
    ]
    return [{
        "external_id": str(m["nr"]),
        "first_name": m["vorname"],
        "last_name": m["name"],
        "active": not m.get("austritt"),
        "emails": [m["mail"]] if m["mail"] else [],
        "groups": m["sparten"],
    } for m in export]


def liefern() -> dict:
    lauf = cf.api("PUT", "/member-source", {"members": lesen()})
    for _ in range(120):
        stand = cf.api("GET", f"/member-source/{lauf['id']}")
        if stand["status"] not in ("queued", "running"):
            return stand
        time.sleep(2)
    raise TimeoutError("Der Abgleich ist nach vier Minuten nicht fertig")


if __name__ == "__main__":
    stand = liefern()
    print("Probelauf" if stand["dry_run"] else "Abgleich", stand["status"], stand["stats"], stand["error"] or "")
    sys.exit(stand["status"] != "ok")
```

## Einrichten

1. Plugin hochladen und freigeben. Beim Recht „Mitgliederliste liefern“ steht eine Warnung: Wer die Liste liefert, bestimmt, wer sich
   anmelden kann.
2. Unter **Verwaltung › Mitgliederquelle** das Plugin auswählen und speichern.
3. Das Skript einmal starten. clubforge rechnet nur, geändert wird nichts:

   ```sh
   export CLUBFORGE_URL=https://app.example.org CLUBFORGE_TOKEN=cfi_…
   python3 mitglieder.py
   ```

4. In clubforge auf „Weiter“: Gruppen den Abteilungen zuordnen, Vorschau prüfen, „Übernehmen und einschalten“.
5. Das Skript jede Nacht starten, zum Beispiel mit cron. Ab jetzt wirkt jede Lieferung.

## Was schiefgehen kann

| Antwort | Bedeutung |
|---|---|
| `409 source_not_chosen` | Das Plugin ist nicht als Mitgliederquelle ausgewählt |
| `409 run_pending` | Es läuft schon ein Abgleich; später noch einmal |
| `status` ist `aborted` | Mehr als 5 % würden austreten. Ein Admin bestätigt die Zahl unter Verwaltung › Mitgliederquelle, oder die Liste war unvollständig |
| `422` | Die Liste ist leer, eine Kennung kommt doppelt vor oder ein Feld fehlt |

Alle Felder und Regeln: [Referenz](../referenz/dienst.md#mitgliederliste-liefern).
