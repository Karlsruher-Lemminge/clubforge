# DNS

clubforge braucht **zwei Namen** (mit Zitadel als eigenem Anmeldedienst drei), die auf dieselbe IP-Adresse des Servers
zeigen. Die Namen sind frei wählbar; die
Beispiele nutzen die Domain `mein-verein.example`.

| Name | Typ | Wert |
|---|---|---|
| `app.mein-verein.example` | A | IPv4-Adresse des Servers |
| `sync.mein-verein.example` | A | IPv4-Adresse des Servers |
| `login.mein-verein.example` | A | IPv4-Adresse des Servers (nur mit Zitadel, `--login`) |

Empfohlen: TTL 300 Sekunden (5 Minuten) während der Einrichtung, später gern höher.

Wo man die Einträge setzt, hängt vom Anbieter der Domain ab (Registrar, Hetzner DNS, Cloudflare, ...). Wer die Hetzner-Vorlage
nutzt, kann `dns_zone` setzen; OpenTofu legt die Einträge dann selbst an.

## Prüfen

Vom eigenen Rechner:

```bash
dig +short app.mein-verein.example
dig +short sync.mein-verein.example
dig +short login.mein-verein.example      # nur mit Zitadel
```

Jede Zeile muss die Server-IP zeigen. Ohne `dig`: `nslookup app.mein-verein.example`. Auf dem Server prüft
`deploy/check.sh` dasselbe (Abschnitt „DNS“) und vergleicht mit der eigenen öffentlichen Adresse.

Neue Einträge brauchen je nach TTL einige Minuten, manchmal bis zu einer Stunde. Der Installer wartet nicht darauf:
sind die Namen noch nicht aufgelöst, bricht er mit einer klaren Meldung ab (ein zweiter Aufruf setzt fort).

## IPv6

Hat der Server eine IPv6-Adresse und setzt ihr einen **AAAA-Eintrag**, dann muss er stimmen. Let's Encrypt prüft
bevorzugt über IPv6; zeigt der AAAA-Eintrag ins Leere, schlägt die Zertifikatsausstellung fehl, obwohl IPv4 stimmt.
Im Zweifel: **keinen AAAA-Eintrag setzen**. Alles funktioniert über IPv4. Wer IPv6 möchte, setzt AAAA-Einträge mit der Adresse
aus der Konsole des Anbieters (bei Hetzner die erste Adresse des /64-Netzes, `...::1`) und prüft danach mit `check.sh`.

## Vorhandene Einträge

- Gibt es zu den Namen schon einen CNAME oder Wildcard-Eintrag (`*.mein-verein.example`), prüfen, dass er nicht auf einen
  anderen Server zeigt.
- Ein **CAA-Eintrag** auf der Domain muss Let's Encrypt erlauben (`0 issue "letsencrypt.org"`), falls vorhanden.
- Hinter einem Proxy/CDN (z. B. Cloudflare mit orangener Wolke) funktioniert die automatische Zertifikatsausstellung
  nicht ohne Zusatzarbeit. Die Einträge auf „nur DNS“ stellen.

## Namen später ändern

Mit Zitadel kennt die Anmeldung ihre Adresse in Tokens, Login-Seiten und Weiterleitungen. Ein Wechsel geht ohne
Datenverlust (siehe [Fehlerbehebung](fehlerbehebung.md#hostnamen-nachträglich-ändern)), meldet aber alle Geräte ab, und
installierte Apps finden den Verein nur über eine Weiterleitung vom alten Namen. Also vor der Installation in Ruhe
entscheiden.
