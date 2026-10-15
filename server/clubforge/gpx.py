"""Strecken aus GPX-Dateien (SPEC.md F-EVT-11): lesen, bereinigen, auswerten.

- Lesen mit defusedxml ohne DTD, Entitäten und externe Verweise (XXE, „Billion Laughs“): solche Dateien sind bösartig
  und werden abgelehnt. Tracks (`trk`, auch mehrere Segmente) und Routen (`rte`), GPX 1.0 und 1.1 (Namensraum egal).
- Kein GPX (kein XML, anderes Wurzelelement) und mehr als 100.000 Punkte: abgelehnt. Wohlgeformtes GPX ohne Strecke
  bleibt Anhang (AK6), aber nie roh: auch dann wird neu geschrieben (Review: XHTML mit Skript in einer „GPX“).
- Bereinigt (AK5): gespeichert wird eine neu geschriebene Datei nur mit Name, Koordinaten und Höhe. Zeitstempel,
  Herzfrequenz, Trittfrequenz, Leistung (`extensions`), Autor und Gerät (`metadata`) und Wegpunkte fallen weg.
- Auswertung (AK2): Distanz, Anstieg/Abstieg mit 5-m-Schwelle gegen GPS-Rauschen, min./max. Höhe, Start/Ziel,
  Begrenzungsrechteck, Rundkurs (< 200 m), Linie ≤ 1.000 Punkte (Douglas-Peucker, iterativ: 100.000 Punkte sprengen
  sonst den Stack) und Höhenprofil ≤ 500 Punkte. „Start und Ziel ausblenden“ schneidet je 300 m ab.
"""

import math
from dataclasses import dataclass
from xml.etree.ElementTree import Element
from xml.sax.saxutils import escape, quoteattr

from defusedxml import DefusedXmlException
from defusedxml.ElementTree import ParseError, fromstring

MAX_POINTS = 100_000  # AK6
LINE_POINTS = 1_000
PROFILE_POINTS = 500
ELE_THRESHOLD = 5.0
LOOP_M = 200.0
TRIM_M = 300.0


class GpxUnsafe(Exception):
    """DTD oder Entitäten: wird abgelehnt."""


class GpxInvalid(Exception):
    """Kein GPX (kein XML, anderes Wurzelelement): wird abgelehnt."""


class GpxEmpty(GpxInvalid):
    """Wohlgeformtes GPX ohne Strecke: bleibt als Anhang (AK6), gespeichert wird eine neu geschriebene Datei."""

    def __init__(self, msg: str, name: str | None):
        super().__init__(msg)
        self.name = name


class GpxTooLarge(GpxInvalid):
    """Mehr als MAX_POINTS Punkte (AK6): wird abgelehnt."""


@dataclass
class Point:
    lat: float
    lon: float
    ele: float | None


@dataclass
class Gpx:
    name: str | None
    segments: list[list[Point]]
    had_timestamps: bool


def looks_like_gpx(data: bytes) -> bool:
    return b"<gpx" in data[:2048]


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def _child_text(el: Element, name: str) -> str | None:
    for c in el:
        if _local(c.tag) == name and c.text and c.text.strip():
            return c.text.strip()
    return None


def parse(data: bytes) -> Gpx:
    try:
        root = fromstring(data, forbid_dtd=True, forbid_entities=True, forbid_external=True)
    except DefusedXmlException as e:
        raise GpxUnsafe(str(e)) from None
    except (ParseError, ValueError) as e:
        raise GpxInvalid(f"kein gültiges XML: {e}") from None
    if _local(root.tag) != "gpx":
        raise GpxInvalid("keine GPX-Datei")
    name, segments, stamps, count = None, [], False, 0

    def points(parent: Element, tag: str) -> list[Point]:
        nonlocal stamps, count
        out = []
        for p in parent.iter():  # iter() kennt keinen Namensraum-Platzhalter
            if _local(p.tag) != tag:
                continue
            try:
                lat, lon = float(p.get("lat", "")), float(p.get("lon", ""))
            except ValueError:
                continue
            if not (-90 <= lat <= 90 and -180 <= lon <= 180):
                continue
            ele = _child_text(p, "ele")
            try:
                e = float(ele) if ele is not None else None
            except ValueError:
                e = None
            stamps = stamps or _child_text(p, "time") is not None
            out.append(Point(lat, lon, e if e is not None and math.isfinite(e) else None))
            count += 1
            if count > MAX_POINTS:
                raise GpxTooLarge(f"mehr als {MAX_POINTS} Punkte")
        return out

    for top in root:
        kind = _local(top.tag)
        if kind == "metadata":
            name = name or _child_text(top, "name")
        elif kind == "trk":
            name = name or _child_text(top, "name")
            for seg in top:
                if _local(seg.tag) == "trkseg" and (pts := points(seg, "trkpt")):
                    segments.append(pts)
        elif kind == "rte":
            name = name or _child_text(top, "name")
            if pts := points(top, "rtept"):
                segments.append(pts)
    name = name[:120] if name else None
    if sum(len(s) for s in segments) < 2:
        raise GpxEmpty("keine Strecke mit mindestens zwei Punkten", name)
    return Gpx(name, segments, stamps)


def _dist(a: Point, b: Point) -> float:
    """Haversine in Metern."""
    r = 6_371_000.0
    p1, p2 = math.radians(a.lat), math.radians(b.lat)
    dp, dl = p2 - p1, math.radians(b.lon - a.lon)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(h)))


def trim(segments: list[list[Point]], meters: float = TRIM_M) -> list[list[Point]]:
    """Die ersten und letzten `meters` der Gesamtstrecke entfernen (AK5)."""
    flat = [(i, p) for i, s in enumerate(segments) for p in s]
    acc, cum = 0.0, [0.0]
    for (_, a), (_, b) in zip(flat, flat[1:], strict=False):
        acc += _dist(a, b)
        cum.append(acc)
    if acc <= 2 * meters:
        raise GpxInvalid("Strecke zu kurz zum Ausblenden von Start und Ziel")
    keep = [x for x, d in zip(flat, cum, strict=True) if meters <= d <= acc - meters]
    out: dict[int, list[Point]] = {}
    for i, p in keep:
        out.setdefault(i, []).append(p)
    return [s for _, s in sorted(out.items()) if s]


def _simplify(pts: list[Point], limit: int) -> list[Point]:
    """Douglas-Peucker (iterativ) mit wachsender Toleranz, bis höchstens `limit` Punkte bleiben."""
    if len(pts) <= limit:
        return pts
    if len(pts) > 20 * limit:  # vorher ausdünnen: Douglas-Peucker ist im ungünstigen Fall quadratisch
        step = math.ceil(len(pts) / (20 * limit))
        pts = pts[::step] + ([pts[-1]] if (len(pts) - 1) % step else [])
    lat0 = math.radians(sum(p.lat for p in pts) / len(pts))
    xy = [(p.lon * math.cos(lat0), p.lat) for p in pts]

    def run(eps: float) -> list[int]:
        keep = {0, len(xy) - 1}
        stack = [(0, len(xy) - 1)]
        while stack:
            a, b = stack.pop()
            (ax, ay), (bx, by) = xy[a], xy[b]
            dx, dy = bx - ax, by - ay
            norm = math.hypot(dx, dy)
            best, idx = 0.0, -1
            for i in range(a + 1, b):
                px, py = xy[i]
                d = (abs(dy * px - dx * py + bx * ay - by * ax) / norm) if norm else math.hypot(px - ax, py - ay)
                if d > best:
                    best, idx = d, i
            if idx >= 0 and best > eps:
                keep.add(idx)
                stack += [(a, idx), (idx, b)]
        return sorted(keep)

    eps = 1e-6
    while True:
        idx = run(eps)
        if len(idx) <= limit:
            return [pts[i] for i in idx]
        eps *= 2


def evaluate(segments: list[list[Point]]) -> dict:
    """Kennzahlen, Linie und Profil wie in der Tabelle `route` (SPEC.md § 6)."""
    flat = [p for s in segments for p in s]
    distance, cum = 0.0, [0.0]
    for s_i, seg in enumerate(segments):
        for j, p in enumerate(seg):
            if s_i == 0 and j == 0:
                continue
            prev = seg[j - 1] if j > 0 else segments[s_i - 1][-1]
            if j > 0:  # Lücken zwischen Segmenten zählen nicht zur Distanz
                distance += _dist(prev, p)
            cum.append(distance)
    eles = [p.ele for p in flat if p.ele is not None]
    ascent = descent = None
    if eles:
        ascent = descent = 0.0
        ref = eles[0]
        for e in eles[1:]:
            if e - ref >= ELE_THRESHOLD:
                ascent += e - ref
                ref = e
            elif ref - e >= ELE_THRESHOLD:
                descent += ref - e
                ref = e
    line = _simplify(flat, LINE_POINTS)
    profile: list[list[float]] = []
    with_ele = [(d, p.ele) for d, p in zip(cum, flat, strict=True) if p.ele is not None]
    if with_ele:
        step = max(1, math.ceil(len(with_ele) / PROFILE_POINTS))
        sample = with_ele[::step]
        if sample[-1] is not with_ele[-1]:
            sample = sample[: PROFILE_POINTS - 1] + [with_ele[-1]]
        profile = [[round(d), round(e, 1)] for d, e in sample[:PROFILE_POINTS]]
    start, end = flat[0], flat[-1]
    return {
        "status": "ok",
        "distance_m": round(distance),
        "ascent_m": round(ascent) if ascent is not None else None,
        "descent_m": round(descent) if descent is not None else None,
        "ele_min": round(min(eles)) if eles else None,
        "ele_max": round(max(eles)) if eles else None,
        "is_loop": _dist(start, end) < LOOP_M,
        "bbox": [round(min(p.lon for p in flat), 6), round(min(p.lat for p in flat), 6),
                 round(max(p.lon for p in flat), 6), round(max(p.lat for p in flat), 6)],
        "start_lat": start.lat, "start_lon": start.lon, "end_lat": end.lat, "end_lon": end.lon,
        "line": [[round(p.lon, 6), round(p.lat, 6)] for p in line],
        "profile": profile,
        "point_count": len(flat),
    }


def write(name: str | None, segments: list[list[Point]]) -> bytes:
    """Bereinigte GPX 1.1: nur Name, Koordinaten und Höhe."""
    out = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<gpx version="1.1" creator="clubforge" xmlns="http://www.topografix.com/GPX/1/1">']
    title = f"<name>{escape(name)}</name>" if name else ""
    if title:
        out.append(f"<metadata>{title}</metadata>")
    out.append(f"<trk>{title}")
    for seg in segments:
        out.append("<trkseg>")
        for p in seg:
            ele = f"<ele>{p.ele:.1f}</ele>" if p.ele is not None else ""
            out.append(f"<trkpt lat={quoteattr(f'{p.lat:.7f}')} lon={quoteattr(f'{p.lon:.7f}')}>{ele}</trkpt>")
        out.append("</trkseg>")
    out.append("</trk></gpx>")
    return "\n".join(out).encode()
