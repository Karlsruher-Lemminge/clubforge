"""Prüfung der Datensätze: dieselben Fälle liest die App (`packages/core/src/record-schema.test.ts`), damit ein Formular
vor dem Absenden nach denselben Regeln prüft wie der Server. Ohne Datenbank: `pytest --noconftest`."""

import json
from pathlib import Path

import pytest

from clubforge.plugins.record_schema import ONLINE_BYTES, check_schema, validate

DATA = json.loads((Path(__file__).parent / "plugin_records" / "cases.json").read_text())


@pytest.mark.parametrize("schema", DATA["schemas"])
def test_schemas_sind_gueltig(schema):
    check_schema(DATA["schemas"][schema])


@pytest.mark.parametrize("case", DATA["cases"], ids=lambda c: c["name"])
def test_gemeinsame_faelle(case):
    got = validate(DATA["schemas"][case["schema"]], case["value"], case.get("max_bytes", ONLINE_BYTES))
    assert sorted([i.path, i.message] for i in got) == sorted(case["issues"])
