"""Sprache: Accept-Language, Katalog, englische Artikel ohne deutsche Fälle."""

import ast
import inspect
import json
import textwrap
from pathlib import Path

import clubforge
from clubforge import club_config, i18n, netguard, svg
from clubforge.club_config import MODULE_LABEL
from clubforge.errors import _PHRASES, push_locale, reset_locale, say_group
from clubforge.i18n import pick, t
from clubforge.notify_rules import BY_KEY
from clubforge.terms import DEFAULT_TERMS_EN, Group, cap, fmt


def test_pick_nimmt_die_erste_bekannte_sprache():
    assert pick("en-US,de;q=0.8") == "en"
    assert pick("de-DE") == "de"
    assert pick("fr-FR,en;q=0.9") == "en"
    assert pick("*") == "de"
    assert pick(None) == "de"
    assert pick("") == "de"


def test_t_faellt_auf_den_alten_satz_zurueck():
    assert t("de", "errors.offline") == "Dafür brauchst du eine Verbindung."
    assert t("en", "common.open") == "Open in the app"
    assert t("en", "common.days", count=1) == "1 day"
    assert t("de", "common.days", count=3) == "3 Tage"
    assert t("en", "errors.fehlt", fallback="Alter Satz {name}", name="Ada") == "Alter Satz Ada"
    assert t("en", "errors.fehlt") == "errors.fehlt"
    assert t(None, "errors.generic") == "Das hat nicht geklappt. Bitte versuche es noch einmal."


def test_englische_artikel_ohne_faelle():
    g = Group("event", "events", "m", "", "en")
    assert g.the == {"nom": "the event", "gen": "the event", "dat": "the event", "acc": "the event"}
    assert g.a["nom"] == "an event"
    assert (g.in_, g.into, g.to, g.new, g.compound) == (
        "in the event", "into the event", "to the event", "New event", "event")
    gruppe = Group("Gruppe", "Gruppen", "f")
    assert gruppe.the["nom"] == "die Gruppe"
    assert gruppe.locale == "de"
    assert fmt("{event.new} {in}", g) == "New event in the event"
    assert Group(*DEFAULT_TERMS_EN["event"], "", "en").a["nom"] == "an event"


def test_pick_beachtet_q_werte():
    assert pick("de;q=0.5,en;q=0.9") == "en"
    assert pick("en;q=0,de") == "de"
    assert pick("fr-CH,fr;q=0.9,de;q=0.7,en;q=0.3") == "de"
    assert pick("en;q=kaputt,de;q=0.1") == "de"


# Namensräume, deren deutscher Text im Code steht (Ersatz für `t`/`say`/`phrase`); dort gibt es nur Englisch.
EN_ONLY = {"problems", "rules", "detail"}
SRC = Path(clubforge.__file__).parent


def _leaves(node, prefix=""):
    if isinstance(node, str):
        yield prefix
        return
    for k, child in node.items():
        yield from _leaves(child, f"{prefix}.{k}" if prefix else k)


def _german_literals(node: ast.AST) -> list[str]:
    """Feste Texte eines Ausdrucks: das Literal selbst oder beide Zweige von `a if … else b`."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return [node.value]
    if isinstance(node, ast.IfExp):
        return _german_literals(node.body) + _german_literals(node.orelse)
    return []


def _modules():
    # Texte des Manifests prüft test_plugin_contracts; headers.py wirft nur bei Fehlern im eigenen Code
    plugins = [p for p in SRC.glob("plugins/*.py") if p.name not in ("manifest.py", "headers.py")]
    for path in sorted([*SRC.glob("*.py"), *plugins]):
        yield path, ast.parse(path.read_text(encoding="utf-8"))


def test_beide_sprachen_haben_dieselben_schluessel():
    for name in sorted(set(i18n._CATALOGS["de"]) | set(i18n._CATALOGS["en"])):
        if name in EN_ONLY:
            assert i18n._CATALOGS["de"].get(name) == {}, name
            continue
        de = sorted(_leaves(i18n._CATALOGS["de"].get(name, {})))
        en = sorted(_leaves(i18n._CATALOGS["en"].get(name, {})))
        assert de == en, name


def test_kein_schluessel_doppelt():
    """JSON meldet doppelte Schlüssel nicht; sie entstehen beim Zusammenführen von Branches."""
    twice = []

    def pairs(items):
        keys = [k for k, _ in items]
        twice.extend(k for k in keys if keys.count(k) > 1)
        return dict(items)

    for path in SRC.glob("locales/**/*.json"):
        json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=pairs)
    assert twice == []


def test_feste_problemtexte_gibt_es_auf_englisch():
    """Jeder feste `detail` eines Problems und jeder Prüftext (`ValueError`) steht in `problems.json`, sonst bekäme
    eine englische Anfrage den deutschen Satz. Texte mit Werten laufen über `say`/`say_group` (nächster Test)."""
    missing = []
    for path, tree in _modules():
        for node in ast.walk(tree):
            texts: list[str] = []
            if isinstance(node, ast.Call):
                name = getattr(node.func, "id", getattr(node.func, "attr", None))
                if name == "Problem" and len(node.args) >= 3:
                    texts = _german_literals(node.args[2])
                elif name == "ValueError" and node.args:
                    texts = _german_literals(node.args[0])
            missing += [f"{path.name}:{node.lineno}: {x}" for x in texts if x and x not in _PHRASES]
    for fn in (svg.check, netguard.url_problem):
        for node in ast.walk(ast.parse(textwrap.dedent(inspect.getsource(fn)))):
            if isinstance(node, ast.Return) and node.value is not None:
                missing += [f"{fn.__qualname__}: {x}" for x in _german_literals(node.value) if x not in _PHRASES]
    assert not missing, "\n".join(missing)


def test_schluessel_im_code_gibt_es_auf_englisch():
    """`say("…")`, `say_group("…")` und `t(loc, "…")` mit festem Schlüssel: Englisch muss es geben (Deutsch steht als
    Ersatz im Aufruf oder im deutschen Katalog)."""
    missing = []
    for path, tree in _modules():
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            name = getattr(node.func, "id", getattr(node.func, "attr", None))
            idx = {"say": 0, "say_group": 0, "t": 1, "_L": 1}.get(name)
            if idx is None or len(node.args) <= idx:
                continue
            key = node.args[idx]
            if isinstance(key, ast.Constant) and isinstance(key.value, str) and "." in key.value:
                if i18n._dig(i18n._CATALOGS["en"], key.value.split(".")) is None:
                    missing.append(f"{path.name}:{node.lineno}: {key.value}")
    assert not missing, "\n".join(missing)


def test_regeln_und_module_haben_englische_namen():
    assert not set(BY_KEY) - set(i18n._CATALOGS["en"]["rules"])
    assert not set(MODULE_LABEL) - set(i18n._CATALOGS["en"]["modules"])


def test_say_group_setzt_den_begriff_in_der_sprache_der_anfrage():
    cfg = club_config.cached()
    for loc in ("de", "en"):
        token = push_locale(loc)
        try:
            text = say_group("detail.group_archived", "{^the.nom} ist archiviert")
            named = say_group("detail.name_taken", "„{name}“ gibt es schon", name="{one}")
        finally:
            reset_locale(token)
        g = club_config.term("group", cfg, locale=loc)
        assert text == (f"{cap(g.the['nom'])} ist archiviert" if loc == "de" else f"{cap(g.the['nom'])} is archived")
        assert "{one}" in named  # Werte gelten nicht als Platzhalter
