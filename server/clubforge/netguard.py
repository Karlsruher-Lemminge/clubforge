"""Schutz vor internen Zielen (SSRF) für alles, was der Server an fremde Adressen schickt oder von dort holt: Webhooks
(webhooks.py), easyVerein (member_source.py) und Linkvorschau (link_preview.py).

Erlaubt ist nur `https` auf Port 443 ohne Zugangsdaten in der URL (`url_problem`); jede aufgelöste Adresse muss
öffentlich sein (`ip_allowed`), verbunden wird mit genau der geprüften Adresse (`GuardedBackend`, gegen
DNS-Rebinding). `client` folgt keinen Weiterleitungen: Wer sie will, prüft jedes Ziel selbst erneut. `extra`
(`host:port`) sind Ziele für Tests."""

import ipaddress
import socket
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

import httpcore
import httpx

NAT64 = ipaddress.ip_network("64:ff9b::/96")
BLOCKED_V6 = (ipaddress.ip_network("64:ff9b:1::/48"),  # NAT64 für lokale Netze
              ipaddress.ip_network("2002::/16"),  # 6to4
              ipaddress.ip_network("fec0::/10"),  # alte lokale Adressen (veraltet; Python führt sie als global)
              ipaddress.ip_network("2001::/32"),  # Teredo
              ipaddress.ip_network("::/96"))  # IPv4-kompatibel (veraltet; Python führt sie als global)
DNS_TIMEOUT = 5.0
_dns = ThreadPoolExecutor(max_workers=4, thread_name_prefix="guard-dns")  # begrenzt hängende Auflösungen


def ip_allowed(ip: str) -> bool:
    a = ipaddress.ip_address(ip)
    if isinstance(a, ipaddress.IPv6Address):
        if a.ipv4_mapped:
            a = a.ipv4_mapped
        elif a in NAT64:  # öffentliches NAT64: es zählt die eingebettete IPv4
            a = ipaddress.IPv4Address(int(a) & 0xFFFFFFFF)
        elif any(a in n for n in BLOCKED_V6):
            return False
    return a.is_global and not a.is_multicast


def url_problem(url: str, extra: frozenset[str] = frozenset()) -> str | None:
    """Grund, warum das Ziel nicht erlaubt ist, oder None (nur die Form; die Adressen prüft `GuardedBackend`)."""
    try:
        u = urlsplit(url)
        host, port = (u.hostname or "").lower(), u.port
    except ValueError:
        return "Ungültige Adresse"
    if len(url) > 1000 or not host or u.username or u.password or u.fragment:
        return "Ungültige Adresse"
    if f"{host}:{port}" in extra:  # nur Tests
        return None if u.scheme in ("http", "https") else "Nur http(s)"
    if u.scheme != "https" or port not in (None, 443):
        return "Nur https auf Port 443"
    try:
        ipaddress.ip_address(host)
        literal = True
    except ValueError:
        literal = False
    if literal and not ip_allowed(host):
        return "Private oder reservierte Adresse"
    if not literal and (host == "localhost" or host.endswith((".localhost", ".local", ".internal")) or "." not in host):
        return "Kein öffentlicher Hostname"
    return None


class Blocked(Exception):
    pass


deadline = threading.local()  # `at`: Gesamtfrist der Anfrage, die dieser Thread gerade sendet


def _remaining(timeout: float | None) -> float | None:
    end = getattr(deadline, "at", None)
    if end is None:
        return timeout
    left = end - time.monotonic()
    if left <= 0:
        raise httpcore.ReadTimeout("Gesamtfrist überschritten")
    return left if timeout is None else min(timeout, left)


class DeadlineStream(httpcore.NetworkStream):
    """Jede Lese-, Schreib- und TLS-Operation bekommt höchstens die Restzeit der Gesamtfrist (gegen Empfänger, die
    Byte für Byte tröpfeln und so jede einzelne Frist einhalten)."""

    def __init__(self, inner: httpcore.NetworkStream) -> None:
        self.inner = inner

    def read(self, max_bytes: int, timeout: float | None = None) -> bytes:
        return self.inner.read(max_bytes, _remaining(timeout))

    def write(self, buffer: bytes, timeout: float | None = None) -> None:
        self.inner.write(buffer, _remaining(timeout))

    def close(self) -> None:
        self.inner.close()

    def start_tls(self, ssl_context, server_hostname: str | None = None,
                  timeout: float | None = None) -> httpcore.NetworkStream:
        return DeadlineStream(self.inner.start_tls(ssl_context, server_hostname, _remaining(timeout)))

    def get_extra_info(self, info: str):
        return self.inner.get_extra_info(info)


def resolve(host: str, port: int, timeout: float | None, pool: ThreadPoolExecutor | None = None) -> list:
    """getaddrinfo mit Frist: der Resolver selbst kennt keine, und die Gesamtfrist der Anfrage soll gelten."""
    wait = DNS_TIMEOUT if timeout is None else min(timeout, DNS_TIMEOUT)
    future = (pool or _dns).submit(socket.getaddrinfo, host, port, type=socket.SOCK_STREAM)
    try:
        return future.result(timeout=wait)
    except TimeoutError:
        future.cancel()
        raise httpcore.ConnectTimeout(f"{host}: Namensauflösung zu langsam") from None
    except (OSError, UnicodeError) as e:  # UnicodeError: leere oder zu lange Teile im Namen
        raise httpcore.ConnectError(f"{host}: {e}") from None


class GuardedBackend(httpcore.SyncBackend):
    """Löst den Namen selbst auf, prüft jede Adresse und verbindet zu einer geprüften (gegen DNS-Rebinding)."""

    def __init__(self, extra: frozenset[str] = frozenset(), pool: ThreadPoolExecutor | None = None) -> None:
        self.extra = extra
        self.pool = pool

    def connect_tcp(self, host: str, port: int, timeout: float | None = None, local_address: str | None = None,
                    socket_options=None) -> httpcore.NetworkStream:
        if f"{host.lower()}:{port}" in self.extra:
            return DeadlineStream(super().connect_tcp(host, port, _remaining(timeout), local_address, socket_options))
        infos = resolve(host, port, _remaining(timeout), self.pool)
        ips = list(dict.fromkeys(i[4][0] for i in infos))
        if not ips or not all(ip_allowed(ip) for ip in ips):
            raise Blocked(f"{host} löst auf eine nicht öffentliche Adresse auf")
        return DeadlineStream(super().connect_tcp(ips[0], port, _remaining(timeout), local_address, socket_options))


def client(user_agent: str, timeout: httpx.Timeout, extra: frozenset[str] = frozenset(), max_connections: int = 4,
           pool: ThreadPoolExecutor | None = None) -> httpx.Client:
    """`pool` löst Namen getrennt von den anderen Diensten auf (hängende Auflösungen halten die nicht auf)."""
    transport = httpx.HTTPTransport(retries=0, limits=httpx.Limits(max_connections=max_connections))
    transport._pool._network_backend = GuardedBackend(extra, pool)  # noqa: SLF001
    return httpx.Client(transport=transport, timeout=timeout, follow_redirects=False, trust_env=False,
                        headers={"User-Agent": user_agent, "Accept-Encoding": "identity"})
