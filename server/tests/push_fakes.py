"""Nachgebaute Server von Apple (HTTP/2 über TLS) und Google (OAuth und FCM) im Testprozess, dazu Schlüssel für das
Gateway. Die Tests sprechen nie mit den echten."""

import asyncio
import datetime
import ipaddress
import json
import ssl
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs

import h2.config
import h2.connection
import h2.events
import jwt
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.x509.oid import NameOID

TEAM = "TEAM123456"
APP_ID = "org.clubforge.app"
APNS_KEY = ec.generate_private_key(ec.SECP256R1())
FCM_KEY = rsa.generate_private_key(65537, 2048)


def pem(key) -> bytes:
    return key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                             serialization.NoEncryption())


@dataclass
class Seen:
    path: str
    headers: dict[str, str]
    body: dict
    conn: int = 0


def tls(tmp: Path) -> tuple[ssl.SSLContext, ssl.SSLContext]:
    """Kontext für Server und Client mit einem eigenen Zertifikat für 127.0.0.1."""
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "apns.example.org")])
    now = datetime.datetime.now(datetime.UTC)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(1).not_valid_before(now - datetime.timedelta(hours=1))
            .not_valid_after(now + datetime.timedelta(days=1))
            .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]), False)
            .add_extension(x509.BasicConstraints(ca=True, path_length=None), True).sign(key, hashes.SHA256()))
    (tmp / "apns.crt").write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    (tmp / "apns.key").write_bytes(pem(key))
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(tmp / "apns.crt", tmp / "apns.key")
    server.set_alpn_protocols(["h2"])  # nur HTTP/2, wie Apple
    return server, ssl.create_default_context(cafile=str(tmp / "apns.crt"))


Reply = tuple[int, dict] | str  # Status und JSON, oder "hang" (keine Antwort) bzw. "goaway" (Verbindung beenden)


@dataclass
class FakeApns:
    """`reply(seen)` bestimmt die Antwort; Standard ist 200."""

    tmp: Path
    reply: Callable[[Seen], Reply] = lambda _: (200, {})
    seen: list[Seen] = field(default_factory=list)
    conns: int = 0

    def __post_init__(self) -> None:
        self._server_ctx, self.verify = tls(self.tmp)
        self._loop = asyncio.new_event_loop()
        ready = threading.Event()

        async def start() -> None:
            self._server = await asyncio.start_server(self._serve, "127.0.0.1", 0, ssl=self._server_ctx)
            self.url = f"https://127.0.0.1:{self._server.sockets[0].getsockname()[1]}"
            ready.set()

        def run() -> None:
            self._loop.create_task(start())
            self._loop.run_forever()

        threading.Thread(target=run, daemon=True).start()
        assert ready.wait(5)

    def stop(self) -> None:
        async def end() -> None:
            others = [t for t in asyncio.all_tasks() if t is not asyncio.current_task()]
            for t in others:
                t.cancel()
            await asyncio.gather(*others, return_exceptions=True)
            self._loop.stop()

        asyncio.run_coroutine_threadsafe(end(), self._loop)

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self.conns += 1
        no = self.conns
        conn = h2.connection.H2Connection(h2.config.H2Configuration(client_side=False, header_encoding="utf-8"))
        conn.initiate_connection()
        writer.write(conn.data_to_send())
        open_: dict[int, tuple[dict, bytearray]] = {}
        try:
            while data := await reader.read(65536):
                for ev in conn.receive_data(data):
                    if isinstance(ev, h2.events.RequestReceived):
                        open_[ev.stream_id] = (dict(ev.headers), bytearray())
                    elif isinstance(ev, h2.events.DataReceived):
                        open_[ev.stream_id][1].extend(ev.data)
                        conn.acknowledge_received_data(ev.flow_controlled_length, ev.stream_id)
                    elif isinstance(ev, h2.events.StreamEnded):
                        headers, body = open_.pop(ev.stream_id)
                        s = Seen(headers[":path"], headers, json.loads(bytes(body)), no)
                        self.seen.append(s)
                        out = self.reply(s)
                        if out == "goaway":
                            conn.close_connection()
                            writer.write(conn.data_to_send())
                            return
                        if out != "hang":
                            status, answer = out
                            conn.send_headers(ev.stream_id, [(":status", str(status))], end_stream=not answer)
                            if answer:
                                conn.send_data(ev.stream_id, json.dumps(answer).encode(), end_stream=True)
                writer.write(conn.data_to_send())
        except (ConnectionError, ssl.SSLError):
            pass
        finally:
            writer.close()


class FakeFcm:
    """OAuth unter /token, FCM unter /v1/projects/…; `reply(seen)` bestimmt die Antwort von FCM."""

    def __init__(self) -> None:
        self.reply: Callable[[Seen], tuple[int, dict]] = lambda _: (200, {"name": "projects/p/messages/1"})
        self.auth: Callable[[], tuple[int, dict]] = lambda: (200, {"access_token": f"tok{len(self.logins)}",
                                                                   "expires_in": 3599})
        self.headers: dict[str, str] = {}
        self.seen: list[Seen] = []
        self.logins: list[dict] = []
        fake = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def do_POST(self) -> None:  # noqa: N802
                raw = self.rfile.read(int(self.headers["Content-Length"]))
                if self.path == "/token":
                    form = parse_qs(raw.decode())
                    fake.logins.append(jwt.decode(form["assertion"][0], FCM_KEY.public_key(), algorithms=["RS256"],
                                                  audience="https://oauth2.googleapis.com/token"))
                    status, answer = fake.auth()
                else:
                    s = Seen(self.path, {k.lower(): v for k, v in self.headers.items()}, json.loads(raw))
                    fake.seen.append(s)
                    status, answer = fake.reply(s)
                body = json.dumps(answer).encode()
                self.send_response(status)
                for k, v in {"Content-Type": "application/json", "Content-Length": str(len(body)),
                             **fake.headers}.items():
                    self.send_header(k, v)
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_: object) -> None:
                pass

        self._http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._http.daemon_threads = True
        self.url = f"http://127.0.0.1:{self._http.server_port}"
        threading.Thread(target=self._http.serve_forever, daemon=True).start()

    def stop(self) -> None:
        self._http.shutdown()


def fcm_error(status: int, name: str, code: str | None = None, field_: str | None = None) -> tuple[int, dict]:
    details = []
    if code:
        details.append({"@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", "errorCode": code})
    if field_:
        details.append({"@type": "type.googleapis.com/google.rpc.BadRequest",
                        "fieldViolations": [{"field": field_, "description": "Invalid"}]})
    return status, {"error": {"code": status, "message": "x", "status": name, "details": details}}
