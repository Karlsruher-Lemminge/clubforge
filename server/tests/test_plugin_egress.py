"""Ausgangs-Proxy der Plugin-Container (plugins/egress.py): nur freigegebene Hosts, nur 443, nur nach außen."""

import asyncio

import pytest

from clubforge.plugins import egress

OK = ["ziel.example.org"]


def talk(monkeypatch, request: bytes, ips=("93.184.215.14",), body: bytes = b"") -> tuple[bytes, list]:
    """Schickt `request` an einen Proxy auf 127.0.0.1; das Ziel ist ein Echo-Server"""
    reached = []

    async def run() -> bytes:
        async def echo(r, w):
            while data := await r.read(1000):
                w.write(data.upper())
            w.close()

        echo_server = await asyncio.start_server(echo, "127.0.0.1", 0)

        async def connect(ip, port):
            reached.append((ip, port))
            return await asyncio.open_connection("127.0.0.1", echo_server.sockets[0].getsockname()[1])

        proxy = await asyncio.start_server(egress.Proxy(OK, connect).handle, "127.0.0.1", 0, limit=egress.MAX_HEAD)
        monkeypatch.setattr(egress, "resolve", _resolver(ips))
        r, w = await asyncio.open_connection("127.0.0.1", proxy.sockets[0].getsockname()[1])
        w.write(request)
        if body:
            assert (await r.readuntil(b"\r\n\r\n")).startswith(b"HTTP/1.1 200")
            w.write(body)
            w.write_eof()
        got = await asyncio.wait_for(r.read(), 5)
        w.close()
        proxy.close()
        echo_server.close()
        return got

    return asyncio.run(run()), reached


def _resolver(ips):
    real = egress.resolve

    async def resolve(host):
        loop = asyncio.get_running_loop()
        old = loop.getaddrinfo

        async def infos(*_a, **_k):
            return [(0, 0, 0, "", (ip, 443)) for ip in ips]

        loop.getaddrinfo = infos
        try:
            return await real(host)
        finally:
            loop.getaddrinfo = old

    return resolve


def test_freigegebener_host_kommt_durch(monkeypatch):
    got, reached = talk(monkeypatch, b"CONNECT ziel.example.org:443 HTTP/1.1\r\nHost: x\r\n\r\n", body=b"hallo")
    assert got == b"HALLO"
    assert reached == [("93.184.215.14", 443)]  # verbunden wird mit der geprüften Adresse, nicht mit dem Namen


@pytest.mark.parametrize("line, status", [
    (b"CONNECT anderes.example.org:443", b"403"), (b"CONNECT ziel.example.org:22", b"403"),
    (b"CONNECT ziel.example.org.boese.example:443", b"403"), (b"CONNECT 169.254.169.254:443", b"403"),
    (b"GET http://ziel.example.org/", b"405"), (b"CONNECT [::1]:443", b"405"),
    (b"CONNECT a@ziel.example.org:443", b"405")])
def test_alles_andere_nicht(monkeypatch, line, status):
    got, reached = talk(monkeypatch, line + b" HTTP/1.1\r\n\r\n")
    assert got.split()[1] == status
    assert reached == []


@pytest.mark.parametrize("ips", [("172.18.0.5",), ("127.0.0.1",), ("169.254.169.254",), ("fd00::1",),
                                 ("93.184.215.14", "10.0.0.1"), ()])
def test_name_der_nach_innen_zeigt(monkeypatch, ips):
    got, reached = talk(monkeypatch, b"CONNECT ziel.example.org:443 HTTP/1.1\r\n\r\n", ips=ips)
    assert got.split()[1] == b"403"
    assert reached == []


def test_zu_langer_kopf(monkeypatch):
    got, reached = talk(monkeypatch, b"CONNECT ziel.example.org:443 HTTP/1.1\r\nX: " + b"a" * 20_000 + b"\r\n\r\n")
    assert (got.split()[1:2] or [b"400"]) == [b"400"]
    assert reached == []
