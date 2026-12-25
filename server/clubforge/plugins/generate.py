"""Erzeugte Dateien der Plugin-Verträge: `python -m clubforge.plugins.generate [--check] [Zielordner …]`.

Ohne Zielordner die Fassung im Paket (`schema/`), die pytest prüft. Die Kopie unter `docs/plugins/schema/` hält die CI
mit `diff -r` gleich, weil `docs/` im Server-Image nicht liegt. Alles auf einmal: `scripts/plugin-schema.sh`."""

import json
import sys
from pathlib import Path

from . import manifest, scopes

PACKAGE_DIR = Path(__file__).parent / "schema"


def _scopes() -> dict:
    def text(v: scopes.Label | None) -> dict | None:
        return None if v is None else {"de": v.de, "en": v.en}

    return {
        "$comment": "Erzeugt aus server/clubforge/plugins/scopes.py, nicht von Hand ändern",
        "scopes": [{"key": s.key, "kind": s.kind, "label": text(s.label), "allows": text(s.allows),
                    "requires": list(s.requires), "excludes": list(s.excludes),
                    "identity": s.identity, "service": s.service, "module": s.module,
                    "groups": s.groups, "warning": text(s.warning), "in_manifest": s.in_manifest}
                   for s in (*scopes.SCOPES.values(), scopes.EXT_WRITE)],
        "act_commands": list(scopes.ACT_COMMANDS),
        "webhooks": [{"type": k, "scope": v, "always_sent": k in scopes.ALWAYS_SENT}
                     for k, v in scopes.WEBHOOKS.items()],
    }


def files() -> dict[str, str]:
    from . import reference  # lädt halb clubforge; `manifest` und `scopes` brauchen das nicht

    def dump(v: dict) -> str:
        return json.dumps(v, ensure_ascii=False, indent=2) + "\n"

    return {"manifest.v1.json": dump(manifest.json_schema()), "scopes.v1.json": dump(_scopes()),
            "referenz.v1.json": dump(reference.facts())}


def main(args: list[str]) -> int:
    check = "--check" in args
    targets = [Path(a) for a in args if a != "--check"] or [PACKAGE_DIR]
    stale = 0
    for target in targets:
        for name, content in files().items():
            path = target / name
            if check:
                if not path.is_file() or path.read_text(encoding="utf-8") != content:
                    print(f"veraltet: {path}", file=sys.stderr)
                    stale = 1
            else:
                target.mkdir(parents=True, exist_ok=True)
                path.write_text(content, encoding="utf-8")
    return stale


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
