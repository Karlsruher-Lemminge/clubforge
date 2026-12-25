# Benachrichtigung senden

**Ergebnis:** Mitglieder bekommen eine Mitteilung unter der Glocke und als Push, mit dem Namen des Plugins als Absender.

Dieses Rezept schickt sie aus einem Dienst oder Skript mit dem Token des Plugins, an den ganzen Verein oder an ganze Gruppen. An einzelne
Personen oder eine Rolle geht es mit [`to`](../referenz/dienst.md#an-personen-oder-eine-rolle), aus einer Seite ohne Dienst mit
[`notify.send`](../referenz/bruecke.md#notifysend) und festem Text.

**Grundlage:** [Vorlage `dienst`](../../../plugins/vorlagen/dienst). Du brauchst daraus `clubforge_api.py` und `ed25519.py`.

Datei `clubforge-plugin.json`, ohne ZIP hochladen:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "hallenalarm",
  "version": "1.0.0",
  "min_clubforge": "0.8.0",
  "name": { "de": "Hallenalarm" },
  "description": { "de": "Sagt Bescheid, wenn eine Halle kurzfristig gesperrt ist." },
  "publisher": { "name": "Beispielverein" },
  "scopes": ["notify:send", "groups:read"],
  "service": { "mode": "external" }
}
```

Datei `melden.py`, neben `clubforge_api.py`:

```python melden.py
import sys

import clubforge_api as cf


def groups(*names: str) -> list[str]:
    """IDs zu den Namen von Gruppen; private kennt das Plugin nicht"""
    known = {g["name"]: g["id"] for g in cf.api("GET", "/groups")["groups"]}
    if missing := [n for n in names if n not in known]:
        raise SystemExit(f"Unbekannte Gruppe: {', '.join(missing)}")
    return [known[n] for n in names]


def send(title: str, body: str, *names: str) -> bool:
    """An diese Gruppen, ohne Namen an den ganzen Verein. False: Das Kontingent ist erschöpft."""
    target = {"audience": "rudel", "rudel_ids": groups(*names)} if names else {"audience": "club"}
    try:
        cf.api("POST", "/notify", {"title": title, "body": body, "url": "/kalender", **target})
    except cf.ApiError as e:
        if e.code != "notify_limit":
            raise
        return False
    return True


if __name__ == "__main__":
    print("Gesendet" if send(sys.argv[1], sys.argv[2], *sys.argv[3:]) else "Kontingent erschöpft, bitte später")
```

```sh
export CLUBFORGE_URL=https://app.example.org CLUBFORGE_TOKEN=cfi_…
python3 melden.py "Halle 2 gesperrt" "Das Training heute fällt aus." "Schwimmen"
```

## Grenzen

- `title` hat höchstens 80 Zeichen, `body` 300. `url` ist ein Pfad in clubforge, etwa `/termin/<id>`; das ist auch der Weg zu einer
  Seite deines Plugins: `/erweiterung/<plugin>/<seite>`.
- Höchstens 6 Mitteilungen je Stunde, davon an den ganzen Verein 2 am Tag. Danach kommt `429 notify_limit` mit der Kopfzeile `Retry-After`.
- Derselbe Text binnen einer Stunde geht nur einmal hinaus. Die Antwort enthält dann `"duplicate": true`.
- **Geht es um einen Termin?** Steht in `rudel_ids` etwas, sag es nur diesen Gruppen. An den ganzen Verein erfahren sonst Leute davon, die den Termin in
  der App nicht sehen ([warum](../datenschutz.md#nicht-mehr-zeigen-als-die-app)).
- Jede Person kann Mitteilungen in ihren Einstellungen abschalten, auch für ein einzelnes Plugin. Verlass dich bei Wichtigem nicht allein darauf.
