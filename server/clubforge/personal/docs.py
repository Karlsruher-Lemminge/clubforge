"""Tabelle der Funktionen für `docs/programme.md`, aus `OPERATIONS`. Neu erzeugen: `scripts/personal-docs.sh`;
`tests/test_personal_api.py` hält beide gleich."""

import sys
from pathlib import Path

from pydantic import BaseModel

from . import RIGHT_LABEL
from .operations import OPERATIONS

BEGIN = "<!-- Anfang der erzeugten Tabelle: python -m clubforge.personal.docs -->"
END = "<!-- Ende der erzeugten Tabelle -->"


def _inputs(model: type[BaseModel]) -> str:
    out = []
    for name, f in model.model_fields.items():
        note = f.description or ""
        if f.default and not f.is_required() and f.default_factory is None:  # leer, falsch und null sagen nichts
            note = f"{note}, sonst {f.default}" if note else f"sonst {f.default}"
        out.append(f"`{name}`" + (" (Pflicht)" if f.is_required() else "") + (f": {note}" if note else ""))
    return "<br>".join(out) or "–"


def table() -> str:
    rows = [f"| `{o.name}` | {'POST' if o.writes else 'GET'} | {RIGHT_LABEL[o.right].de} | "
            f"{o.text.de} | {_inputs(o.input)} |"
            for o in OPERATIONS.values()]
    return "\n".join([BEGIN, "", "| Funktion | Aufruf | Recht | Zweck | Eingaben |",
                      "|---|---|---|---|---|", *rows, "", END])


def replaced(doc: str) -> str:
    """`doc` mit der aktuellen Tabelle zwischen den beiden Marken"""
    head, rest = doc.split(BEGIN)
    return head + table() + rest.split(END)[1]


if __name__ == "__main__":
    path = Path(sys.argv[1])
    path.write_text(replaced(path.read_text(encoding="utf-8")), encoding="utf-8")
