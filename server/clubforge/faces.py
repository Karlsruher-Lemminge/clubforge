"""Gesicht im Profilbild finden (F-MEM-04): Vorschlag für den Ausschnitt und Hinweis, wenn man die Person kaum erkennt.

YuNet (OpenCV Zoo, MIT, `models/`) läuft auf der CPU im Prozess der API. Es sagt nur, wo ein Gesicht ist und wie groß,
nie wessen: keine Merkmale, kein Vergleich, keine Wiedererkennung. Das Ergebnis geht allein an die anfragende Person
zurück; Bild und Ergebnis stehen weder in Datenbank noch in Log oder Speicher.

Fehlt das Modell oder scheitert es, gibt es keinen Vorschlag; Hochladen geht immer.
"""

import logging
import math
import os
import threading
from pathlib import Path
from typing import TYPE_CHECKING

import numpy as np
from PIL import Image

if TYPE_CHECKING:
    import onnxruntime

log = logging.getLogger("clubforge.faces")

MODEL = Path(__file__).parent / "models" / "face_detection_yunet_2023mar.onnx"
SIDE = 640  # festes Eingangsmaß des Modells
STRIDES = (8, 16, 32)
MIN_SCORE = 0.6
THREADS = 2

_lock = threading.Lock()
_session: "onnxruntime.InferenceSession | None" = None
_broken = False


class Unavailable(Exception):
    """Modell fehlt oder lässt sich nicht laden oder rechnen."""


def available() -> bool:
    return not _broken and MODEL.is_file()


def _load() -> "onnxruntime.InferenceSession":
    """Einmal je Prozess und erst beim ersten Bild: Die meisten Worker der API brauchen es nie."""
    global _session, _broken
    with _lock:
        if _session is None:
            if not available():
                raise Unavailable
            # Ab Werk meldet onnxruntime Nutzungsdaten an Microsoft, schon beim Import; das Image setzt es auch selbst
            os.environ.setdefault("ORT_DISABLE_TELEMETRY", "1")
            try:
                import onnxruntime

                opts = onnxruntime.SessionOptions()
                opts.intra_op_num_threads = THREADS
                opts.inter_op_num_threads = 1
                opts.enable_cpu_mem_arena = False  # gibt den Speicher nach jedem Bild zurück
                _session = onnxruntime.InferenceSession(str(MODEL), opts, providers=["CPUExecutionProvider"])
            except Exception as e:  # noqa: BLE001 – ohne Gesichtsprüfung geht alles andere weiter
                _broken = True
                log.warning("Gesichtsprüfung nicht verfügbar: %s", type(e).__name__)
                raise Unavailable from e
        return _session


def _run(x: np.ndarray) -> dict[str, np.ndarray]:
    s = _load()
    return dict(zip([o.name for o in s.get_outputs()], s.run(None, {s.get_inputs()[0].name: x}), strict=True))


def decode(out: dict[str, np.ndarray]) -> list[tuple[float, float, float, float, float]]:
    """Rohe Ausgaben in (Sicherheit, x, y, Breite, Höhe) in Pixeln des Eingangs. Je Raster steht eine Zeile pro Zelle;
    die Mitte zählt ab der Zelle, Breite und Höhe sind logarithmisch. Überlappende bleiben stehen: Gebraucht wird nur
    eines (`best`)."""
    found = []
    for st in STRIDES:
        n = SIDE // st
        score = np.sqrt(np.clip(out[f"cls_{st}"][0, :, 0], 0, 1) * np.clip(out[f"obj_{st}"][0, :, 0], 0, 1))
        box = out[f"bbox_{st}"][0]
        for i in np.flatnonzero(score >= MIN_SCORE):
            dx, dy, lw, lh = (float(v) for v in box[i, :4])
            w, h = math.exp(min(lw, 10)) * st, math.exp(min(lh, 10)) * st
            found.append((float(score[i]), (int(i) % n + dx) * st - w / 2, (int(i) // n + dy) * st - h / 2, w, h))
    return found


def best(found: list[tuple[float, float, float, float, float]]) -> tuple[float, float, float, float] | None:
    """Das größte, gewichtet mit der Sicherheit: Auf Gruppenfotos ist das meist, wer vorn steht."""
    return max(found, key=lambda f: f[0] * f[4])[1:] if found else None


def find(im: Image.Image) -> dict[str, float] | None:
    """Passendstes Gesicht als Anteile des Bildes (`x`, `y` links oben, `width`, `height`) oder `None`. Das Modell kennt
    Gesichter bis etwa zur halben Kante; füllt eines das Bild, findet es erst der zweite, kleinere Durchgang."""
    return _find(im, SIDE) or _find(im, SIDE // 2)


def _find(im: Image.Image, side: int) -> dict[str, float] | None:
    k = side / max(im.size)
    size = (max(1, round(im.width * k)), max(1, round(im.height * k)))
    # links oben eingepasst, der Rest bleibt schwarz; durchsichtige Stellen werden weiß wie in der App
    canvas = Image.new("RGB", (SIDE, SIDE))
    small = im.resize(size, Image.Resampling.BICUBIC)
    if small.mode == "RGBA":
        canvas.paste((255, 255, 255), (0, 0, *size))
        canvas.paste(small, (0, 0), small)
    else:
        canvas.paste(small.convert("RGB"), (0, 0))
    x = np.asarray(canvas, np.float32)[:, :, ::-1].transpose(2, 0, 1)[None].copy()  # BGR, 0 bis 255
    try:
        box = best(decode(_run(x)))
    except Unavailable:
        raise
    except Exception as e:  # noqa: BLE001 – nur die Art des Fehlers, nichts vom Bild
        log.warning("Gesichtsprüfung gescheitert: %s", type(e).__name__)
        raise Unavailable from e
    if box is None:
        return None
    left, top = max(0.0, box[0] / size[0]), max(0.0, box[1] / size[1])
    right, bottom = min(1.0, (box[0] + box[2]) / size[0]), min(1.0, (box[1] + box[3]) / size[1])
    if right <= left or bottom <= top:
        return None
    return {"x": round(left, 4), "y": round(top, 4), "width": round(right - left, 4), "height": round(bottom - top, 4)}
