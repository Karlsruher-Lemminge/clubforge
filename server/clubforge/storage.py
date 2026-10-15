"""Object Storage (SPEC.md § 8.7): schlanker S3-Client mit Signatur V4 über httpx, ohne SDK.

Gebraucht werden nur PutObject, GetObject, HeadObject, DeleteObject, CreateBucket und vorsignierte GET-URLs, immer im
Pfad-Stil (`{endpoint}/{bucket}/{key}`), den Hetzner Object Storage und VaultS3 beide können. Ein SDK wie boto3 brächte
dafür mehrere zehn MB ins Image (Auftrag: ein schlankes Image).

CLI für Betrieb und Compose: `python -m clubforge.storage check` (Erreichbarkeit, Schreiben und Lesen eines
Testobjekts) und `python -m clubforge.storage ensure-bucket` (legt den Bucket an, falls nötig; idempotent).
"""

import hashlib
import hmac
import sys
from collections.abc import Iterator
from datetime import UTC, datetime
from urllib.parse import quote, urlsplit

import httpx

from .config import S3, settings

UNSIGNED = "UNSIGNED-PAYLOAD"


class StorageError(Exception):
    pass


def _h(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode(), hashlib.sha256).digest()


class Client:
    def __init__(self, cfg: S3 | None = None, timeout: float = 30):
        self.cfg = cfg or settings.s3
        if not self.cfg.enabled:
            raise StorageError("S3 ist nicht eingerichtet")
        self.host = urlsplit(self.cfg.endpoint).netloc
        self.http = httpx.Client(timeout=timeout)

    # ------------------------------------------------------------ Signatur V4

    def _key(self, key: str) -> str:
        return f"{self.cfg.prefix}/{key}" if self.cfg.prefix else key

    def _path(self, key: str | None) -> str:
        path = f"/{self.cfg.bucket}"
        if key is not None:
            path += "/" + quote(self._key(key), safe="/-_.~")
        return path

    def _scope(self, now: datetime) -> tuple[str, str]:
        day = now.strftime("%Y%m%d")
        return day, f"{day}/{self.cfg.region}/s3/aws4_request"

    def _signature(self, now: datetime, canonical: str) -> str:
        day, scope = self._scope(now)
        to_sign = f"AWS4-HMAC-SHA256\n{now.strftime('%Y%m%dT%H%M%SZ')}\n{scope}\n{_h(canonical.encode())}"
        k = _sign(("AWS4" + self.cfg.secret_key).encode(), day)
        for part in (self.cfg.region, "s3", "aws4_request"):
            k = _sign(k, part)
        return hmac.new(k, to_sign.encode(), hashlib.sha256).hexdigest()

    def _request(self, method: str, key: str | None, body: bytes = b"", headers: dict | None = None,
                 stream: bool = False) -> httpx.Response:
        now = datetime.now(UTC)
        payload = _h(body)
        hdrs = {"host": self.host, "x-amz-content-sha256": payload, "x-amz-date": now.strftime("%Y%m%dT%H%M%SZ"),
                **{k.lower(): v for k, v in (headers or {}).items()}}
        signed = ";".join(sorted(hdrs))
        canonical_headers = "".join(f"{k}:{str(hdrs[k]).strip()}\n" for k in sorted(hdrs))
        path = self._path(key)
        canonical = f"{method}\n{path}\n\n{canonical_headers}\n{signed}\n{payload}"
        _, scope = self._scope(now)
        hdrs["authorization"] = (f"AWS4-HMAC-SHA256 Credential={self.cfg.access_key}/{scope}, "
                                 f"SignedHeaders={signed}, Signature={self._signature(now, canonical)}")
        del hdrs["host"]
        req = self.http.build_request(method, self.cfg.endpoint + path, content=body or None, headers=hdrs)
        return self.http.send(req, stream=stream)

    # ------------------------------------------------------------ Operationen

    def put(self, key: str, data: bytes, content_type: str) -> None:
        r = self._request("PUT", key, data, {"content-type": content_type})
        if r.status_code != 200:
            raise StorageError(f"PutObject {r.status_code}: {r.text[:200]}")

    def get(self, key: str) -> bytes:
        r = self._request("GET", key)
        if r.status_code == 404:
            raise FileNotFoundError(key)
        if r.status_code != 200:
            raise StorageError(f"GetObject {r.status_code}")
        return r.content

    def stream(self, key: str) -> tuple[Iterator[bytes], dict]:
        """Objekt als Strom (Durchreichen durch die API); schließt die Verbindung am Ende selbst."""
        r = self._request("GET", key, stream=True)
        if r.status_code != 200:
            r.close()
            if r.status_code == 404:
                raise FileNotFoundError(key)
            raise StorageError(f"GetObject {r.status_code}")

        def chunks() -> Iterator[bytes]:
            try:
                yield from r.iter_bytes(64 * 1024)
            finally:
                r.close()

        return chunks(), {k: r.headers[k] for k in ("content-type", "content-length") if k in r.headers}

    def exists(self, key: str) -> bool:
        r = self._request("HEAD", key)
        if r.status_code in (200, 404):
            return r.status_code == 200
        raise StorageError(f"HeadObject {r.status_code}")

    def delete(self, key: str) -> None:
        r = self._request("DELETE", key)
        if r.status_code not in (200, 204, 404):
            raise StorageError(f"DeleteObject {r.status_code}")

    def ensure_bucket(self) -> bool:
        """Bucket anlegen, falls er fehlt (VaultS3 im Testsystem). True = neu angelegt."""
        r = self._request("HEAD", None)
        if r.status_code == 200:
            return False
        r = self._request("PUT", None)
        if r.status_code == 200:
            return True
        if r.status_code == 409:  # BucketAlreadyOwnedByYou
            return False
        raise StorageError(f"CreateBucket {r.status_code}: {r.text[:200]}")

    def presigned_get(self, key: str, expires_s: int = 300, filename: str | None = None,
                      content_type: str | None = None) -> str:
        """Vorsignierte GET-URL (SPEC.md § 8.7: 5 Minuten). `filename` erzwingt den Download unter diesem Namen,
        `content_type` den Typ der Antwort; beide sind mitsigniert."""
        now = datetime.now(UTC)
        _, scope = self._scope(now)
        q = {"X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": f"{self.cfg.access_key}/{scope}",
             "X-Amz-Date": now.strftime("%Y%m%dT%H%M%SZ"), "X-Amz-Expires": str(expires_s),
             "X-Amz-SignedHeaders": "host"}
        if filename:
            q["response-content-disposition"] = f"attachment; filename*=UTF-8''{quote(filename, safe='')}"
        if content_type:
            q["response-content-type"] = content_type
        query = "&".join(f"{quote(k, safe='-_.~')}={quote(v, safe='-_.~')}" for k, v in sorted(q.items()))
        path = self._path(key)
        canonical = f"GET\n{path}\n{query}\nhost:{self.host}\n\nhost\n{UNSIGNED}"
        return f"{self.cfg.endpoint}{path}?{query}&X-Amz-Signature={self._signature(now, canonical)}"


def check() -> None:
    """Erreichbarkeit für check.sh: Testobjekt schreiben, lesen, löschen."""
    c = Client(timeout=10)
    key = f"check/{datetime.now(UTC).strftime('%Y%m%dT%H%M%S')}"
    c.put(key, b"clubforge", "text/plain")
    if c.get(key) != b"clubforge":
        raise StorageError("Testobjekt fehlerhaft gelesen")
    c.delete(key)


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    if not settings.s3.enabled:
        print("S3 nicht eingerichtet (CF_S3_ENDPOINT, CF_S3_BUCKET, CF_S3_ACCESS_KEY, CF_S3_SECRET_KEY)")
        sys.exit(0 if cmd == "ensure-bucket" else 2)
    try:
        if cmd == "check":
            check()
            print(f"S3 erreichbar: {settings.s3.endpoint}/{settings.s3.bucket}")
        elif cmd == "ensure-bucket":
            print("Bucket angelegt" if Client().ensure_bucket() else "Bucket vorhanden")
        else:
            print("Aufruf: python -m clubforge.storage check|ensure-bucket")
            sys.exit(2)
    except (StorageError, httpx.HTTPError) as e:
        print(f"S3-Fehler: {e}")
        sys.exit(1)
