# Zusätzliche Vereine auf demselben Host

Caddy importiert hier `app-*.caddy`, `sync-*.caddy` und `login-*.caddy` in die drei Sites (App/API, Sync, Login).
So kann ein zweiter Stack (eigenes Compose-Projekt, am Netz dieses Stacks) dieselben Ports nutzen; Caddy
unterscheidet nach Hostname. Beispiel `app-rcb.caddy`:

```
@rcb host rcb.example.org
route @rcb {
	reverse_proxy rcb-caddy:8081
}
```

Die `*.caddy`-Dateien sind instanzspezifisch und nicht eingecheckt. Ohne Dateien bleibt alles wie bisher.

`route` statt `handle`: Caddy sortiert `handle`-Blöcke mit Pfad-Matcher (z. B. `handle /api/*`) vor solche mit
Host-Matcher; `route` läuft vor allen `handle`-Blöcken, damit greift die Hostname-Weiche zuerst.
