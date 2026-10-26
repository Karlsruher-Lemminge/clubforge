"""Prüfung hochgeladener SVG-Logos über eine Positivliste (Admin-Bereich, Marke).

Ein SVG ist ein Dokument, kein Bild: Es kann Skripte, fremde Inhalte und Verweise nach außen tragen. Eine Sperrliste
lässt sich umgehen (Entitäten, Namensräume, Schreibweisen); deshalb wird das SVG mit defusedxml geparst (kein DOCTYPE,
keine Entitäten) und nur angenommen, wenn jedes Element und jedes Attribut auf der Liste steht:

- Namensräume nur SVG und XLink (für Attribute zusätzlich `xml:`);
- Elemente nur Formen, Pfade, Gruppen, Verläufe, Muster, Masken, Text und einfache Filter; kein `script`,
  `foreignObject`, `image`, `a`, `iframe` usw.;
- keine Ereignis-Attribute (`on…`); `href`/`xlink:href` nur auf `#…` im selben Dokument;
- `url(…)` in Attributen und in `<style>` nur `url(#…)`, kein `@import`, kein `expression(`, kein `javascript:`,
  kein `image-set(`; keine Backslashes (CSS-Escapes wie `@\\69mport` umgingen sonst die Prüfung), `<style>` ohne
  Kindelemente (Text dahinter gehört für den Browser zum Stylesheet, für ElementTree zum Kind);
- keine Verarbeitungsanweisungen außer der XML-Deklaration (z. B. `<?xml-stylesheet?>`).
"""

import re
import sys
from pathlib import Path

from defusedxml import DefusedXmlException
from defusedxml.ElementTree import ParseError, fromstring

SVG = "http://www.w3.org/2000/svg"
XLINK = "http://www.w3.org/1999/xlink"
XML = "http://www.w3.org/XML/1998/namespace"

ELEMENTS = frozenset({
    "svg", "g", "defs", "symbol", "use", "title", "desc", "style",
    "path", "rect", "circle", "ellipse", "line", "polyline", "polygon",
    "text", "tspan", "textPath",
    "linearGradient", "radialGradient", "stop", "clipPath", "mask", "pattern", "marker",
    "filter", "feGaussianBlur", "feOffset", "feBlend", "feColorMatrix", "feFlood", "feComposite", "feMerge",
    "feMergeNode", "feDropShadow",
})
ATTRIBUTES = frozenset({
    "id", "class", "style", "version", "baseProfile", "viewBox", "preserveAspectRatio", "width", "height", "x", "y",
    "x1", "x2", "y1", "y2", "cx", "cy", "r", "rx", "ry", "fx", "fy", "d", "points", "transform", "pathLength",
    "fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-linecap",
    "stroke-linejoin",
    "stroke-miterlimit", "stroke-dasharray", "stroke-dashoffset", "opacity", "color", "display", "visibility",
    "clip-path", "clip-rule", "mask", "filter", "overflow", "shape-rendering", "vector-effect", "paint-order",
    "font-family", "font-size", "font-weight", "font-style", "font-variant", "letter-spacing", "word-spacing",
    "text-anchor", "dominant-baseline", "alignment-baseline", "baseline-shift", "text-decoration", "dx", "dy", "rotate",
    "textLength", "lengthAdjust", "startOffset", "offset", "stop-color", "stop-opacity", "gradientUnits",
    "gradientTransform", "spreadMethod", "href", "patternUnits", "patternContentUnits", "patternTransform",
    "clipPathUnits", "maskUnits", "maskContentUnits", "markerWidth", "markerHeight", "markerUnits", "refX", "refY",
    "orient", "marker-start", "marker-mid", "marker-end", "filterUnits", "primitiveUnits", "in", "in2", "result",
    "stdDeviation", "mode", "type", "values", "operator", "k1", "k2", "k3", "k4", "flood-color", "flood-opacity",
    "color-interpolation-filters", "isolation", "mix-blend-mode",
})
XML_ATTRIBUTES = frozenset({"space", "lang"})

URL = re.compile(r"url\s*\(\s*['\"]?\s*([^)'\"\s]*)", re.I)
BAD_CSS = re.compile(r"@import|expression\s*\(|javascript:|behavior\s*:|-moz-binding|image-set\s*\(|\\", re.I)
PROCESSING = re.compile(rb"<\?(?!xml[\s?])", re.I)


def _split(tag: str) -> tuple[str, str]:
    if tag.startswith("{"):
        ns, local = tag[1:].split("}", 1)
        return ns, local
    return "", tag


def _css_ok(value: str) -> bool:
    return not BAD_CSS.search(value) and all(u.startswith("#") for u in URL.findall(value))


def check(data: bytes) -> str | None:
    """None, wenn das SVG sicher ist; sonst der Grund (für die Fehlermeldung)."""
    if PROCESSING.search(data):
        return "Verarbeitungsanweisung"
    try:
        root = fromstring(data, forbid_dtd=True, forbid_entities=True, forbid_external=True)
    except (DefusedXmlException, ParseError, ValueError):
        return "kein gültiges SVG ohne DOCTYPE und Entitäten"
    if _split(root.tag) != (SVG, "svg"):
        return "kein SVG-Wurzelelement"
    for el in root.iter():
        if not isinstance(el.tag, str):
            return "unerlaubter Knoten"
        ns, local = _split(el.tag)
        if ns != SVG or local not in ELEMENTS:
            return f"Element {local}"
        if local == "style" and (len(el) or not _css_ok("".join(el.itertext()))):
            return "Stilangabe mit Verweis nach außen"
        for name, value in el.attrib.items():
            ans, alocal = _split(name)
            if alocal.lower().startswith("on"):
                return f"Attribut {alocal}"
            if ans == XML:
                if alocal not in XML_ATTRIBUTES:
                    return f"Attribut xml:{alocal}"
                continue
            if ans == XLINK and alocal != "href" or ans not in ("", XLINK) or not ans and alocal not in ATTRIBUTES:
                return f"Attribut {alocal}"
            if alocal == "href" and not value.strip().startswith("#"):
                return "Verweis nach außen"
            if not _css_ok(value):
                return f"Attribut {alocal}"
    return None


def main(argv: list[str]) -> int:
    """`python -m clubforge.svg check <datei>`: Exit 0 = sicher, 1 = abgelehnt (Grund auf stderr), 2 = Aufruf."""
    if len(argv) != 2 or argv[0] != "check":
        print("Aufruf: python -m clubforge.svg check <datei>", file=sys.stderr)
        return 2
    try:
        data = Path(argv[1]).read_bytes()
    except OSError as e:
        print(f"nicht lesbar: {e}", file=sys.stderr)
        return 2
    reason = check(data)
    if reason:
        print(f"abgelehnt: {reason}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
