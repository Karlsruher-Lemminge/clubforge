# Nur für bestimmte Vereinsrollen

Es gibt drei Stufen. Welche du brauchst, hängt davon ab, was geschützt werden soll.

| Du willst | Dafür nimmst du | Wer stellt es ein |
|---|---|---|
| Das ganze Plugin nur für einige | **Wer darf es nutzen?** › **Auswahl** | Vereins-Admin, bei der Freigabe oder später |
| Eine Seite nur für einige | `slots` mit `visible_to` im Manifest | Autor nennt die Rolle, Vereins-Admin ordnet zu |
| Daten nur für einige | `read` und `write` der Sammlung mit `role:<rolle>` | ebenso |

**Vertrauliche Daten schützt nur die dritte Stufe zuverlässig**, denn sie gilt für jeden Weg zu den Daten. Eine Rolle ist immer eine Rolle
**des Plugins**. Welche Vereinsrollen oder Personen dahinterstehen, entscheidet der Verein. So passt dasselbe Plugin auch in einen Verein, in
dem das Amt anders heißt.

Dieses Manifest zeigt Stufe 2 und 3 zusammen. Als Grundlage dient die [Vorlage `formular`](../../../plugins/vorlagen/formular), die schon
beide Seiten mitbringt; nenne in deren `formular.json` die Sammlung `meldungen` und das Feld `text`.

Datei `clubforge-plugin.json`:

```json clubforge-plugin.json
{
  "manifest": 1,
  "id": "schadensmelder",
  "version": "1.0.0",
  "min_clubforge": "0.8.0",
  "name": { "de": "Schadensmelder" },
  "description": { "de": "Schäden am Vereinsheim melden. Die Meldungen sehen der Hauswart und Vereins-Admins." },
  "publisher": { "name": "Beispielverein" },
  "roles": [
    { "id": "hauswart", "label": { "de": "Hauswart" } }
  ],
  "pages": [
    { "id": "start", "title": { "de": "Schaden melden" }, "kind": "app", "path": "index.html" },
    { "id": "meldungen", "title": { "de": "Meldungen" }, "kind": "app", "path": "auswertung.html" }
  ],
  "slots": [
    { "slot": "nav.more", "page": "meldungen", "visible_to": ["hauswart", "club_admin"] }
  ],
  "collections": {
    "meldungen": {
      "schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["text"],
        "properties": { "text": { "type": "string", "minLength": 1, "maxLength": 500 } }
      },
      "owner": "member",
      "read": ["author", "role:hauswart", "role:club_admin"],
      "write": ["author"]
    }
  }
}
```

Datei `formular.json`:

```json formular.json
{
  "collection": "meldungen",
  "title": "Schaden melden",
  "submit": "Meldung speichern",
  "fields": [{ "field": "text", "label": "Was ist kaputt?", "kind": "multiline" }],
  "required": ["text"]
}
```

## So hängt es zusammen

- `club_admin` gibt es immer, ohne Eintrag unter `roles`. Ohne `role:club_admin` in `read` sehen auch Vereins-Admins die Daten nicht.
- Hat eine Seite mindestens einen Eintrag unter `slots`, kann sie nur öffnen, wer an einem davon unter `visible_to` steht (oder der Eintrag
  hat kein `visible_to`). Eine Seite ohne Eintrag steht allen offen, die das Plugin nutzen dürfen. Einen Menüpunkt erzeugen `slots` heute noch
  nicht; wie Mitglieder zur Seite kommen, steht unter [Betrieb](../betrieb.md#mitgliedern-den-weg-zeigen).
- Wer die Seite nicht sehen darf, liest dort „Diese Seite gibt es nicht, das Plugin ist abgeschaltet oder nicht für dich freigegeben.“
- Karten und Sammlungen mit `"sync": true` liegen auf allen Geräten. Dort blendet die App nur aus. Vertrauliches gehört in eine Sammlung
  ohne `sync`.

## So findet die Rolle ihre Seite

Einen Menüpunkt gibt es nicht, und ein Link unter **Info-Seiten und Links** stünde bei allen. **Empfohlen:** Der Vereins-Admin schickt die Adresse
`https://app.example.org/erweiterung/<plugin>/<seite>` den Leuten persönlich, am besten in einer Direktnachricht. Geheim ist sie nicht: Wer die Rolle nicht hat, kommt auch mit ihr nicht hinein.

## So erfährt eine Seite, welche Rolle jemand hat

`context.get` nennt keine Rollen. Es gibt zwei Wege:

1. **Empfohlen: eine eigene Seite je Rolle**, wie oben mit `visible_to`. Wer sie öffnen kann, hat die Rolle, und in `context.page` steht, welche Seite offen ist. Zwei Seiten dürfen
   dieselbe HTML-Datei nennen, siehe [Liste mit Bearbeiten](liste-bearbeiten.md). Die Person muss dafür nichts zustimmen.
2. **Aus dem Plugin-Token.** Mit dem Recht `identity:roles` stehen im Token unter `roles` die Rollen der Person im Plugin. Lesen lässt es sich wie der Name in
   [Namen anzeigen](namen-anzeigen.md). Dafür erfährt das Plugin auch die nicht privaten Gruppen, und jede Person muss dem zustimmen, auch ohne Rolle. Nimm das nur, wenn der Dienst die
   Rollen ohnehin braucht.

Beides steuert nur die Anzeige. Ob jemand lesen oder schreiben darf, entscheiden `read` und `write` der Sammlung.
