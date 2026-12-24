"""Videos umwandeln, isoliert (Compose-Dienst `video`, Profil `video`): MP4 (H.264, AAC, höchstens 720p) und Standbild.

Läuft im Image `…-video` (Server plus ffmpeg), aber wie `pdfrender` ohne Netz, ohne Geheimnisse in der Umgebung, mit
schreibgeschütztem Dateisystem, ohne Capabilities und unter eigener UID. Deshalb nur die Standardbibliothek: kein
`clubforge.config`, keine Datenbank, kein S3.

Austausch über ein gemeinsames Verzeichnis (Volume `video`, auf der Platte: Quellen sind bis 1 GB groß):
- Der Worker legt `in/<id>.<mov|mkv>.<höchstdauer in s>` ab (erst `.part`, dann umbenannt).
- Dieser Dienst schreibt `out/<id>.mp4` und `out/<id>.png`, zuletzt `out/<id>.json` (Maße und Dauer oder `error`), und
  löscht die Eingabe. Verschwindet sie vorher, hat der Worker aufgegeben, und die Umwandlung bricht ab.
- `ready` wird ständig berührt: Ist die Datei alt oder fehlt sie, läuft der Dienst nicht, und die App bietet keine
  Videos an.

Alle wartenden Dateien laufen gleichzeitig, höchstens `MAX_PARALLEL`; wie viele es sind, bestimmt der Worker.
"""

import json
import math
import os
import re
import signal
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

DIR = Path(os.environ.get("CF_VIDEO_DIR") or "/video")
READY_S = 30  # so alt darf das Lebenszeichen sein
FFMPEG, FFPROBE, PRLIMIT = "/usr/bin/ffmpeg", "/usr/bin/ffprobe", "/usr/bin/prlimit"
MAX_PARALLEL = 4
SHORT_SIDE, MAX_FPS = 720, 30
MAX_SIDE = 8192  # größere Bilder brauchen beim Dekodieren zu viel Speicher
CONTAINERS = {"mov": "mov", "mkv": "matroska"}  # Kürzel im Dateinamen → Demuxer (nie raten lassen)
# Nur was Handys, Kameras und Browser liefern: jeder weitere Decoder ist Angriffsfläche
VIDEO_CODECS = {"h264", "hevc", "av1", "vp8", "vp9", "mpeg4", "mjpeg"}
AUDIO_CODECS = {"aac", "mp3", "opus", "vorbis", "flac", "alac", "ac3", "eac3", "amr_nb", "amr_wb", "pcm_s16le",
                "pcm_s16be", "pcm_s24le", "pcm_s24be", "pcm_mulaw", "pcm_alaw"}
DECODERS = "h264,hevc,libdav1d,vp8,vp9,mpeg4,mjpeg,aac,mp3float,opus,vorbis,flac,alac,ac3,eac3,amrnb,amrwb," \
           "pcm_s16le,pcm_s16be,pcm_s24le,pcm_s24be,pcm_mulaw,pcm_alaw,png"
SAFE = ["-protocol_whitelist", "file", "-codec_whitelist", DECODERS]
HDR = {"smpte2084", "arib-std-b67"}  # PQ und HLG; ohne Umrechnung wären die Farben blass
MEMORY = 6 * 1024 * 1024 * 1024  # Adressraum; den wirklichen Verbrauch begrenzt der Container
PROBE_S = 30
POLL_S = 0.5
KEEP_S = 600  # so lange liegt ein Ergebnis höchstens; der Worker fragt jede halbe Sekunde
NAME = re.compile(r"^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(mov|mkv)\.(\d{1,4})$")
ENV = {"PATH": "/usr/bin:/bin", "HOME": "/tmp", "LC_ALL": "C.UTF-8"}


class ConvertError(Exception):
    """Das Video ließ sich nicht umwandeln; `code` steht in der Antwort an den Worker."""

    def __init__(self, code: str, detail: str = ""):
        super().__init__(detail or code)
        self.code = code


class Gone(Exception):
    """Der Worker hat die Eingabe zurückgezogen."""


def ready() -> bool:
    """Läuft der Dienst? (Aufruf in API und Worker)"""
    try:
        return time.time() - (DIR / "ready").lstat().st_mtime < READY_S
    except OSError:
        return False


def max_output(seconds: int) -> int:
    """Größte Datei, die ffmpeg schreiben darf: rund das Doppelte dessen, was die Bitrate erlaubt."""
    return 8 * 1024 * 1024 + (seconds + 5) * 700_000


def timeout_s(seconds: int) -> int:
    """Wanduhr je Video. Großzügig: ein kleiner Server rechnet an 4K ein Vielfaches der Spieldauer, und mehrere Videos
    teilen sich die Kerne."""
    return 180 + 40 * seconds


def _run(cmd: list[str], timeout: float, fsize: int, alive: Callable[[], bool], out: bool = False) -> bytes:
    """Programm ohne Shell mit Grenzen für Speicher, Dateigröße und Zeit; bricht ab, sobald `alive` falsch wird."""
    limits = [PRLIMIT, f"--as={MEMORY}", f"--fsize={fsize}", f"--cpu={int(timeout * MAX_PARALLEL) + 1}", "--core=0",
              "--"]
    # Die Ausgabe landet in einer Datei: volle Pipes können so nichts anhalten, und `fsize` begrenzt auch sie
    with open(os.memfd_create("out"), "w+b") as stdout:
        p = subprocess.Popen(limits + cmd, stdin=subprocess.DEVNULL, stdout=stdout if out else subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL, env=ENV, start_new_session=True)
        try:
            deadline = time.monotonic() + timeout
            while True:
                try:
                    code = p.wait(min(0.5, timeout))
                    break
                except subprocess.TimeoutExpired:
                    if not alive():
                        raise Gone from None
                    if time.monotonic() > deadline:
                        raise ConvertError("timeout") from None
        finally:
            if p.poll() is None:
                os.killpg(p.pid, signal.SIGKILL)
                p.wait()
        if code != 0:
            raise ConvertError("failed", f"{Path(cmd[0]).name} endete mit {code}")
        stdout.seek(0)
        return stdout.read(1024 * 1024)


def _num(v: object) -> float:
    try:
        f = float(v)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return 0.0
    return f if math.isfinite(f) and f > 0 else 0.0


def probe(src: Path, demuxer: str, alive: Callable[[], bool] = lambda: True) -> dict:
    """Erste brauchbare Bild- und Tonspur, Dauer und Maße laut Datei (nur Angaben, gerechnet wird mit Grenzen)."""
    raw = _run([FFPROBE, "-v", "quiet", *SAFE, "-f", demuxer, "-show_entries",
                "format=duration:stream=index,codec_type,codec_name,width,height,duration,color_transfer"
                ":stream_disposition=attached_pic:stream_side_data=rotation",
                "-of", "json", str(src)], PROBE_S, 1024 * 1024, alive, out=True)
    try:
        info = json.loads(raw)
    except ValueError:
        raise ConvertError("failed", "ffprobe ohne Ergebnis") from None
    streams = info.get("streams") or []
    video = next((s for s in streams if s.get("codec_type") == "video" and s.get("codec_name") in VIDEO_CODECS
                  and not (s.get("disposition") or {}).get("attached_pic")), None)
    if video is None:
        raise ConvertError("unsupported", "keine lesbare Bildspur")
    if not 0 < max(video.get("width") or 0, video.get("height") or 0) <= MAX_SIDE:
        raise ConvertError("unsupported", "Bildmaße")
    # iPhones legen neben AAC eine Raumklangspur ab, die ffmpeg nicht kennt: die erste bekannte zählt
    audio = next((s for s in streams if s.get("codec_type") == "audio" and s.get("codec_name") in AUDIO_CODECS), None)
    return {"video": int(video["index"]), "audio": None if audio is None else int(audio["index"]),
            "duration": _num((info.get("format") or {}).get("duration")) or _num(video.get("duration")),
            "hdr": video.get("color_transfer") if video.get("color_transfer") in HDR else None}


def _filters(hdr: str | None) -> str:
    # kürzere Seite höchstens 720, nie vergrößern, gerade Maße (H.264); gedreht hat ffmpeg schon vorher
    short = f"trunc(min({SHORT_SIDE},{{}})/2)*2"
    scale = (f"scale=w='if(lte(iw,ih),{short.format('iw')},-2)':h='if(lte(iw,ih),-2,{short.format('ih')})'"
             f":flags=bicubic")
    if not hdr:
        return f"{scale},format=yuv420p"
    # erst verkleinern (spart Rechenzeit), dann auf den Farbraum gewöhnlicher Bildschirme abbilden
    return (f"{scale},zscale=tin={hdr}:min=bt2020nc:pin=bt2020:rin=tv:t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,"
            "tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p")


def threads() -> int:
    """So viele, wie der Container Kerne bekommt (`CF_VIDEO_CPUS`); ffmpeg sähe sonst alle Kerne des Hosts."""
    return max(1, min(16, math.ceil(_num(os.environ.get("CF_VIDEO_CPUS")) or os.cpu_count() or 1)))


def convert(src: Path, demuxer: str, seconds: int, mp4: Path, png: Path,
            alive: Callable[[], bool] = lambda: True, timeout: float | None = None) -> dict:
    """`src` nach `mp4` (H.264/AAC, vorne abspielbar, ohne Metadaten) und `png` (Standbild). Längeres als `seconds` wird
    nicht gekürzt, sondern abgelehnt."""
    p = probe(src, demuxer, alive)
    if p["duration"] > seconds + 1:  # eine Sekunde Spielraum: „30 Sekunden“ am Handy sind oft 30,4
        raise ConvertError("too_long")
    n = str(threads())
    cmd = [FFMPEG, "-v", "quiet", "-nostdin", "-y", *SAFE, "-threads", n, "-f", demuxer, "-i", str(src),
           "-map", f"0:{p['video']}"]
    if p["audio"] is not None:
        cmd += ["-map", f"0:{p['audio']}", "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000"]
    # Die Dauer in der Datei kann falsch sein: hier endet sie spätestens, geprüft wird das Ergebnis
    cmd += ["-t", str(seconds + 2), "-vf", _filters(p["hdr"]), "-fpsmax", str(MAX_FPS), "-filter_threads", n,
            "-c:v", "libx264", "-threads", n, "-preset", "veryfast", "-crf", "24", "-maxrate", "2500k",
            "-bufsize", "5000k", "-profile:v", "high", "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
            "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact", "-movflags", "+faststart",
            "-f", "mp4", str(mp4)]
    _run(cmd, timeout or timeout_s(seconds), max_output(seconds), alive)
    out = json.loads(_run([FFPROBE, "-v", "quiet", *SAFE, "-f", "mov", "-select_streams", "v:0", "-show_entries",
                           "format=duration:stream=width,height,sample_aspect_ratio", "-of", "json", str(mp4)],
                          PROBE_S, 1024 * 1024, alive, out=True))
    video, duration = (out.get("streams") or [{}])[0], _num((out.get("format") or {}).get("duration"))
    if not video.get("width") or not duration:
        raise ConvertError("failed", "keine Ausgabe")
    if duration > seconds + 1:
        raise ConvertError("too_long")
    # Nicht das erste Bild: es ist oft schwarz oder unscharf
    _run([FFMPEG, "-v", "quiet", "-nostdin", "-y", *SAFE, "-threads", "1", "-ss", f"{min(1.0, duration / 3):.2f}",
          "-f", "mov", "-i", str(mp4), "-map", "0:v:0", "-frames:v", "1", "-f", "image2", "-c:v", "png", str(png)],
         PROBE_S, 32 * 1024 * 1024, alive)
    if not png.is_file():
        raise ConvertError("failed", "kein Standbild")
    return {"width": int(video["width"]), "height": int(video["height"]), "duration_ms": round(duration * 1000)}


def setup(root: Path) -> None:
    """Verzeichnisse anlegen (für beide UIDs beschreibbar) und Reste eines früheren Laufs entfernen."""
    for sub in ("in", "out"):
        d = root / sub
        d.mkdir(exist_ok=True)
        try:
            d.chmod(0o777)
        except PermissionError:  # schon vom Worker angelegt
            pass
    for p in (root / "out").glob(".*"):
        p.unlink(missing_ok=True)


def job(root: Path, src: Path, timeout: float | None = None) -> None:
    """Eine Datei umwandeln und die Antwort ablegen (zuletzt die `.json`, erst damit ist das Ergebnis vollständig)."""
    m = NAME.match(src.name)
    if m is None:
        return
    fid, box, seconds = m[1], m[2], int(m[3])
    out = root / "out"
    mp4, png, answer = (out / f".{fid}.{e}" for e in ("mp4", "png", "json"))
    try:
        try:
            res = convert(src, CONTAINERS[box], seconds, mp4, png, src.exists, timeout)
            if not src.exists():  # sonst holte das Ergebnis niemand mehr ab
                raise Gone
            mp4.replace(out / f"{fid}.mp4")
            png.replace(out / f"{fid}.png")
        except ConvertError as e:
            print(f"{fid}: {e.code} {e}", flush=True)
            res = {"error": e.code}
        answer.write_text(json.dumps(res))
        answer.replace(out / f"{fid}.json")
    except Gone:
        print(f"{fid}: zurückgezogen", flush=True)
    finally:
        for p in (mp4, png, answer, src):
            p.unlink(missing_ok=True)


def sweep(root: Path) -> None:
    """Ergebnisse, die der Worker nicht mehr abholt (zog die Eingabe zurück, als das Video gerade fertig war)."""
    for p in (root / "out").iterdir():
        try:
            if not p.name.startswith(".") and p.lstat().st_mtime < time.time() - KEEP_S:
                p.unlink()
        except OSError:  # inzwischen abgeholt
            pass


def serve(root: Path, stop: Callable[[], bool] = lambda: False, poll: float = POLL_S) -> None:
    setup(root)
    running: dict[str, threading.Thread] = {}
    while not stop():
        (root / "ready").touch()
        sweep(root)
        running = {k: t for k, t in running.items() if t.is_alive()}
        for src in sorted((root / "in").iterdir(), key=lambda p: p.name):
            if len(running) >= MAX_PARALLEL:
                break
            if src.name in running or not NAME.match(src.name):
                continue
            t = threading.Thread(target=job, args=(root, src), name=src.name, daemon=True)
            running[src.name] = t
            t.start()
        time.sleep(poll)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    print(f"video bereit ({threads()} Threads)", flush=True)
    serve(Path(sys.argv[1] if len(sys.argv) > 1 else "/video"))
