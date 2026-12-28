"""Tatsachen für die Plugin-Doku (`plugins/reference.py`): Was dort von Hand steht, passt zum Code. Ohne Datenbank:
`pytest --noconftest tests/test_plugin_reference.py`. Ob die Datei aktuell ist, prüft
test_plugin_contracts.py."""

import ast
import inspect
import json
import re
import time
from pathlib import Path

import pytest

from clubforge import plugins, webhooks
from clubforge.plugins import reference, scopes
from clubforge.plugins.manifest import parse_manifest

PACKAGE = Path(plugins.__file__).parents[1]
HERE = Path(__file__).resolve().parent
# im Test-Container unter /app eingehängt, im Repo eine Ebene höher; fehlt beides, bricht das Laden ab
DOCS = next(p for p in (HERE.parent / "docs/plugins", HERE.parents[1] / "docs/plugins") if p.is_dir())
PAGES = [DOCS / "README.md", *sorted((DOCS / "referenz").glob("*.md"))]  # Rezepte prüft test_plugin_docs.py


def blocks(page: Path, language: str) -> list[str]:
    return re.findall(rf"^```{language}\n(.*?)^```$", page.read_text(encoding="utf-8"), re.M | re.S)


def test_rechte_ohne_funktion_prueft_niemand():
    """Schlägt an, sobald ein Endpunkt eines dieser Rechte prüft: dann in `UNWIRED_SCOPES` streichen, im Text der
    Doku („noch nicht verfügbar“) nachziehen und `scripts/plugin-docs.sh` ausführen."""
    assert reference.UNWIRED_SCOPES <= scopes.SCOPES.keys()
    used = set()
    for path in PACKAGE.rglob("*.py"):
        if path.name in ("scopes.py", "reference.py"):
            continue
        for n in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(n, ast.Constant) and n.value in reference.UNWIRED_SCOPES:
                used.add((path.name, n.value))
    assert used == set()


def _keys(name: str) -> set[str]:
    """Schlüssel der Wörterbücher, die eine Funktion aus `webhooks.py` zurückgibt, samt denen ihrer Helfer"""
    tree = ast.parse(inspect.getsource(getattr(webhooks, name)))
    out = set()
    for r in (n for n in ast.walk(tree) if isinstance(n, ast.Return) and n.value is not None):
        for d in (n for n in ast.walk(r) if isinstance(n, ast.Dict)):
            out |= {k.value for k in d.keys if isinstance(k, ast.Constant)}
        for c in (n for n in ast.walk(r) if isinstance(n, ast.DictComp)):
            out |= {e.value for e in ast.walk(c.generators[0].iter) if isinstance(e, ast.Constant)}
    called = {n.func.id for n in ast.walk(tree) if isinstance(n, ast.Call) and isinstance(n.func, ast.Name)}
    return out.union(*(_keys(c) for c in called & {"_who", "_known_person", "_occurrence"}))


def test_felder_der_webhooks():
    sent = {**webhooks.CATALOG, **webhooks.PLUGIN_CATALOG}
    assert reference.WEBHOOK_DATA.keys() == sent.keys()
    only_accounts = {"member_id", "status", "previous", "guests"}  # Dienstkonto ohne Manifest
    parameters = {"p", "m", "e", "o", "r", "n", "acted", "going", "maybe", "waitlist"}  # Abfragen, Inhalt von `counts`
    for event, entry in sent.items():
        have = _keys(entry.build.__name__) - only_accounts - parameters
        assert have == set(reference.WEBHOOK_DATA[event]), event


def test_fehler_nach_empfaenger():
    errors = {k: {e["code"] for e in v} for k, v in reference.errors().items()}
    assert {"record_id_taken", "consent_required", "muted"} <= errors["seite"]
    assert {"token_expired", "notify_limit", "use_records"} <= errors["dienst"]
    assert not errors["dienst"] & reference._NOT_SERVICE
    assert "stale" in errors["verwaltung"]
    assert None not in set().union(*errors.values())  # jeder Code ist eine feste Zeichenkette
    # die Grenze steht in `limits()` als Text, weil der Code sie nur im Satz nennt
    texts = [t for e in reference.errors()["dienst"] for t in e["texts"]]
    assert "Zeitraum zwischen 0 und 400 Tagen" in texts


# ---------------------------------------------------------------- Beispiele in README und Referenz


@pytest.mark.parametrize("page", PAGES, ids=lambda p: p.stem)
def test_json_beispiele(page):
    """Ganze Manifeste nimmt der Prüfer an, Ausschnitte (`"schlüssel": …`) in einem sonst leeren Manifest"""
    base = {"manifest": 1, "id": "beispiel", "version": "1.0.0", "min_clubforge": "0.8.0", "name": {"de": "Beispiel"},
            "description": {"de": "Ein Beispiel."}, "publisher": {"name": "Beispielverein"}}
    need = {"visible_to": {"roles": [{"id": "kasse", "label": {"de": "Kasse"}}], "pages": [
        {"id": "auswertung", "title": {"de": "Auswertung"}, "kind": "app", "path": "auswertung.html"}]},
        "role:kasse": {"roles": [{"id": "kasse", "label": {"de": "Kasse"}}]},
        "role:leitung": {"roles": [{"id": "leitung", "label": {"de": "Leitung"}}]},
        '"checks"': {"scopes": ["members:checks"]},
        '"secret"': {"service": {"mode": "external"}}}
    for source in blocks(page, "json"):
        if source.lstrip().startswith(("{", "[")):  # `[` ist die Terminliste für `serve`
            data = json.loads(source)
            if "manifest" in data:
                parse_manifest(source.encode())
            continue
        extra = {k: v for mark, more in need.items() if mark in source for k, v in more.items()}
        parse_manifest(json.dumps({**base, **extra, **json.loads("{" + source + "}")}).encode())


def test_beispiel_bausteine():
    from clubforge.integrations import validate_record

    body = next(json.loads(b) for b in blocks(DOCS / "referenz/stellen-und-bloecke.md", "json") if "owner_type" in b)
    validate_record("ui.card", body["owner_type"], body["data"])
    page = (DOCS / "referenz/dienst.md").read_text(encoding="utf-8")
    body = json.loads(re.search(r"-d '(.*?)'", page)[1])
    validate_record("ui.card", body["owner_type"], body["data"])


def test_beispiel_benachrichtigung():
    from clubforge.integrations import NotifyIn

    found = [b for b in blocks(DOCS / "referenz/dienst.md", "json") if '"audience"' in b or '"to"' in b]
    assert len(found) == 3
    for b in found:
        NotifyIn.model_validate_json(b)


def test_beispiel_signatur():
    scope: dict = {}
    exec(blocks(DOCS / "referenz/webhooks.md", "python")[0], scope)
    now, body = int(time.time()), b'{"id":"x"}'
    good = webhooks.sign("whsec_x", now, body)
    assert scope["genuine"]("whsec_x", good, body)
    assert not scope["genuine"]("whsec_x", good, body + b" ")
    assert not scope["genuine"]("whsec_y", good, body)
    assert not scope["genuine"]("whsec_x", webhooks.sign("whsec_x", now - 301, body), body)
    assert not scope["genuine"]("whsec_x", "kaputt", body)


def test_beispiel_token(monkeypatch):
    import jwt
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    key, scope = Ed25519PrivateKey.generate(), {}
    jwk = jwt.algorithms.OKPAlgorithm.to_jwk(key.public_key(), as_dict=True)
    signing_key = jwt.PyJWK({**jwk, "alg": "EdDSA"})
    exec(next(b for b in blocks(DOCS / "referenz/dienst.md", "python") if "import jwt" in b), scope)
    monkeypatch.setattr(jwt.PyJWKClient, "get_signing_key_from_jwt", lambda self, token: signing_key)
    claims = {"iss": "https://verein.example.org", "aud": "plugin:beispiel", "sub": "x", "exp": int(time.time()) + 60,
              "iat": int(time.time()) + 3.125}  # Bruchteile, und die Uhr des Vereins geht etwas vor
    assert scope["person"](jwt.encode(claims, key, algorithm="EdDSA"))["sub"] == "x"
    for wrong in ({"aud": "plugin:anderes"}, {"iss": "https://fremd.example.org"}, {"exp": 1}):
        with pytest.raises(jwt.InvalidTokenError):
            scope["person"](jwt.encode({**claims, **wrong}, key, algorithm="EdDSA"))
