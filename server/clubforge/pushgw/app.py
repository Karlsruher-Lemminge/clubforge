"""HTTP- und WebSocket-Schnittstelle des Push-Gateways (SPEC-desktop § 3.2).

Instanzen POSTen Standard-Web-Push (RFC 8030, VAPID nach RFC 8292, Inhalt `aes128gcm` nach RFC 8291) an
`/v1/push/<opaque>`; das ist derselbe Code wie für Browser-Push (`push.send_push`). Die Desktop-App holt die Nachrichten
über `/v1/stream` ab und bestätigt sie; an Handys gehen sie sofort über Apple oder Google (`relay.py`). Start:
`uvicorn clubforge.pushgw.app:app` mit `PUSHGW_PUBLIC_URL`.

Der Kontakt im VAPID-Token (`sub`, oft die Adresse einer Person) wird weder gespeichert noch protokolliert.
"""

import asyncio
import base64
import binascii
import contextlib
import ipaddress
import logging
import os
import re
import time
import uuid
from collections import defaultdict, deque
from collections.abc import Callable
from contextlib import asynccontextmanager
from typing import Annotated, Literal, Self
from urllib.parse import urlsplit

import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi import BackgroundTasks, FastAPI, Header, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field, model_validator

from .apns import load_apns
from .fcm import load_fcm
from .provider import Provider, Push
from .relay import TIMEOUT, Relay
from .store import MAX_TTL, Device, Endpoint, Store, Target

log = logging.getLogger("clubforge.pushgw")

MAX_PAYLOAD = 4096
MAX_BODY = 16 * 1024  # jede Anfrage, vor dem Lesen des JSON
# Apple und Google nehmen 4096 Byte JSON an, base64 macht den Inhalt um ein Drittel größer. Reicht für 2,8 kB Klartext
MAX_MOBILE_PAYLOAD = 2900
DEFAULT_APP_IDS = "org.clubforge.app"
MAX_JWT_LIFETIME = 24 * 3600
URGENCIES = ("very-low", "low", "normal", "high")
TOPIC = re.compile(r"^[A-Za-z0-9_-]{1,32}$")
HOUSEKEEPING_EVERY = 600


def b64d(v: str) -> bytes:
    return base64.urlsafe_b64decode(v + "=" * (-len(v) % 4))


def b64e(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")


def problem(status: int, code: str, headers: dict[str, str] | None = None) -> JSONResponse:
    """Fehler nur mit Code: Abnehmer sind Programme (Instanzen, App), keine Menschen."""
    return JSONResponse({"code": code}, status_code=status, headers=headers)


def parse_p256(raw: bytes) -> ec.EllipticCurvePublicKey | None:
    if len(raw) != 65 or raw[0] != 4:
        return None
    try:
        return ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), raw)
    except ValueError:
        return None


class RateLimit:
    """Gleitendes Fenster je Schlüssel, nur im Speicher (ein Prozess)."""

    def __init__(self, limit: int, window: float, clock: Callable[[], float] = time.monotonic) -> None:
        self.limit, self.window, self.clock = limit, window, clock
        self.hits: dict[str, deque[float]] = defaultdict(deque)

    def allow(self, key: str) -> bool:
        now = self.clock()
        q = self.hits[key]
        while q and q[0] <= now - self.window:
            q.popleft()
        if len(q) >= self.limit:
            return False
        q.append(now)
        if len(self.hits) > 50_000:  # Speicher begrenzen: abgelaufene Fenster wegwerfen
            for k in [k for k, v in self.hits.items() if not v or v[-1] <= now - self.window]:
                del self.hits[k]
        return True


def client_key(request: Request) -> str:
    """Adresse für Grenzen je Anschluss; bei IPv6 das /64, das ein Anschluss frei durchwechseln kann."""
    host = request.client.host if request.client else "-"
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return host
    if ip.version == 4:
        return host
    if ip.ipv4_mapped:  # ::ffff:192.0.2.1; das /64 davon wäre für alle IPv4-Adressen dasselbe
        return str(ip.ipv4_mapped)
    return str(ipaddress.ip_network((ip, 64), strict=False))


class Hub:
    """Verbundene Geräte: je Gerät eine Verbindung; eine neue löst die alte ab. `wake` weckt den Sender."""

    def __init__(self) -> None:
        self.conns: dict[str, tuple[WebSocket, asyncio.Event]] = {}

    def attach(self, device_id: str, ws: WebSocket) -> tuple[asyncio.Event, WebSocket | None]:
        old = self.conns.get(device_id)
        ev = asyncio.Event()
        self.conns[device_id] = (ws, ev)
        return ev, old[0] if old else None

    def detach(self, device_id: str, ws: WebSocket) -> None:
        if self.conns.get(device_id, (None,))[0] is ws:
            del self.conns[device_id]

    def wake(self, device_id: str) -> None:
        conn = self.conns.get(device_id)
        if conn:
            conn[1].set()

    def connected(self, device_id: str) -> bool:
        return device_id in self.conns


class TargetIn(BaseModel):
    """Ziel eines Handys (Koordination, „Nahtstelle Gateway und App“)."""

    transport: Literal["apns", "fcm"]
    target: str = Field(max_length=4096)
    target_kind: Literal["token", "fid"] = "token"
    environment: Literal["production", "sandbox"] = "production"
    app_id: str = Field(max_length=200)

    @model_validator(mode="after")
    def check(self) -> Self:
        # Das Token von Apple steht später in der Adresse des Aufrufs
        if self.transport == "apns":
            ok = self.target_kind == "token" and re.fullmatch(r"(?:[0-9A-Fa-f]{2}){16,128}", self.target)
            self.target = self.target.lower()
        else:
            ok = re.fullmatch(r"[A-Za-z0-9_:-]{10,4096}", self.target)
        if not ok:
            raise ValueError("invalid target")
        return self

    def value(self) -> Target:
        return Target(self.transport, self.target, self.target_kind, self.environment, self.app_id)


class DesktopIn(BaseModel):
    platform: Literal["macos", "windows", "linux"]


class PhoneIn(TargetIn):
    platform: Literal["ios", "android"]

    @model_validator(mode="after")
    def check_platform(self) -> Self:
        if (self.platform == "ios") != (self.transport == "apns"):
            raise ValueError("transport does not fit platform")
        return self


DeviceIn = Annotated[DesktopIn | PhoneIn, Field(discriminator="platform")]


class EndpointIn(BaseModel):
    vapid_key: str = Field(max_length=100)


class BodyLimit:
    """Liest den Inhalt einer Anfrage ganz, aber höchstens `limit` Bytes; darüber 413. Alles hier ist klein, und ohne
    Grenze füllte eine einzige große Anfrage den Speicher des gemeinsamen Dienstes."""

    def __init__(self, app, limit: int) -> None:
        self.app, self.limit = app, limit

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        body, more = b"", True
        while more:
            msg = await receive()
            if msg["type"] == "http.disconnect":
                return None
            body += msg.get("body", b"")
            more = msg.get("more_body", False)
            if len(body) > self.limit:
                return await problem(413, "payload_too_large")(scope, receive, send)
        given = False

        async def replay():
            nonlocal given
            if given:
                return await receive()
            given = True
            return {"type": "http.request", "body": body, "more_body": False}

        return await self.app(scope, replay, send)


def create_app(public_url: str | None = None, db_path: str | None = None, blocked_keys: frozenset[str] | None = None,
               clock: Callable[[], float] = time.time, *, apns: Provider | None = None, fcm: Provider | None = None,
               app_ids: frozenset[str] | None = None, relay_timeout: float = TIMEOUT) -> FastAPI:
    public_url = (public_url or os.environ.get("PUSHGW_PUBLIC_URL", "")).rstrip("/")
    if not public_url:
        raise RuntimeError("PUSHGW_PUBLIC_URL fehlt")
    u = urlsplit(public_url)
    # `aud` des VAPID-Tokens ist der Ursprung des Endpunkts (pywebpush leitet ihn aus der URL ab)
    audience = f"{u.scheme}://{u.netloc}"
    store = Store(db_path or os.environ.get("PUSHGW_DB", "/data/pushgw.sqlite"), clock=clock)
    blocked = blocked_keys if blocked_keys is not None else frozenset(
        k.strip() for k in os.environ.get("PUSHGW_BLOCKED_KEYS", "").split(",") if k.strip())
    apps = app_ids if app_ids is not None else frozenset(
        a.strip() for a in (os.environ.get("PUSHGW_APP_IDS") or DEFAULT_APP_IDS).split(",") if a.strip())
    relay = Relay(store, apns or load_apns(os.environ), fcm or load_fcm(os.environ), relay_timeout)
    hub = Hub()
    per_key = RateLimit(1200, 60)  # je Instanz (VAPID-Schlüssel) und Minute
    per_endpoint = RateLimit(60, 60)  # je Endpunkt und Minute
    per_ip = RateLimit(30, 3600)  # neue Geräte je Adresse und Stunde
    # Handys teilen sich im Mobilfunk eine Adresse; erfundene Ziele räumt die Test-Mitteilung ab
    per_ip_phone = RateLimit(120, 3600)
    per_phone = RateLimit(120, 60)  # über alle Vereine; Google drosselt ab 240 je Minute und Gerät
    per_phone_new = RateLimit(10, 3600)  # solange Apple oder Google das Ziel noch nie angenommen hat
    # Anmeldungen je Ziel: Löschen und neu anlegen soll die Grenze je Gerät nicht zurücksetzen
    per_target = RateLimit(10, 3600)
    per_phone_put = RateLimit(30, 3600)  # Token-Meldungen, jede neue löst eine Test-Mitteilung aus

    async def housekeeping() -> None:
        while True:
            await asyncio.sleep(HOUSEKEEPING_EVERY)
            try:
                msgs, devices = store.housekeeping()
                if msgs or devices:
                    log.info("aufgeräumt: %d Nachrichten, %d Geräte", msgs, devices)
            except Exception:  # noqa: BLE001 – der Dienst soll weiterlaufen
                log.exception("Aufräumen fehlgeschlagen")

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        task = asyncio.create_task(housekeeping())
        yield
        task.cancel()
        await relay.aclose()
        store.close()

    app = FastAPI(title="clubforge push gateway", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.add_middleware(BodyLimit, limit=MAX_BODY)
    app.state.store, app.state.hub, app.state.relay = store, hub, relay

    def device_of(authorization: str | None) -> str | None:
        if not authorization or not authorization.lower().startswith("bearer "):
            return None
        return store.device_for(authorization[7:].strip())

    @app.get("/healthz")
    def healthz() -> dict:
        return {"ok": True}

    @app.get("/v1/info")
    def info() -> dict:
        """Betriebsbereite Transporte; Instanzen melden sie der App weiter (`push_gateway.py`)."""
        return {"transports": relay.transports()}

    async def test_target(device_id: str) -> None:
        device = store.device(device_id)
        if device is not None and device.target is not None and not device.confirmed and relay.ready(device.target):
            await relay.send(device, None)

    @app.post("/v1/devices", status_code=201)
    def create_device(body: DeviceIn, request: Request, background: BackgroundTasks):
        phone = isinstance(body, PhoneIn)
        if not (per_ip_phone if phone else per_ip).allow(client_key(request)):
            return problem(429, "rate_limited", {"Retry-After": "3600"})
        target = None
        if phone:
            target = body.value()
            if target.app_id not in apps:
                return problem(422, "unknown_app")
            if not relay.ready(target):
                return problem(503, "transport_unavailable", {"Retry-After": "3600"})
            if not per_target.allow(target.target):
                return problem(429, "rate_limited", {"Retry-After": "3600"})
        created = store.create_device(body.platform, target)
        if created is None:
            return problem(409, "too_many_devices")
        device_id, token = created
        if phone:
            background.add_task(test_target, device_id)
        return {"device_id": device_id, "token": token}

    @app.put("/v1/devices/me/target", status_code=204, response_class=Response)
    def put_target(body: TargetIn, background: BackgroundTasks,
                   authorization: Annotated[str | None, Header()] = None):
        """Bei jedem Start der App: Lebenszeichen und, falls es gewechselt hat, das neue Token. `401` heißt für die App,
        dass Gerät und Endpunkte weg sind und neu angelegt werden müssen."""
        device_id = device_of(authorization)
        device = store.device(device_id) if device_id else None
        if device is None:
            return problem(401, "unauthorized")
        if device.transport == "ws":
            return problem(409, "not_mobile")
        if body.transport != device.transport:
            return problem(422, "wrong_transport")
        if body.app_id not in apps:
            return problem(422, "unknown_app")
        target = body.value()
        changed = device.target is None or device.target.target != target.target
        if not per_phone_put.allow(device.id) or (changed and not per_target.allow(target.target)):
            return problem(429, "rate_limited", {"Retry-After": "3600"})
        if not store.set_target(device.id, target):  # auch ohne Schlüssel im Gateway: das Gerät lebt
            return problem(409, "too_many_devices")
        background.add_task(test_target, device.id)

    @app.delete("/v1/devices/me")
    def delete_device(authorization: Annotated[str | None, Header()] = None):
        device_id = device_of(authorization)
        if not device_id:
            return problem(401, "unauthorized")
        store.delete_device(device_id)
        return {"ok": True}

    @app.post("/v1/endpoints", status_code=201)
    def create_endpoint(body: EndpointIn, authorization: Annotated[str | None, Header()] = None):
        device_id = device_of(authorization)
        if not device_id:
            return problem(401, "unauthorized")
        try:
            key = b64d(body.vapid_key)
        except (binascii.Error, ValueError):
            return problem(422, "invalid_vapid_key")
        if parse_p256(key) is None:
            return problem(422, "invalid_vapid_key")
        ep = store.create_endpoint(device_id, key)
        if ep is None:
            return problem(409, "too_many_endpoints")
        return {"endpoint_id": ep.id, "endpoint": f"{public_url}/v1/push/{ep.opaque}"}

    @app.delete("/v1/endpoints/{endpoint_id}")
    def delete_endpoint(endpoint_id: str, authorization: Annotated[str | None, Header()] = None):
        device_id = device_of(authorization)
        if not device_id:
            return problem(401, "unauthorized")
        if not store.delete_endpoint(device_id, endpoint_id):
            return problem(404, "not_found")
        return {"ok": True}

    def check_vapid(ep: Endpoint, authorization: str | None) -> JSONResponse | None:
        """RFC 8292: `vapid t=<JWT>, k=<Schlüssel>`. Der Schlüssel muss der sein, an den der Endpunkt gebunden ist."""
        m = re.match(r"^vapid\s+(.+)$", authorization or "", re.IGNORECASE)
        if not m:
            return problem(401, "vapid_missing")
        params = dict(p.strip().split("=", 1) for p in m.group(1).split(",") if "=" in p)
        try:
            k = b64d(params.get("k", ""))
        except (binascii.Error, ValueError):
            return problem(401, "vapid_invalid")
        if b64e(k) in blocked:
            return problem(403, "instance_blocked")
        if k != ep.vapid_key:
            return problem(403, "vapid_key_mismatch")
        pub = parse_p256(k)
        if pub is None:
            return problem(401, "vapid_invalid")
        try:
            claims = jwt.decode(params.get("t", ""), pub, algorithms=["ES256"], audience=audience,
                                options={"require": ["exp", "aud"]})
        except jwt.PyJWTError:
            return problem(401, "vapid_invalid")
        if claims["exp"] > clock() + MAX_JWT_LIFETIME + 60:
            return problem(401, "vapid_invalid")
        return None

    async def forward(device: Device, push: Push) -> Response:
        """An Apple oder Google. Die Instanz löscht ihr Abo bei `410` sofort und bei jedem anderen `4xx` nach einigen
        Versuchen; was nicht am Gerät liegt, ist deshalb immer `503` oder `429`."""
        limit, wait = (per_phone, 60) if device.confirmed else (per_phone_new, 600)
        if not limit.allow(device.id):
            return problem(429, "rate_limited", {"Retry-After": str(wait)})
        res = await relay.send(device, push)
        if res.status == "ok":
            return Response(status_code=201, headers={"Location": f"{public_url}/v1/messages/{uuid.uuid4().hex}",
                                                      "TTL": str(push.ttl)})
        if res.status == "gone":
            return problem(410, "gone")
        if res.status == "throttled":
            return problem(429, "provider_throttled", {"Retry-After": str(res.retry_after)})
        return problem(503, "provider_unavailable", {"Retry-After": str(res.retry_after)})

    @app.post("/v1/push/{opaque}", status_code=201)
    async def accept_push(opaque: str, request: Request,
                          authorization: Annotated[str | None, Header()] = None,
                          content_encoding: Annotated[str | None, Header()] = None,
                          ttl: Annotated[str | None, Header()] = None,
                          topic: Annotated[str | None, Header()] = None,
                          urgency: Annotated[str | None, Header()] = None):
        ep = store.endpoint_by_opaque(opaque)
        if ep is None:
            return problem(404, "not_found")  # Instanzen löschen ihr Abo daraufhin (push.send_push: gone)
        if (err := check_vapid(ep, authorization)) is not None:
            return err
        device = store.device(ep.device_id)
        if device is None:
            return problem(404, "not_found")
        if not per_key.allow(b64e(ep.vapid_key)) or not per_endpoint.allow(ep.id):
            return problem(429, "rate_limited", {"Retry-After": "60"})
        if (content_encoding or "").lower() != "aes128gcm":
            return problem(415, "unsupported_encoding")
        if ttl is None or not ttl.isdigit():
            return problem(400, "ttl_missing")
        if topic is not None and not TOPIC.match(topic):
            return problem(400, "invalid_topic")
        urgency = (urgency or "normal").lower()
        if urgency not in URGENCIES:
            return problem(400, "invalid_urgency")
        body = await request.body()
        if len(body) > (MAX_PAYLOAD if device.transport == "ws" else MAX_MOBILE_PAYLOAD):
            return problem(413, "payload_too_large")
        if not body:
            return problem(400, "empty_payload")
        ttl_s = min(int(ttl), MAX_TTL)
        if device.transport != "ws":
            return await forward(device, Push(ep.id, body, ttl_s, urgency, topic))
        if ttl_s == 0 and not hub.connected(ep.device_id):
            return Response(status_code=201)  # RFC 8030 § 5.2: TTL 0 nur bei sofortiger Zustellung
        msg_id = store.put(ep, body, max(ttl_s, 30), topic, urgency)
        hub.wake(ep.device_id)
        return Response(status_code=201, headers={"Location": f"{public_url}/v1/messages/{msg_id}", "TTL": str(ttl_s)})

    @app.websocket("/v1/stream")
    async def stream(ws: WebSocket):
        device_id = device_of(ws.headers.get("authorization"))
        device = store.device(device_id) if device_id else None
        if device is None or device.transport != "ws":
            await ws.close(code=1008)  # vor dem accept: Handshake wird mit 403 abgelehnt
            return
        await ws.accept()
        store.touch(device_id)
        wake, old = hub.attach(device_id, ws)
        if old is not None:
            with contextlib.suppress(Exception):
                await old.close(code=4000)  # abgelöst durch eine neue Verbindung desselben Geräts
        sent: set[str] = set()

        async def sender() -> None:
            while True:
                for m in store.pending(device_id, skip=sent):
                    await ws.send_json({"type": "msg", "id": m.id, "endpoint_id": m.endpoint_id,
                                        "payload": b64e(m.payload), "urgency": m.urgency, "topic": m.topic})
                    sent.add(m.id)
                wake.clear()
                await wake.wait()

        async def receiver() -> None:
            while True:
                data = await ws.receive_json()
                if isinstance(data, dict) and data.get("type") == "ack" and isinstance(data.get("id"), str):
                    store.ack(device_id, data["id"])
                    sent.discard(data["id"])

        tasks = [asyncio.create_task(sender()), asyncio.create_task(receiver())]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        except WebSocketDisconnect:
            pass
        finally:
            for t in tasks:
                t.cancel()
            for t in tasks:
                with contextlib.suppress(BaseException):
                    await t
            hub.detach(device_id, ws)
            store.touch(device_id)

    return app


def __getattr__(name: str):
    """`uvicorn clubforge.pushgw.app:app`: erst beim Zugriff bauen, damit der Import ohne Umgebung (Tests) gelingt."""
    if name == "app":
        globals()["app"] = create_app()
        return globals()["app"]
    raise AttributeError(name)
