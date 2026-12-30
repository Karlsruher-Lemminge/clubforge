# Google Drive

Pläne und Listen aus Plugins legt clubforge auf Wunsch als PDF in einen Ordner im Drive des Vereins und hält sie dort aktuell. Gruppen können
einen Ordner bekommen, dessen Dateien sie in der App sehen. Alles hier ist freiwillig: Ohne Google-Konto öffnet das Plugin sein PDF selbst.

## Einrichten

Ihr braucht ein Google-Konto des Vereins, am besten in eurer Google-Workspace-Organisation, und Zugriff auf die
[Google Cloud Console](https://console.cloud.google.com/).

1. **Eigenes Konto anlegen,** etwa `clubforge@mein-verein.example`. clubforge kann alles lesen und ändern, was dieses Konto lesen und ändern
   kann. Nehmt deshalb kein persönliches und keines mit Admin-Rechten.
2. **Ordner freigeben.** Gebt dem Konto in Google Drive nur die Ordner oder geteilten Ablagen, in die abgelegt werden soll, mit der Rolle
   „Mitwirkender“ oder „Content-Manager“. „Content-Manager“ braucht es, wenn clubforge Dateien in einen anderen Ordner verschieben soll.
3. **Projekt und API.** In der Cloud Console das Projekt der [Anmeldung mit Google](anmeldung.md#google-workspace-nur-konten-der-vereinsdomain)
   nehmen oder ein neues anlegen und unter „APIs und Dienste“ die **Google Drive API** aktivieren.
4. **Zustimmungsbildschirm.** Nutzertyp **Intern**, dann verlangt Google keine Prüfung. Unter „Datenzugriff“ den Bereich
   `https://www.googleapis.com/auth/drive` hinzufügen. Ohne Workspace gibt es „Intern“ nicht: Als „Extern“ im Status „Test“ läuft die
   Verbindung nach sieben Tagen ab. Melden sich über dasselbe Projekt auch Mitglieder mit privaten Google-Konten an (Nutzertyp „Extern“,
   veröffentlicht), tragt den Bereich nicht unter „Datenzugriff“ ein: Google verlangt sonst eine Prüfung der ganzen App.
5. **Client.** Beim vorhandenen Client der Anmeldung, oder bei einem neuen vom Typ **Webanwendung**, als weitere Weiterleitungs-URI
   eintragen: `https://app.mein-verein.example/api/v1/drive/callback`. clubforge zeigt eure Adresse an.
6. **Einschalten.** Verwaltung › Module › **Google Drive**.
7. **Verbinden.** Im Browser unter Verwaltung › **Google Drive** „Google-Konto verbinden“ drücken und mit dem Konto aus Schritt 1 zustimmen.
8. **Ordner wählen.** Auf derselben Seite steht jede Art von Dokument, die ein eingeschaltetes Plugin mitbringt. Zu jedem Ordner seht ihr
   vorher, wer ihn öffnen kann.
9. **Ordner für Gruppen,** wenn ihr mögt: auf derselben Seite unter „Ordner für Gruppen“. Dafür reicht dem Konto die Rolle „Betrachter“.

Ein Unterordner darf `{Jahr}` und `{Gruppe}` enthalten, etwa `Pläne/{Jahr}`. `{Gruppe}` ist die private Gruppe des Plugins und bleibt sonst
leer. clubforge legt fehlende Ordner an.

## Was dabei gilt

- **Zugriff:** Den bestimmt allein der Ordner im Drive. clubforge gibt nichts frei und ändert keine Freigabe. Wer den Ordner öffnen kann, liest
  den Plan, auch ohne Zugang zum Plugin.
- **Wann:** zehn Minuten nach der letzten Änderung, spätestens nach einer Stunde. Eine als fertig markierte Fassung kommt sofort und zusätzlich
  mit Datum im Namen, diese Datei ändert sich nicht mehr.
- **Dieselbe Datei:** clubforge ersetzt den Inhalt. Verschobene Dateien wandern beim nächsten Ablegen zurück, gelöschte entstehen neu.
- **Änderungen im Drive** gehen beim nächsten Ablegen verloren. Geändert wird im Plugin.
- **Namen:** Wer anonymisiert wird, verschwindet beim nächsten Ablegen aus dem PDF. Ältere Fassungen im Versionsverlauf von Google und Dateien
  mit Datum bleiben, die löscht ihr im Drive.
- **Speicherung:** Client-Geheimnis und Zugang liegen verschlüsselt in der Datenbank. „Trennen“ widerruft den Zugang bei Google und löscht ihn
  hier. Dateien und gewählte Ordner bleiben.

## Dateien einer Gruppe

Hat eine Gruppe einen Ordner, bekommt sie den Reiter „Dateien“ mit Suche. Im Chat und in der Beschreibung eines Termins lässt sich eine Datei
daraus als Link einfügen.

- **Wer sieht was:** Alle in der Gruppe sehen alles im Ordner und in seinen Unterordnern, auch ohne Google-Konto und auch dann, wenn sie den
  Ordner in Google nicht öffnen dürften. Unterordner mit eingeschränktem Zugriff bleiben verborgen. Wer die Gruppe verlässt, sieht nichts mehr.
- **Nur lesen:** Die App lädt Dateien herunter, ändert aber nichts. Google-Dokumente kommen als PDF. Formulare und Dateien über 50 MB öffnen nur
  in Google, dort gelten die Rechte im Drive. Das gilt auch für eingefügte Links.
- **Nur online:** Die Liste kommt jedes Mal frisch von Google, clubforge speichert keine Kopie.

## Wenn etwas nicht ankommt

Der Grund steht unter Verwaltung › Google Drive beim Konto oder beim Dokument. clubforge versucht es von selbst weiter.

| Meldung | Abhilfe |
| --- | --- |
| `invalid_grant` oder „Die Verbindung zu Google gilt nicht mehr“ | „Neu verbinden“. Häufig wurde das Passwort geändert oder der Zugang im Google-Konto entfernt. |
| Ordner gibt es nicht, ist gelöscht oder nicht gefunden | Der Ordner wurde gelöscht, oder das Konto hat dort keinen Zugang mehr. Ordner neu wählen oder freigeben. |
| „Google Drive API has not been used … or it is disabled“ | Die Drive API ist im Projekt nicht aktiviert (Schritt 3). |
| „… storage quota …“ | Der Speicher des Kontos oder der Ablage ist voll. |

Was an Google geht: [Datenschutz](datenschutz.md#google-drive). Für Plugins: [Plan als PDF ablegen](../plugins/rezepte/plan-als-pdf.md).
