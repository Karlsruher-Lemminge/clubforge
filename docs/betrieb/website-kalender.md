# Kalender für die Website

Die Website des Vereins zeigt die kommenden Termine, ohne Anmeldung und ohne Programmieren. Dazu kommt ein Kalender-Abo, das alle in ihr
eigenes Kalenderprogramm holen können. Ohne eingerichteten Kalender ist nichts öffentlich.

## Einrichten

1. Verwaltung › Kalender für die Website › „Neuer Kalender“: Überschrift und Zeitraum (30 bis 365 Tage) wählen, bei Bedarf Gruppen
   ankreuzen. Unter dem Formular steht eine Vorschau.
2. „Kalender anlegen“. Danach stehen dort einmalig der Code zum Einbetten, das Kalender-Abo und der direkte Link. clubforge speichert nur
   eine Prüfsumme und kann sie später nicht noch einmal zeigen; geht etwas verloren, gibt es über „Neuer Code und neue Links“ Ersatz.
3. Den Code auf der Website als HTML einfügen (in Baukästen heißt der Block meist „HTML“, „Einbetten“ oder „Code“):

   ```html
   <iframe src="https://app.verein.example.org/embed/calendar/…" title="Unsere Termine" loading="lazy" style="width:100%;height:600px;border:0"></iframe>
   ```

   Die Höhe (`600px`) lässt sich dort ändern; was nicht hineinpasst, scrollt im Rahmen.

| Einstellung | Wirkung |
| --- | --- |
| Nur Termine der gewählten Gruppen | Lässt Termine für den ganzen Verein weg, etwa für die Seite einer Abteilung. Braucht mindestens eine Gruppe. |
| Farben | „Wie das Gerät“ folgt der Einstellung der Besuchenden. Ist die Website immer hell, passt „Hell“ besser. |
| Nur auf diesen Websites einbetten | Andere Websites zeigen den Rahmen dann leer. Mit und ohne `www.` gilt beides. Direkter Link und Kalender-Abo gehen immer. |
| `?lang=de` oder `?lang=en` an der Adresse | Feste Sprache; sonst gilt die des Browsers |

## Was dort steht und was nicht

Welche Termine erscheinen, entscheidet dieselbe Regel wie beim [Bildschirm im Vereinsheim](bildschirm.md).

| Steht dort | Steht nie dort |
| --- | --- |
| Termine für den ganzen Verein, abschaltbar | Termine privater Gruppen und solche nur für Eingeladene |
| Termine der angekreuzten Gruppen | Namen, Verantwortliche, Zusagen, Gäste, Teilnehmerzahlen |
| Titel, Zeit, Gruppe und Abteilung, Absage | Beschreibungen, Notizen, Anhänge, Gründe einer Absage |
| Name des Orts, abschaltbar | Links, Koordinaten und Videotreffen, auch wenn sie im Feld „Ort“ stehen |

**Titel und Ort liest das ganze Internet.** Ein Termin für den ganzen Verein mit dem Titel „Geburtstag von …“ oder einer Privatadresse als
Ort steht dann auf der Website. Solche Termine besser nur an eine Gruppe richten, die nicht angekreuzt ist.

Wird eine Gruppe später privat, fehlen ihre Termine beim nächsten Abruf. Gezeigt werden höchstens 500 Termine.

## Abschalten und erneuern

- **Schalter neben dem Namen:** Der Link antwortet sofort wie einer, den es nie gab. Wieder eingeschaltet gilt derselbe Code weiter.
- **„Neuer Code und neue Links“:** Der alte Code und das alte Abo enden, die Website braucht den neuen.
- **„Entfernen“:** Der Kalender ist weg.

Browser dürfen die Seite fünf Minuten zwischenspeichern, so lange kann sie dort noch stehen. Kalenderprogramme fragen je nach Anbieter
stündlich bis täglich nach; was sie schon geholt haben, bleibt dort, bis sie das nächste Mal nachfragen. Jeder Schritt steht im Protokoll
der Verwaltung, der Link selbst nicht.

## Technisch

- Die Seite kommt fertig vom Server: ohne Skript, ohne Cookies, ohne Inhalte Dritter. Suchmaschinen nehmen sie nicht auf.
- `/embed/calendar/…` ist der einzige Teil von clubforge, den andere Websites einbetten dürfen. Steht vor Caddy ein eigener Reverse-Proxy,
  darf er dort kein `X-Frame-Options` ergänzen, sonst bleibt der Rahmen leer.
- Je Anschluss sind 120 Abrufe in der Minute erlaubt, danach antwortet der Server mit `429`.
- Ein Verein darf höchstens 20 Kalender anlegen.
