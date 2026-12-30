# Assistenten verbinden

Für Mitglieder. Danach kannst du deinen Assistenten nach Terminen und Neuigkeiten fragen und, wenn du willst, zu- und absagen lassen.

## Vorher

1. Dein Verein hat das freigegeben. Schau unter **Ich › Zugriff für Programme** nach: Fehlt der Eintrag oder steht dort, dass der Verein den
   Zugriff ausgeschaltet hat, ist das Modul aus. Steht dort,
   dass der Verein dir den Zugriff nicht freigibt, wende dich an die Vereins-Admins.
2. Du weißt, wohin deine Daten gehen: **Was der Assistent liest, verarbeitet sein Anbieter.** Mehr unter
   [Sicherheit und Datenschutz](sicherheit.md).
3. Du kennst die Adresse. Sie besteht aus der Adresse deiner Vereins-App und `/mcp`, zum Beispiel `https://verein.example.org/mcp`. Unter
   **Ich › Zugriff für Programme** steht sie zum Kopieren; fehlt sie dort, sind Assistenten ausgeschaltet.

## Claude im Web, auf dem Rechner und auf dem Handy

Der Connector gehört zu deinem Claude-Konto. Richte ihn im Browser ein. Die
Schritte stammen aus der [Anleitung von Claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
(Stand Dezember 2026); die Bezeichnungen können sich ändern.

1. Öffne in Claude die [Seite der Connectors](https://claude.ai/customize/connectors) und wähle **+ Add**, dann **Add custom connector**.
2. Trage die Adresse `https://verein.example.org/mcp` ein und wähle **Continue**. Unter **Sign-in method** nimm
   **OAuth**, dann **Add**.
3. Claude öffnet clubforge. Melde dich an wie immer. Ist deine letzte Anmeldung älter als 10 Minuten, fragt clubforge noch einmal.
4. clubforge zeigt, **wer** zugreifen will und **wohin** es zurückgeht. Prüfe beides.
5. Wähle, was der Assistent darf. Vorausgewählt ist nur **Lesen**. Drücke **Erlauben**.
6. Schalte den Connector im Gespräch ein: **+**, dann **Connectors**.

Über die neue Verbindung bekommst du eine Mail und einen Eintrag in der Glocke. Kam sie nicht von dir, trenne sie sofort.

Im kostenlosen Tarif erlaubt Claude einen eigenen Connector. In einem Team- oder Enterprise-Konto trägt ihn zuerst jemand mit
Verwaltungsrecht bei Claude ein, danach verbindet sich jede Person selbst.

## Claude Code

### Mit einem Key

Das geht immer, wenn dein Verein Assistenten zulässt.

1. Lege unter **Ich › Zugriff für Programme** einen Key an (**Schlüssel anlegen**). Zum Fragen genügt **Lesen**.
2. Trage den Server ein:

```bash
claude mcp add --transport http verein https://verein.example.org/mcp --header "Authorization: Bearer cfk_…"
```

3. Prüfe mit `claude mcp list`, ob die Verbindung steht.

Der Key steht dann in der Konfiguration von Claude Code auf deinem Rechner. In einer Datei `.mcp.json`, die du mit anderen teilst, hat er
nichts verloren. Dort geht eine Variable:

```json
{
  "mcpServers": {
    "verein": {
      "type": "http",
      "url": "https://verein.example.org/mcp",
      "headers": {"Authorization": "Bearer ${CLUBFORGE_KEY}"}
    }
  }
}
```

### Über die Anmeldeseite

Dieser Weg ist mit Claude Code noch nicht erprobt; nimm einen Key. Voraussetzung wäre, dass Vereins-Admins **Programme auf dem eigenen
Gerät zulassen** und den Server eintragen, unter dem sich das Programm ausweist. Fehlt eines davon, sagt es die Seite, die sich öffnet.

## Andere Assistenten

Jeder Assistent, der entfernte MCP-Server über Streamable HTTP kennt, kann sich verbinden. Lässt er eine eigene Kopfzeile zu, nimm einen
Key: `Authorization: Bearer cfk_…`. Für die Anmeldeseite muss der Verein den Anbieter zulassen, und der Anbieter muss das Verfahren
beherrschen, das im [Protokoll](protokoll.md) steht.

## Ausprobieren

- „Welche Termine habe ich diese Woche?“
- „Wo fehlt noch meine Antwort?“
- „Was gibt es Neues im Verein?“
- Mit **Schreiben**: „Sag für das Training am Dienstag zu.“

Will der Assistent etwas ändern, das andere betrifft, soll er dir zuerst eine Vorschau zeigen. Lies sie, bevor du Ja sagst.

## Trennen

Unter **Ich › Zugriff für Programme** steht jede Verbindung und jeder Key mit der letzten Benutzung. **Trennen** oder **Widerrufen** wirkt
sofort. Entferne den Connector danach auch beim Assistenten.

Eine Verbindung endet außerdem,

- wenn du sie 90 Tage nicht benutzt,
- wenn der Verein den Assistenten aus seiner Liste nimmt, Programme auf dem eigenen Gerät abschaltet oder dich trennt,
- wenn ihr Token zum Erneuern ein zweites Mal auftaucht, siehe [Sicherheit](sicherheit.md#wie-der-zugang-geschützt-ist),
- mit **Alle Sitzungen beenden** durch einen Vereins-Admin, mit Austritt, App-Sperre und dem Löschen deines App-Kontos.

Höchstens 10 Assistenten können gleichzeitig verbunden sein. Was der Anbieter schon gelesen hat, holt das Trennen nicht zurück.
