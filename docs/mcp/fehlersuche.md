# Fehlersuche

Such nach dem Satz, den du siehst. Die Codes in Klammern helfen beim Nachschlagen unter
[Gemeinsame Regeln](../api/regeln.md#codes-der-persönlichen-api-und-des-mcp-servers).

## Zuerst prüfen

Diese beiden Aufrufe zeigen meist, woran es liegt. Setze die Adresse deines Vereins ein:

```bash
# Dürfen sich Assistenten verbinden? 200: ja. 404: Modul oder Schalter ist aus
curl -i https://verein.example.org/.well-known/oauth-protected-resource/mcp

# Geht der Key? 200 und eine Liste von Werkzeugen: ja
curl -i https://verein.example.org/mcp \
  -H "Authorization: Bearer $CLUBFORGE_KEY" -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" -H "MCP-Protocol-Version: 2025-11-25" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

## Beim Verbinden

| Auf der Seite steht | Ursache | Lösung |
|---|---|---|
| **Assistenten sind ausgeschaltet** | Modul oder Schalter ist aus | Vereins-Admins: [Einschalten](verwalten.md#einschalten-in-fünf-schritten) |
| **Assistent nicht zugelassen** | Der Server unten auf der Seite steht nicht auf der Liste | Vereins-Admins: diesen Server eintragen, wenn sie ihm vertrauen |
| **Programme auf deinem Gerät sind nicht zugelassen** | Der Assistent läuft auf dem Gerät, etwa Claude Code | mit Key verbinden oder den Schalter einschalten lassen |
| **Nicht freigegeben** | Der Verein gibt dir keines der gewünschten Rechte frei | Vereins-Admins fragen |
| **Assistent nicht erreichbar** | Der Server von clubforge konnte die Angaben des Assistenten nicht abrufen | später noch einmal; Betrieb: ausgehend `https` erlauben |
| **Das hat nicht geklappt**, **Verbindung abgelehnt** | Die Anfrage des Assistenten ist fehlerhaft, oder er will an eine fremde Adresse zurück | beim Assistenten neu starten; bleibt es, liegt der Fehler dort |
| **Zu viele Verbindungen** | Schon 10 Assistenten verbunden | einen trennen |
| **Seite nicht mehr gültig**, **Schon bestätigt** | Die Seite ist älter als 10 Minuten, deine Anmeldung hat sich geändert, oder sie wurde schon benutzt | beim Assistenten neu starten |
| **Zu viele Versuche** | Zu oft in kurzer Zeit | ein paar Minuten warten |
| **Fast geschafft** | Du bist angemeldet, aber die Anfrage des Assistenten ist inzwischen verfallen | beim Assistenten neu starten |
| **Kein Zugang** | Dein App-Konto ist gesperrt oder gelöscht | Vereins-Admins fragen |

**clubforge fragt immer wieder nach der Anmeldung:** Dein Anmeldeweg meldet, dass du dich dort schon vor längerer Zeit angemeldet hast. Melde
dich beim Anbieter ab, oder nimm den Link per Mail.

**Der Assistent findet den Server nicht:** Die Adresse muss auf `/mcp` enden, und der Verein muss aus dem Internet erreichbar sein. Claude kennt
nur Port 443.

## Beim Benutzen

| Was passiert | Ursache | Lösung |
|---|---|---|
| Ein Werkzeug fehlt | Der Zugang hat das Recht nicht, der Verein gibt es nicht frei, oder das Modul ist aus | Rechte unter **Ich › Zugriff für Programme** ansehen; ein Recht dazu geht nur mit neuem Key oder neuer Verbindung |
| Der Assistent findet einen Termin nicht | Er ist privat, oder er liegt außerhalb des Zeitraums | in der App nachsehen; Privates bleibt draußen |
| „Dieser Key ist abgelaufen“ (`key_expired`) | Gültigkeit vorbei | neuen Key anlegen und eintragen |
| Plötzlich getrennt (`token_revoked`, `token_expired`) | Du oder ein Vereins-Admin hat getrennt, die Verbindung lag 90 Tage brach, oder der Verein hat den Anbieter entfernt | neu verbinden |
| Kein Zugriff mehr (`not_granted`, `mcp_off`, `module_disabled`) | Der Verein hat Rechte entzogen oder Assistenten ausgeschaltet | Vereins-Admins fragen |
| Bestätigen klappt nicht (`confirmation_invalid`) | Mehr als 5 Minuten vergangen, Eingabe verändert, oder jemand hat den Termin inzwischen geändert | neue Vorschau zeigen lassen |
| Code schon benutzt (`confirmation_used`) | Der erste Versuch kam an, nur die Antwort ging verloren | in der App nachsehen, nicht einfach wiederholen |
| Zu viele Anfragen oder Änderungen (`rate_limited`, `change_limit`, `preview_limit`) | Grenze je Minute oder Stunde erreicht | warten |
| Eine Serie lässt sich nicht ändern (`series_time`, `series_count`, `single_value`) | Das geht nur in der App | in der App ändern |

## Für den Betrieb

- **`401` trotz gültigem Key:** Ein vorgeschalteter Proxy entfernt die Kopfzeile `Authorization`, oder das Programm schickt sie nicht mit.
- **Statt JSON kommt eine Webseite:** Ein eigener Proxy leitet `/mcp` oder `/.well-known/oauth-*` nicht an die API weiter. Mit dem Caddyfile aus
  dem Repository ist das eingerichtet.
- **Metadaten nennen eine falsche Adresse:** Sie stammen aus der öffentlichen Adresse der Instanz, nicht aus der Anfrage. Stimmt sie nicht, prüfe
  die Adresse in der [Konfiguration](../betrieb/README.md).
- **`503` mit `maintenance`:** Der Server startet gerade neu oder wird gewartet.
