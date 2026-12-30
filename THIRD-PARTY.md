# Fremde Software, Schriften und Daten

clubforge selbst steht unter `AGPL-3.0-or-later` ([LICENSE](LICENSE)), das Plugin-SDK, die Vorlagen und Beispiele für Plugins unter MIT. Hier
steht, was wir mitliefern oder als eigenen Dienst starten. Alle übrigen Pakete nennen `pnpm-lock.yaml`, `server/uv.lock`
und `apps/desktop/src-tauri/Cargo.lock`; ihre Lizenztexte liegen den Paketen bei.

## Im Repo enthalten

| Was | Wo | Lizenz |
|---|---|---|
| Lato (Schrift) | `deploy/branding/`, `server/clubforge/fonts/`, `site/fonts/` | SIL OFL 1.1, Text jeweils daneben (`OFL*.txt`) |
| Fjalla One (Schrift) | `site/fonts/FjallaOne-400.woff2` | SIL OFL 1.1, Text in `site/fonts/OFL-FjallaOne.txt` |
| qrcode-generator 2.0.4 | `site/join/qrcode.js` | MIT, Text in `site/join/LICENSE-qrcode.txt` |
| YuNet (Modell, findet Gesichter in Profilbildern) | `server/clubforge/models/face_detection_yunet_2023mar.onnx` | MIT, Text in `server/clubforge/models/LICENSE-yunet.txt` |
| Änderungen am PowerSync Service | `scripts/powersync-patch/*.patch` | wie der PowerSync Service 1.27.2, siehe unten |

## In der App

| Was | Lizenz |
|---|---|
| Schriften Fjalla One, Lato, Atkinson Hyperlegible, Barlow Semi Condensed, Big Shoulders (`@expo-google-fonts/*`) | SIL OFL 1.1, die Pakete MIT |
| React, React Native, Expo | MIT |
| PowerSync SDKs (`@powersync/*`) | Apache-2.0 |
| wa-sqlite, op-sqlite | MIT |
| MapLibre GL JS | BSD-3-Clause |
| MapLibre React Native | MIT |
| Kartenstil Protomaps (`@protomaps/basemaps`) | BSD-3-Clause |
| Symbole von Lucide | ISC |

## Im Server-Image

| Was | Lizenz |
|---|---|
| Poppler (`pdftoppm`), PDF-Vorschau | GPL-2 oder GPL-3 (Debian-Paket `poppler-utils`) |
| FFmpeg, nur im Zusatz-Image `…-video` | GPL-2.0-or-later (Debian-Paket `ffmpeg`, mit `--enable-gpl` gebaut) |

Beide laufen als eigene Programme in eigenen Containern. Lizenztexte im Image unter `/usr/share/doc/<paket>/copyright`.

## Eigene Dienste, als fertige Images bezogen

| Dienst | Version | Lizenz |
|---|---|---|
| PowerSync Service | 1.27.2 | **FSL-1.1-ALv2** (siehe unten) |
| ParadeDB (PostgreSQL mit pg_search) | 0.26.1 | AGPL-3.0; PostgreSQL unter der PostgreSQL License |
| Caddy | 2.10.2 | Apache-2.0 |
| Zitadel, optional | 4.20.0 | AGPL-3.0, Anmeldeseite MIT |
| VaultS3, nur Testmodus | 4.4.77 | AGPL-3.0 |
| Mailpit, nur Tests | 1.29.0 | MIT |
| MongoDB, optional für große Vereine | 8.0.15 | SSPL-1.0 |
| rclone, für die Kopie der Backups | 1.75.2 | MIT |
| BusyBox, Hilfscontainer der Skripte | 1.37.0 | GPL-2.0 |
| go-pmtiles, lädt die Kartendaten | 1.31.2 | BSD-3-Clause |

**PowerSync Service:** Die benutzte Version 1.27.2 steht unter der Functional Source License (FSL-1.1-ALv2). Sie erlaubt
den eigenen Betrieb, aber kein konkurrierendes Angebot, und wird zwei Jahre nach Erscheinen zu Apache-2.0. Der
Hauptzweig des Projekts steht inzwischen unter Apache-2.0; das gilt nicht rückwirkend für 1.27.2.

## Auf Wunsch nachgeladen

| Was | Quelle | Lizenz |
|---|---|---|
| Kartendaten (`deploy/maps.sh`) | OpenStreetMap, aufbereitet von Protomaps | ODbL 1.0, Nennung „© OpenStreetMap“ steht in der Karte |
| Beispielstrecken (`server/clubforge/seed_routes.json`) | OpenStreetMap, berechnet mit BRouter | ODbL 1.0, © OpenStreetMap-Mitwirkende |
| Sprachmodell `multilingual-e5-small` (`deploy/embeddings.sh`) | Hugging Face (`intfloat`, quantisierte Fassung von `Xenova`) | MIT |

Marken und Logos gehören ihren Inhabern, das gilt auch für die Namen der Anmeldedienste.
