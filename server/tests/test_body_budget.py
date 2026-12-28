"""Grenze für Anfragen, die gerade gelesen werden (body_budget.py)."""

import asyncio

from clubforge.body_budget import BodyBudget, weight


def ask(app, body: list[bytes], path: str = "/api/v1/commands/x", who: str = "a", stall: bool = False):
    sent: list[dict] = []
    chunks = [{"type": "http.request", "body": b, "more_body": stall or i < len(body) - 1} for i, b in enumerate(body)]

    async def receive():
        if chunks:
            return chunks.pop(0)
        await asyncio.sleep(3600)

    async def send(m):
        sent.append(m)

    scope = {"type": "http", "method": "POST", "path": path, "headers": [], "client": (who, 1), "query_string": b""}
    return app(scope, receive, send), sent


def test_limits_per_address_and_in_total():
    async def run():
        hold, seen = asyncio.Event(), []

        async def inner(scope, receive, send):
            seen.append((await receive())["body"])
            await hold.wait()

        app = BodyBudget(inner, per_address=10, total=15)
        first, _ = ask(app, [b"1234", b"5678"])
        task = asyncio.create_task(first)
        await asyncio.sleep(0)
        for who, size in (("a", 4), ("b", 9)):  # dieselbe Adresse, dann alle zusammen
            call, sent = ask(app, [b"x" * size], who=who)
            await call
            assert sent[0]["status"] == 503
        hold.set()
        await task
        assert seen == [b"12345678"] and app.sum == 0 and not app.used

    asyncio.run(run())


def test_unpacked_size_counts_and_ipv6_by_network():
    assert weight(b"[" + b"{}," * 1000 + b"{}]") > 72 * 1000 and weight(b"x" * 1000) == 1000

    async def run():
        async def inner(scope, receive, send):
            seen.append(dict(app.used))

        seen: list[dict] = []
        app = BodyBudget(inner)
        await ask(app, [b"abc"], who="2001:db8::1:2")[0]
        assert seen == [{"2001:db8::/64": 3}]

    asyncio.run(run())


def test_stalled_body_ends_and_uploads_pass():
    async def run():
        async def inner(scope, receive, send):
            await send({"type": "durch"})

        app = BodyBudget(inner, read_s=0.05)
        call, sent = ask(app, [b"x"], stall=True)
        await call
        assert sent[0]["status"] == 503 and app.sum == 0
        for path in ("/api/v1/files", "/api/v1/files/videos", "/api/v1/plugins/p/files/c"):
            call, sent = ask(app, [b"x"], path=path, stall=True)  # lesen erst nach der Anmeldung
            await call
            assert sent == [{"type": "durch"}]

    asyncio.run(run())
