# Wartung und Hinweise

Wer den Server für längere Zeit herunterfährt (Update, Umzug, Hardware), kündigt das vorher an. Die Apps synchronisieren das
Wartungsfenster, zeigen ab 48 Stunden vorher einen Hinweis und während der Wartung „Wartungsarbeiten im Gange, voraussichtlich bis
…“, auch ohne Verbindung. Lokale Daten bleiben lesbar, Zusagen und Nachrichten warten in der Warteschlange; niemand wird abgemeldet.
Ist der Server aus, antwortet Caddy für die API mit einer 503-Antwort und `Retry-After`, die Web-App selbst bleibt erreichbar.

## In der App

**Verein › Verwaltung › Wartung und Hinweise** (nur Vereins-Admins, Web-App):

- **Wartungsfenster** mit Beginn, Ende und Text anlegen (Schnellwahl: heute Abend, morgen früh), ändern, vorzeitig beenden oder absagen; auf Wunsch mit Eintrag in der Glocke
  für alle Mitglieder.
- **Systemhinweise** für alle: Text, Stufe Info oder Warnung, optional mit Ablauf. Sie erscheinen als Banner in der App, bis
  sie ablaufen oder entfernt werden.

Jede Änderung steht im Protokoll des Admin-Bereichs.

## Auf dem Server

```bash
cd /opt/clubforge/deploy
sudo -u clubforge ./maintenance.sh add --start "2026-10-20 22:00" --end "2026-10-20 23:00" --message "Umzug auf neuen Server"
sudo -u clubforge ./maintenance.sh list
sudo -u clubforge ./maintenance.sh close <id>    # vorzeitig beenden
sudo -u clubforge ./maintenance.sh cancel <id>   # absagen
sudo -u clubforge ./maintenance.sh extend <id> --minutes 30   # verlängern
```

Zeiten gelten in der Vereinszeit (Europe/Berlin); `now`, `+10m` und `+2h` gehen auch. `--notify` schreibt allen Mitgliedern
zusätzlich einen Eintrag in die Glocke; ändert sich das Fenster oder wird es abgesagt, wird dieser Eintrag aktualisiert.
`--by E-MAIL` (vor dem Befehl) trägt die Ankündigung im Namen dieser Vereins-Admin-Person
ein, sonst im Namen der ersten aktiven. Der Stack muss dafür laufen.

Herunterfahren erst zum Beginn: Bis dahin arbeitet der Server normal.

## Bei Updates

`update.sh --announce 10m` legt vor dem Update ein Fenster ab „jetzt + 10 Minuten“ an (30 Minuten lang, einstellbar mit
`--announce-window 1h`), wartet so lange, damit die Geräte es bekommen, und beendet es nach einem erfolgreichen Update. Schlägt
das Update fehl, verlängert es das Fenster um 30 Minuten und nennt die Befehle zum Beenden oder weiteren Verlängern. Geräte, die
in der Wartezeit nicht online waren, sehen nur die übliche Offline-Anzeige. Mehr zu Updates: [Updates und Versionen](updates.md).
