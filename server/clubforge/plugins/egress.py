"""Ausgangs-Proxy für den Dienst eines Plugins, der als Container neben clubforge läuft (Schnittstellen § 8.3).

    python -m clubforge.plugins.egress mail.example.org api.example.org

Das Netz eines Plugins ist `internal`: Ohne diesen Proxy kommt der Dienst nirgendwohin. Er nimmt nur
`CONNECT host:443` für die genannten Hosts an, löst den Namen selbst auf und verbindet nur zu öffentlichen Adressen,
sonst führte ein eigener DNS-Eintrag des Plugins in die Netze des Servers. Verschlüsselt wird zwischen Dienst und Ziel,
der Proxy liest nichts mit; im Log stehen Ziel und Menge. Läuft je Plugin einmal (deploy/plugin-dienst.yaml), ohne
Zugang zu clubforge."""

import asyncio
import re
import socket
import sys
import time

from ..netguard import ip_allowed

PORT = 3128
MAX_HEAD = 8192
HEAD_S, DNS_S, CONNECT_S, IDLE_S = 10, 5, 10, 300
MAX_CONNECTIONS = 64
_CONNECT = re.compile(rb"CONNECT ([A-Za-z0-9.-]{1,253}):(\d{1,5}) HTTP/1\.[01]\r\n")
_HOST = re.compile(r"[a-z0-9-]+(\.[a-z0-9-]+)+")


class Refused(Exception):
    def __init__(self, status: str, why: str) -> None:
        super().__init__(why)
        self.status = status


def target(head: bytes, allowed: frozenset[str]) -> str:
    """Host aus der Anfrage, wenn er freigegeben ist"""
    m = _CONNECT.match(head)
    if not m:
        raise Refused("405 Method Not Allowed", "nur CONNECT")
    host, port = m[1].decode().lower().rstrip("."), int(m[2])
    if port != 443 or host not in allowed:
        raise Refused("403 Forbidden", f"{host}:{port} ist nicht freigegeben")
    return host


async def resolve(host: str) -> str:
    try:
        infos = await asyncio.wait_for(
            asyncio.get_running_loop().getaddrinfo(host, 443, type=socket.SOCK_STREAM), DNS_S)
    except (OSError, TimeoutError):
        raise Refused("502 Bad Gateway", f"{host} lässt sich nicht auflösen") from None
    ips = list(dict.fromkeys(i[4][0] for i in infos))
    if not ips or not all(ip_allowed(ip) for ip in ips):
        raise Refused("403 Forbidden", f"{host} führt zu einer nicht öffentlichen Adresse")
    # IPv4 zuerst: Docker-Netze haben meist kein IPv6
    return next((ip for ip in ips if ":" not in ip), ips[0])


async def _copy(src: asyncio.StreamReader, dst: asyncio.StreamWriter) -> int:
    n = 0
    try:
        while data := await asyncio.wait_for(src.read(65536), IDLE_S):
            dst.write(data)
            await dst.drain()
            n += len(data)
        if dst.can_write_eof():
            dst.write_eof()
    except (OSError, TimeoutError):
        dst.close()  # beendet auch die Gegenrichtung
    return n


class Proxy:
    def __init__(self, hosts: list[str], connect=asyncio.open_connection) -> None:
        self.allowed = frozenset(h.lower() for h in hosts)
        self.connect = connect
        self.open = 0

    async def handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self.open += 1
        out = None
        try:
            if self.open > MAX_CONNECTIONS:
                raise Refused("503 Service Unavailable", "zu viele Verbindungen")
            try:
                head = await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), HEAD_S)
            except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, TimeoutError):
                raise Refused("400 Bad Request", "unvollständige Anfrage") from None
            host = target(head, self.allowed)
            ip = await resolve(host)
            try:
                back, out = await asyncio.wait_for(self.connect(ip, 443), CONNECT_S)
            except (OSError, TimeoutError):
                raise Refused("504 Gateway Timeout", f"{host} antwortet nicht") from None
            writer.write(b"HTTP/1.1 200 Connection established\r\n\r\n")
            await writer.drain()
            start = time.monotonic()
            sent, got = await asyncio.gather(_copy(reader, out), _copy(back, writer))
            print(f"{host}: {sent} Bytes hin, {got} zurück, {time.monotonic() - start:.0f} s", flush=True)
        except Refused as e:
            print(f"abgelehnt: {e}", flush=True)
            writer.write(f"HTTP/1.1 {e.status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".encode())
        except OSError:
            pass  # der Dienst hat aufgelegt
        finally:
            self.open -= 1
            for w in (writer, out):
                if w is not None:
                    w.close()


async def serve(hosts: list[str], port: int = PORT) -> None:
    server = await asyncio.start_server(Proxy(hosts).handle, "0.0.0.0", port, limit=MAX_HEAD)
    print(f"Ausgang frei für {', '.join(sorted(hosts))}", flush=True)
    async with server:
        await server.serve_forever()


if __name__ == "__main__":
    if len(sys.argv) < 2 or not all(_HOST.fullmatch(h) for h in sys.argv[1:]):
        sys.exit("Aufruf: python -m clubforge.plugins.egress <host> …")
    asyncio.run(serve(sys.argv[1:]))
