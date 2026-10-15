"""PDF-Vorschau isoliert (Compose-Dienst `pdfrender`, SPEC-v2 § Dateien): rendert die erste Seite mit pdftoppm.

Läuft aus demselben Image wie API und Worker, aber ohne Netz (`network_mode: none`), ohne Geheimnisse in der Umgebung,
mit schreibgeschütztem Dateisystem, ohne Capabilities und unter eigener UID. Deshalb nur die Standardbibliothek: kein
`clubforge.config`, keine Datenbank, kein S3.

Austausch über ein gemeinsames tmpfs-Verzeichnis (Volume `pdfrender`):
- Der Worker legt `in/<id>.pdf` ab (erst `.part`, dann umbenannt).
- Dieser Dienst schreibt `out/<id>.png` oder `out/<id>.err` (Grund in einer Zeile) und löscht die Eingabe.
- `ready` wird bei jedem Durchlauf berührt: Ist die Datei alt oder fehlt sie, läuft der Dienst nicht, und der Worker
  lässt die Vorschau aus.

pdftoppm läuft über `prlimit` (Speicher, CPU-Zeit, Dateigröße), mit `-q`, ohne Ausgabe und mit Zeitlimit.
"""

import re
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path

PDFTOPPM = "/usr/bin/pdftoppm"
PRLIMIT = "/usr/bin/prlimit"
TIMEOUT_S = 20  # Wanduhr je Datei; danach wird pdftoppm beendet
CPU_S = 15
MEMORY = 512 * 1024 * 1024  # Adressraum von pdftoppm
OUTPUT = 64 * 1024 * 1024  # größte Datei, die pdftoppm schreiben darf
RENDER_PX = 1024  # längere Seite beim Rendern; der Worker verkleinert danach auf die Vorschau
POLL_S = 0.5
NAME = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


class RenderError(Exception):
    """Das PDF ließ sich nicht rendern (kaputt, Zeit-, Speicher- oder Größenlimit)."""


def render(src: Path, dst: Path, timeout: float = TIMEOUT_S, memory: int = MEMORY) -> None:
    """Erste Seite von `src` als PNG nach `dst` (ohne Endung; pdftoppm hängt `.png` an). Keine Shell."""
    cmd = [PRLIMIT, f"--as={memory}", f"--cpu={CPU_S}", f"--fsize={OUTPUT}", "--",
           PDFTOPPM, "-q", "-f", "1", "-l", "1", "-singlefile", "-scale-to", str(RENDER_PX), "-png", str(src), str(dst)]
    try:
        subprocess.run(cmd, check=True, timeout=timeout, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, env={"PATH": "/usr/bin:/bin", "HOME": "/tmp"}, cwd=dst.parent)
    except subprocess.TimeoutExpired:
        raise RenderError("Zeitlimit") from None
    except subprocess.CalledProcessError as e:
        raise RenderError(f"pdftoppm endete mit {e.returncode}") from None
    if not dst.with_suffix(".png").is_file():
        raise RenderError("keine Ausgabe")


def setup(root: Path) -> None:
    """Verzeichnisse anlegen (für beide UIDs beschreibbar) und Reste eines früheren Laufs entfernen."""
    for sub in ("in", "out"):
        d = root / sub
        d.mkdir(exist_ok=True)
        d.chmod(0o777)
    for p in [*(root / "in").glob("*.part"), *(root / "out").glob(".*")]:
        p.unlink(missing_ok=True)


def once(root: Path, timeout: float = TIMEOUT_S, memory: int = MEMORY) -> int:
    """Alle wartenden PDFs rendern; Rückgabe: Anzahl."""
    (root / "ready").touch()
    n = 0
    for src in sorted((root / "in").glob("*.pdf")):
        fid = src.stem
        if not NAME.match(fid):
            src.unlink(missing_ok=True)
            continue
        out = root / "out"
        part = out / f".{fid}"
        try:
            render(src, part, timeout, memory)
            part.with_suffix(".png").replace(out / f"{fid}.png")
        except RenderError as e:
            part.with_suffix(".png").unlink(missing_ok=True)
            (out / f".{fid}.err").write_text(str(e))
            (out / f".{fid}.err").replace(out / f"{fid}.err")
        finally:
            src.unlink(missing_ok=True)
        n += 1
    return n


def serve(root: Path, stop: Callable[[], bool] = lambda: False, poll: float = POLL_S) -> None:
    setup(root)
    while not stop():
        if not once(root):
            time.sleep(poll)


if __name__ == "__main__":
    print("pdfrender bereit", flush=True)
    serve(Path(sys.argv[1] if len(sys.argv) > 1 else "/pdfrender"))
