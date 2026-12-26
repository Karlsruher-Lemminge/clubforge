# Schnellstart Dienst

Ein **Dienst** ist ein Programm auf deinem Server, das zu einem Plugin gehört. Dieser hier schreibt eine Karte „Nächste Termine“ unter
„Verein“ und speichert für jede Person einen eigenen Merkzettel. Er braucht nur Python, keine weiteren Pakete.

**Dauer:** etwa 15 Minuten für die Karte, mit öffentlichem Server etwa 30. **Vorher:**
[Integrationen einschalten](README.md#einmal-vorbereiten-integrationen-einschalten).

## Was geht von wo?

| | Vom eigenen Rechner | Mit öffentlicher https-Adresse |
|---|---|---|
| Karte schreiben, Termine lesen, Mitteilungen senden | ja | ja |
| Ereignisse empfangen (Webhooks) | nein | ja |
| Seite des Plugins spricht mit dem Dienst | nein | ja |

clubforge ruft Dienste nur über `https` auf Port 443 und nur unter öffentlichen Adressen auf. `localhost` und Adressen im Heimnetz gehen nicht, auch
nicht zum Testen. Einzige Ausnahme: Betreibt ihr den Server von clubforge selbst, kann der Dienst als
[Container daneben](../betrieb.md#dienst-neben-clubforge) laufen, ohne eigene Adresse und Zertifikat.

## 1. Vorlage kopieren

Im Ordner dieses Repos:

```sh
cp -R plugins/vorlagen/dienst ~/mein-dienst
python3 scripts/plugin.py pack ~/mein-dienst/paket
```

**Erwartet:** `Gepackt: …merkzettel-1.0.0.zip`, im aktuellen Ordner. Darin ist nur `paket/`. Der Rest von `mein-dienst` läuft bei dir und wird nie hochgeladen.

## 2. Hochladen und freigeben

1. **Verwaltung › Plugins**, **Plugin hochladen**, die ZIP-Datei wählen.
   **Erwartet:** „Merkzettel 1.0.0 hochgeladen. Es wartet auf deine Freigabe.“
2. Unter **Rechte** steht **Pflicht** bei Termine lesen. Der Dienst sieht damit alle Termine außer privaten und denen nur an private Gruppen.
3. Wähle **Im ganzen Verein**, sonst darf der Dienst keine Karte für alle schreiben.
4. **Adresse des Dienstes:** deine öffentliche Adresse, zum Beispiel `https://dienst.example.org`. Hast du noch keine, trage genau dieses Beispiel ein.
5. **Freigeben und aktivieren**.

**Erwartet:** „Merkzettel ist aktiv.“ und zwei Kästen: **Neues Token des Dienstes** (`cfi_…`) und **Neues Geheimnis für Webhooks** (`whsec_…`). Beide siehst
du nur jetzt.

## 3. Zugang eintragen

Lege `~/mein-dienst/dienst.env` an:

```sh
CLUBFORGE_URL=https://app.example.org
CLUBFORGE_TOKEN=cfi_…
CLUBFORGE_SECRET=whsec_…
```

`CLUBFORGE_URL` ist die Adresse, unter der Mitglieder clubforge öffnen, ohne Schrägstrich am Ende.

```sh
cd ~/mein-dienst
chmod 600 dienst.env
```

Diese Datei gehört in kein Git-Repo und in keine Mail.

## Ohne öffentliche Adresse

Schreibe die Karte einmal von deinem Rechner aus:

```sh
set -a; . ./dienst.env; set +a
python3 dienst.py karte
```

**Erwartet:** „Karte geschrieben. In clubforge steht sie unter „Verein“.“ Öffne **Verein › Apps**: Dort steht „Nächste Termine“, auch auf dem
Handy. Auf „Heute“ erscheinen nur Karten mit Knopf oder für eine einzelne Person. Auf der Karte stehen nur Termine für den ganzen Verein, nicht die einzelner Gruppen: Die Karte
sehen alle. Gibt es keine solchen, steht dort „Gerade steht nichts an.“

Damit hast du ein vollständiges Plugin. Soll die Karte aktuell bleiben, starte den Befehl regelmäßig, etwa mit cron.

`CERTIFICATE_VERIFY_FAILED` heißt: Dein Testverein hat ein selbst signiertes Zertifikat. Zeige Python dessen Stammzertifikat mit
`export SSL_CERT_FILE=/pfad/zum/stammzertifikat.pem`. Schalte die Prüfung nicht ab.

## Mit öffentlicher Adresse

1. Kopiere `mein-dienst` ohne `paket/` auf deinen Server und starte dort:

   ```sh
   set -a; . ./dienst.env; set +a
   python3 dienst.py start
   ```

   **Erwartet:** „Dienst läuft auf http://127.0.0.1:8080“.

2. Davor gehört ein Webserver mit Zertifikat. Mit [Caddy](https://caddyserver.com) genügt diese `Caddyfile`:

   ```text
   dienst.example.org {
       reverse_proxy 127.0.0.1:8080
   }
   ```

   **Erwartet:** `curl -i https://dienst.example.org/zettel` antwortet mit `401`. Das ist richtig, denn du hast kein Token mitgeschickt.

3. Hattest du bei der Freigabe nur das Beispiel eingetragen: Unter **Verwaltung › Plugins** auf das Plugin tippen, **Rechte und Zuordnung** aufklappen, **Adresse des Dienstes** ändern, **Rechte und Zuordnung
   speichern**. Auf einem anderen Host bekommst du dabei **neues Token und neues Geheimnis**, die alten gelten sofort nicht mehr. Trage sie in `dienst.env` ein
   und starte den Dienst neu.

4. Unter **Einstellungen** bei **Adresse des Dienstes für die Seite** dieselbe Adresse eintragen, **Einstellungen speichern**.

5. Lade clubforge neu und öffne **Merkzettel** unter **Apps** (Seitenleiste, am Handy unter **Verein**), dann **Meinen Merkzettel öffnen** und **Zustimmen**. Schreibe etwas und tippe auf
   **Speichern**.
   **Erwartet:** „Merkzettel: Gespeichert“. Nach dem Neuladen ist der Text noch da, ein anderes Konto sieht ihn nicht.

6. Sage bei einem Termin zu, der auf der Karte steht.
   **Erwartet:** Nach wenigen Sekunden steht auf der Karte eine Zusage mehr.

7. Widerrufe unter **Ich › Plugins** mit **Alles widerrufen**.
   **Erwartet:** Der Dienst löscht deinen Zettel. Öffnest du die Seite noch einmal, fragt clubforge neu, und der Zettel ist leer.

Damit der Dienst einen Neustart übersteht, richte ihn als Systemdienst ein: [Betrieb › Dienst betreiben](../betrieb.md#dienst-betreiben).

## So hängt es zusammen

| Im Code | Aufgabe |
|---|---|
| `clubforge_api.py`: `api()` | ruft clubforge mit dem Token des Dienstes auf |
| `clubforge_api.py`: `webhook_ok()` | prüft, ob ein Ereignis wirklich von clubforge kommt und frisch ist |
| `clubforge_api.py`: `person()` | prüft das Token der Seite und liefert die Kennung der Person (`sub`) |
| `dienst.py`: `handle()` | reagiert auf Ereignisse und löscht, was gelöscht werden muss |

**Vertraue nie einer Kennung, die die Seite selbst mitschickt.** Nur was in einem geprüften Token steht, stammt von clubforge.

## Wie weiter?

- [Der Dienst reagiert auf Zusagen](../rezepte/auf-zusagen-reagieren.md), [Benachrichtigung senden](../rezepte/benachrichtigung-senden.md)
- [Daten bei Widerruf und Austritt löschen](../rezepte/daten-loeschen.md): Pflicht, sobald du etwas zu Personen speicherst
- Nachschlagen: [Dienst](../referenz/dienst.md), [Webhooks](../referenz/webhooks.md), [Grenzwerte](../referenz/grenzwerte.md)
