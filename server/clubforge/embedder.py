"""Embedding-Dienst der semantischen Suche (F-SRCH-02, SPEC-v2 § 6): multilingual-e5-small als ONNX-Modell auf der CPU.

Läuft als Compose-Dienst `embeddings` (gleiches Image, `python -m clubforge.embedder`), nur im internen Netz, ohne
Geheimnisse; das Modell legt `deploy/embeddings.sh` ins Volume (`model.onnx`, `tokenizer.json`). Die Schnittstelle folgt
text-embeddings-inference (`POST /embed` mit `inputs`, Antwort eine Liste von Vektoren; `GET /health`), damit sich
dort auch ein TEI eintragen lässt. TEI selbst gibt es für die CPU nur für amd64; dieser Dienst läuft auch auf arm64.

Vektoren: Mittelwert der Token über die Aufmerksamkeitsmaske, auf Länge 1 normiert (wie bei e5 vorgesehen). Die
Vorsilben „query: “ bzw. „passage: “ setzt der Aufrufer (`embeddings.py`).
"""

import json
import logging
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# Ab Werk meldet onnxruntime Nutzungsdaten an Microsoft, schon beim Import
os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")

import numpy as np
import onnxruntime as ort
from tokenizers import Tokenizer

log = logging.getLogger("clubforge.embedder")

MODEL_DIR = os.environ.get("CF_EMBEDDER_MODEL_DIR", "/models/multilingual-e5-small")
PORT = int(os.environ.get("CF_EMBEDDER_PORT", "8080"))
THREADS = int(os.environ.get("CF_EMBEDDER_THREADS", "2"))
MAX_TOKENS = 512
MAX_INPUTS = 64
MAX_BODY = 1_000_000


class Model:
    def __init__(self, path: str) -> None:
        self.tok = Tokenizer.from_file(os.path.join(path, "tokenizer.json"))
        self.tok.enable_truncation(max_length=MAX_TOKENS)
        pad = self.tok.token_to_id("<pad>")
        self.tok.enable_padding(pad_id=pad if pad is not None else 0, pad_token="<pad>")
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = THREADS
        opts.inter_op_num_threads = 1
        self.sess = ort.InferenceSession(os.path.join(path, "model.onnx"), opts, providers=["CPUExecutionProvider"])
        self.inputs = {i.name for i in self.sess.get_inputs()}

    def embed(self, texts: list[str]) -> list[list[float]]:
        enc = self.tok.encode_batch(texts)
        ids = np.array([e.ids for e in enc], dtype=np.int64)
        mask = np.array([e.attention_mask for e in enc], dtype=np.int64)
        feed = {"input_ids": ids, "attention_mask": mask}
        if "token_type_ids" in self.inputs:
            feed["token_type_ids"] = np.zeros_like(ids)
        hidden = self.sess.run(None, feed)[0]  # (Stapel, Token, Dimension)
        m = mask[..., None].astype(np.float32)
        vec = (hidden * m).sum(axis=1) / np.clip(m.sum(axis=1), 1e-9, None)
        vec /= np.clip(np.linalg.norm(vec, axis=1, keepdims=True), 1e-12, None)
        return vec.astype(np.float32).tolist()


def make_server(model: Model, port: int = PORT) -> ThreadingHTTPServer:
    # Höchstens zwei Anfragen gleichzeitig rechnen: die CPU teilt sich der Dienst mit Datenbank und API
    busy = threading.BoundedSemaphore(2)

    class Handler(BaseHTTPRequestHandler):
        def _send(self, status: int, body: object) -> None:
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:  # noqa: N802
            self._send(200, {"status": "ok"}) if self.path == "/health" else self._send(404, {"error": "not found"})

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/embed":
                return self._send(404, {"error": "not found"})
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0 or n > MAX_BODY:
                return self._send(413, {"error": "body too large or empty"})
            try:
                body = json.loads(self.rfile.read(n))
                inputs = body["inputs"]
                inputs = [inputs] if isinstance(inputs, str) else inputs
                if not (isinstance(inputs, list) and 0 < len(inputs) <= MAX_INPUTS
                        and all(isinstance(x, str) for x in inputs)):
                    raise ValueError
            except (ValueError, KeyError, TypeError):
                return self._send(422, {"error": f"inputs: 1 to {MAX_INPUTS} strings"})
            with busy:
                vectors = model.embed(inputs)
            self._send(200, vectors)

        def log_message(self, fmt: str, *args: object) -> None:  # Texte nie ins Log, nur Fehler
            pass

    return ThreadingHTTPServer(("0.0.0.0", port), Handler)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    if not os.path.exists(os.path.join(MODEL_DIR, "model.onnx")):
        raise SystemExit(f"Kein Modell unter {MODEL_DIR}: erst deploy/embeddings.sh ausführen")
    model = Model(MODEL_DIR)
    log.info("Modell geladen (%s), lausche auf %d", MODEL_DIR, PORT)
    make_server(model).serve_forever()


if __name__ == "__main__":
    main()
