# Karten

Strecken (GPX) und Vereinsorte zeigt die App auf einer Karte: Strecke mit Start, Ziel und Höhenprofil, Ort mit Marker und
„Route planen“. Die Karte kommt **vom eigenen Server**: eine Datei mit OpenStreetMap-Vektorkacheln
([Protomaps-Basemap](https://docs.protomaps.com/basemaps/downloads)) für die Region des Vereins, dazu Schriften und Symbole.
Kein fremder Kartendienst sieht IP-Adressen oder Kartenausschnitte der Mitglieder.

Karten sind **optional**. Ohne sie zeigt die App Strecken als Linie ohne Hintergrund und bei Orten nur „Route planen“;
das Instanz-Manifest meldet dann `maps: false`.

## Region laden

```bash
cd /opt/clubforge/deploy
./maps.sh --region bw --dry-run      # nur Größe ermitteln, lädt nichts
./maps.sh --region bw                # laden und einschalten
```

`maps.sh` holt mit dem `pmtiles`-Werkzeug (Container `protomaps/go-pmtiles`, per Digest gepinnt) nur den gewünschten
Ausschnitt aus dem aktuellen Protomaps-Build, ohne die ganze Weltkarte herunterzuladen. Schriften und Symbole kommen aus
`protomaps/basemaps-assets` (fester Stand, mit Prüfsumme). Alles landet im Docker-Volume `maps-data`, die Kacheln als
`basemap-<Build>.pmtiles`; danach trägt das Skript `CF_MAPS_PMTILES` und `CF_MAPS_BUILD` in die `.env` ein und startet
die API neu. Die App zeigt die Karte, sobald sie das
Manifest neu lädt (beim nächsten Start bzw. Neuladen der Seite).

| Region | Option | Volle Auflösung (Zoom 15) | Bis Zoom 14 (`--maxzoom 14`) |
|---|---|---|---|
| Baden-Württemberg | `--region bw` | 1,0 GB | 470 MB |
| Deutschland | `--region de` | 7,4 GB | 3,5 GB |
| Deutschland und Alpenraum | `--region de-alpen` | 9,9 GB | 4,9 GB |
| eine Stadt, z. B. 15 × 15 km | `--bbox 8.30,48.95,8.50,49.08` | 14 MB | 7 MB |

Gemessen mit `--dry-run` am Build vom 13.10.2026; Schriften und Symbole kommen mit etwa 14 MB dazu. Eigene Ausschnitte
gibt `--bbox` als `min_länge,min_breite,max_länge,max_breite` an (Dezimalgrad, abzulesen auf
[openstreetmap.org](https://www.openstreetmap.org) unter „Export“). Zoom 14 reicht für Strecken und Treffpunkte; erst ab Zoom 15 erscheinen
einzelne Hausnummern und kleine Wege schärfer (die App vergrößert Zoom 14 sonst nur). Den Platz auf dem Server prüft
`check.sh` (Abschnitt „Platte“).

Weitere Optionen: `--build JJJJMMTT` (bestimmter Protomaps-Build statt des neuesten), `--force` (vorhandene Karte
ersetzen), `--remove` (Karte entfernen, die App zeigt wieder Linien ohne Hintergrund).

## Aktualisieren

OpenStreetMap ändert sich laufend; **halbjährlich** dieselbe Region neu laden reicht:

```bash
./maps.sh --region bw --force
```

Der neue Ausschnitt entsteht neben dem alten unter eigenem Namen (`basemap-<Build>.pmtiles`); erst nach dem Umschalten
der `.env` und dem Neustart der API löscht das Skript die alte Datei. Die Karte bleibt währenddessen nutzbar, und Geräte
sehen nach dem Wechsel eine neue Adresse statt alter Teilstücke aus dem Cache.
`update.sh` lässt die Kacheln unberührt, sie überstehen jedes Update. In die Backups gehen sie nicht ein (sie lassen sich
jederzeit neu laden): Nach einer Wiederherstellung auf einem neuen Server meldet `check.sh` die fehlende Kacheldatei;
`maps.sh` mit derselben Region erneut ausführen. Bis dahin zeigt die App Linien ohne Hintergrund.

## Prüfen

`check.sh` zeigt im Abschnitt „Karten“, ob die Kacheldatei erreichbar ist und Teilanfragen (HTTP-Range) beantwortet. Ohne
geladene Karte steht dort ein Hinweis, kein Fehler.

## Namensnennung

Die Kartendaten stehen unter der [Open Database License](https://www.openstreetmap.org/copyright). Die App zeigt auf jeder
Karte sichtbar „© OpenStreetMap-Mitwirkende“ mit Link auf die Lizenzseite; das Feld lässt sich nicht ausblenden. Mehr ist
für den Verein nicht zu tun.

## Was öffentlich ist

Kacheln, Schriften und Symbole liegen unter `https://<app-domain>/maps/` **ohne Anmeldung**, wie die Web-App selbst. Sie
enthalten nur allgemeine OpenStreetMap-Daten der Region, nichts über den Verein. Strecken und Orte des Vereins kommen nie
von dort, sondern wie alle anderen Inhalte über die Synchronisierung mit Rechteprüfung.

## Nur vom eigenen Server

`CF_MAPS_PMTILES` und `CF_MAPS_ASSETS` nehmen nur Pfade auf dem eigenen Server (`/maps/…`). Eine volle Adresse, etwa ein
CDN, lehnt der Server ab: Die API schreibt beim Start „Karte abgeschaltet“ ins Log und die App zeigt Strecken ohne
Hintergrund. Grund: Jede Kartenansicht lädt Kacheln; von einem fremden Server kämen dort die IP-Adressen der Mitglieder
und die angesehenen Gegenden an.

## Warum ein Volume und kein Object Storage

Die Spec sah die Datei zunächst im Object Storage (SPEC.md § 8.8). Sie liegt jetzt in einem Volume, das Caddy direkt
ausliefert:

- Die Karte lädt pro Ansicht viele kleine Teilstücke derselben Datei (Range-Requests). Vorsignierte S3-Adressen gelten
  einzeln und kurz; ein öffentlicher Bucket nur für Kacheln wäre ein zweiter, eigens abzusichernder Zugang.
- Karten bleiben unabhängig von Anhängen: Ein Verein kann Karten ohne Object Storage nutzen und umgekehrt.
- Caddy beantwortet Range-Requests selbst, mit Cache-Kopfzeilen; es braucht keinen weiteren Dienst.

Der Preis ist Platz auf der Server-Platte (siehe Tabelle). Für Deutschland mit Alpenraum in voller Auflösung braucht es
etwa 10 GB.

## Offline

Kacheln werden nicht auf die Geräte synchronisiert. Ohne Verbindung zeigt die App Strecken als Linie ohne Hintergrund,
Kennzahlen und Höhenprofil bleiben wie bisher offline lesbar.

## In den Apps

Im Browser zeichnet `maplibre-gl` die Karte, in den Apps für iOS und Android MapLibre Native. Die nativen Apps brauchen
dafür einen neuen App-Build; ältere App-Versionen zeigen weiter die Linie ohne Hintergrund.
