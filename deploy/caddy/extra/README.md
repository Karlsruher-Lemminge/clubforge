# Zusätzliche Vereine auf demselben Host

Das Caddyfile importiert am Ende `extra/*.caddy`. So kann ein zweiter Stack (eigenes Compose-Projekt) dieselben Ports nutzen. Jede Datei enthält **komplette Sites mit Hostnamen**; Caddy prüft Sites mit
Hostnamen vor den Port-Sites ohne Hostnamen (`https://:{$APP_PORT}`), die Weiche greift also zuerst. Beispiel:

```
https://verein2.example.org:{$APP_PORT} {
	import tls_host
	reverse_proxy verein2-caddy:8081
}

https://sync.verein2.example.org:{$SYNC_PORT} {
	import tls_host
	reverse_proxy verein2-caddy:8082 {
		flush_interval -1
	}
}

https://login.verein2.example.org:{$LOGIN_PORT} {
	import tls_host
	reverse_proxy verein2-caddy:8083
}
```

## Getrennte Netze

Der zweite Stack bekommt ein eigenes Docker-Netz (eigene Bridge und Zone in der Host-Firewall) und teilt nur ein kleines
internes Netz `clubforge-edge` mit diesem Caddy: `compose.edge.yaml` zuschalten (`COMPOSE_FILE=compose.yaml:compose.edge.yaml`
in `deploy/.env`, Subnetz über `CF_EDGE_SUBNET`). Im zweiten Stack ist `clubforge-edge` ein `external: true`-Netz, in dem nur
sein Caddy hängt (Alias `verein2-caddy` o. ä.). Dessen Dienste sind von diesem Stack aus nicht erreichbar und umgekehrt.

Nicht als `handle`/`route` innerhalb der vorhandenen Sites: Caddy sortiert `route` hinter `handle`, und der
Catch-all-`handle` würde den zweiten Verein schlucken.

Die `*.caddy`-Dateien sind instanzspezifisch und nicht eingecheckt. Ohne Dateien bleibt alles wie bisher.
