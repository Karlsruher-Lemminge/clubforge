# Zusätzliche Vereine auf demselben Host

Das Caddyfile importiert am Ende `extra/*.caddy`. So kann ein zweiter Stack (eigenes Compose-Projekt, am Netz
dieses Stacks) dieselben Ports nutzen. Jede Datei enthält **komplette Sites mit Hostnamen**; Caddy prüft Sites mit
Hostnamen vor den Port-Sites ohne Hostnamen (`https://:{$APP_PORT}`), die Weiche greift also zuerst. Beispiel:

```
https://rcb.example.org:{$APP_PORT} {
	import tls_host
	reverse_proxy rcb-caddy:8081
}

https://sync.rcb.example.org:{$SYNC_PORT} {
	import tls_host
	reverse_proxy rcb-caddy:8082 {
		flush_interval -1
	}
}

https://login.rcb.example.org:{$LOGIN_PORT} {
	import tls_host
	reverse_proxy rcb-caddy:8083
}
```

Nicht als `handle`/`route` innerhalb der vorhandenen Sites: Caddy sortiert `route` hinter `handle`, und der
Catch-all-`handle` würde den zweiten Verein schlucken.

Die `*.caddy`-Dateien sind instanzspezifisch und nicht eingecheckt. Ohne Dateien bleibt alles wie bisher.
