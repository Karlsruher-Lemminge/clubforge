# Videotreffen

Links von Google Meet, Teams, Zoom, Jitsi, Webex oder einem eigenen Server fügt jede Person, die einen Termin anlegen darf, ohne
Einrichtung ein: beim Termin unter „Wo“ in das Feld „Videotreffen“, als Link oder als ganze Einladung.

Mit einem verbundenen Google-Konto steht dort zusätzlich **„Google Meet erstellen“**. Dieser Teil ist freiwillig.

## Google-Konto verbinden

Ihr braucht ein Konto eurer Google-Workspace-Organisation und Zugriff auf die [Google Cloud Console](https://console.cloud.google.com/).
Nehmt ein Konto des Vereins, kein persönliches: Ihm gehören die Treffen.

1. **Projekt wählen.** Wenn ihr die [Anmeldung mit Google](anmeldung.md#google-workspace-nur-konten-der-vereinsdomain) schon nutzt, das
   Projekt von dort, sonst ein neues.
2. **API aktivieren.** Unter „APIs und Dienste“ die **Google Meet REST API** aktivieren.
3. **Zustimmungsbildschirm.** Nutzertyp **Intern**, dann verlangt Google keine Prüfung. Unter „Datenzugriff“ den Bereich
   `https://www.googleapis.com/auth/meetings.space.created` hinzufügen.
4. **Client.** Beim vorhandenen Client der Anmeldung, oder bei einem neuen vom Typ **Webanwendung**, als weitere
   Weiterleitungs-URI eintragen: `https://app.mein-verein.example/api/v1/meet/callback`. clubforge zeigt eure Adresse an.
5. **Verbinden.** Im Browser unter Verwaltung › **Videotreffen** „Google-Konto verbinden“ drücken und bei Google mit dem Konto des
   Vereins zustimmen. Ohne Google-Anmeldung fragt die Seite vorher nach Client-ID und Client-Geheimnis.

## Was dabei gilt

- **Rechte:** clubforge darf nur Treffen anlegen und die selbst angelegten sehen. Kalender, Mail und andere Treffen des Kontos bleiben
  verschlossen. Teilnehmende oder Aufzeichnungen liest clubforge nicht.
- **Zugang:** Wer den Link hat, kommt ohne Anklopfen hinein. Das Vereinskonto sitzt in keinem Treffen und könnte niemanden hereinlassen.
  Verbietet eure Organisation offene Treffen, lehnt Google ab.
- **Wer:** alle, die Termine anlegen dürfen, höchstens 20 Treffen je Person und Tag. Eine Serie hat einen Link für alle Termine.
- **Co-Hosts:** Wer für den Termin verantwortlich ist, wird im Treffen Co-Host, bei Serien auch die Vertretung für einen einzelnen Termin.
  Das gilt auch für Treffen, die clubforge früher angelegt hat, und folgt Änderungen meist innerhalb einer Minute. Eingetragen wird die Adresse der
  Google-Anmeldung, sonst eine Adresse in der Domain des Vereinskontos, sonst die erste hinterlegte. Lehnt Google jemanden ab, steht das
  unter Verwaltung › Videotreffen. Einen Tag nach dem letzten Termin werden die Co-Hosts wieder ausgetragen. Damit Google Co-Hosts zulässt,
  schaltet clubforge im Raum die Moderation ein; Chat, Reaktionen und Bildschirm bleiben für alle frei. Eingefügte Links anderer Konten
  bleiben unberührt. Steht derselbe Link an mehreren Terminen, sind die Verantwortlichen aller dieser Termine Co-Host.
- **Speicherung:** Client-Geheimnis und Zugang liegen verschlüsselt in der Datenbank. „Trennen“ widerruft den Zugang bei Google und löscht
  ihn hier; vorhandene Links gelten weiter.

Lehnt Google etwas ab, steht der Grund auf derselben Seite. Häufig: Die Meet-API ist im Projekt nicht aktiviert, oder der Zugang wurde
im Google-Konto entfernt; dann hilft „Neu verbinden“.

Wo der Link überall steht und wo nicht: [Datenschutz](datenschutz.md#videotreffen).
