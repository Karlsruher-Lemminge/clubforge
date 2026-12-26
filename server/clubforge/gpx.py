"""Strecken aus GPX-Dateien (SPEC.md F-EVT-11): lesen, bereinigen, auswerten.

- Lesen mit defusedxml ohne DTD, Entitäten und externe Verweise (XXE, „Billion Laughs“): solche Dateien sind bösartig
  und werden abgelehnt. Tracks (`trk`, auch mehrere Segmente) und Routen (`rte`), GPX 1.0 und 1.1 (Namensraum egal).
- Kein GPX (kein XML, anderes Wurzelelement) und mehr als 100.000 Punkte: abgelehnt. Wohlgeformtes GPX ohne Strecke
  bleibt Anhang (AK6), aber nie roh: auch dann wird neu geschrieben (Review: XHTML mit Skript in einer „GPX“).
- Bereinigt (AK5): gespeichert wird eine neu geschriebene Datei nur mit Name, Koordinaten und Höhe. Zeitstempel,
  Herzfrequenz, Trittfrequenz, Leistung (`extensions`), Autor und Gerät (`metadata`) und Wegpunkte fallen weg.
- Auswertung (AK2): Distanz, Anstieg/Abstieg mit 5-m-Schwelle gegen GPS-Rauschen, min./max. Höhe, Start/Ziel,
  Begrenzungsrechteck, Rundkurs (< 200 m), Linie ≤ 1.000 Punkte (Douglas-Peucker ohne Rekursion: 100.000 Punkte
  sprengen sonst den Stack) und Höhenprofil ≤ 500 Punkte. „Start und Ziel ausblenden“ schneidet je 300 m ab.
"""

import heapq
import math
from dataclasses import dataclass
from xml.sax.saxutils import escape, quoteattr

from defusedxml import DefusedXmlException
from defusedxml.ElementTree import DefusedXMLParser, ParseError

MAX_POINTS = 100_000  # AK6
MAX_TAGS = 24 * MAX_POINTS  # je Punkt bis zu 12 Elemente (Höhe, Zeit, Puls, …), öffnend und schließend
MAX_ATTRS = 6 * MAX_POINTS
LINE_POINTS = 1_000
MIN_DEVIATION = 1e-6  # Grad, rund 10 cm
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


class _Reader:
    """Liest während des Parsens mit statt danach aus einem Baum: Der bräuchte das Fünfzigfache der Datei an Speicher.
    Gemerkt wird je offenem Element nur der Name, dazu der Text vor dem ersten Kind, wo er zählt."""

    def __init__(self) -> None:
        self.name: str | None = None
        self.segments: list[list[Point]] = []
        self.stamps = False
        self.count = 0
        self.path: list[str] = []
        self.open: list[tuple[int, float, float, list]] = []  # offene Punkte: Tiefe, Breite, Länge, [Höhe, Zeit]
        self.within: tuple[int, str] | None = None  # Tiefe von `trkseg` oder `rte` und Name seiner Punkte
        self.points: list[Point] = []
        self.text: list[str] | None = None

    def start(self, tag: str, attrib: dict[str, str]) -> None:
        tag, path = _local(tag), self.path
        if not path and tag != "gpx":
            raise GpxInvalid("keine GPX-Datei")
        self._take()  # Text zählt nur bis zum ersten Kind
        path.append(tag)
        depth = len(path)
        if self.within is None:
            if depth == 2 and tag == "rte":
                self.within = (2, "rtept")
            elif depth == 3 and tag == "trkseg" and path[1] == "trk":
                self.within = (3, "trkpt")
        elif tag == self.within[1]:
            self._point(depth, attrib)
        if tag == "name" and depth == 3 and self.name is None and path[1] in ("metadata", "trk", "rte") \
                or tag in ("ele", "time") and self.open and self.open[-1][0] == depth - 1:
            self.text = []

    def _point(self, depth: int, attrib: dict[str, str]) -> None:
        try:
            lat, lon = float(attrib.get("lat", "")), float(attrib.get("lon", ""))
        except ValueError:
            return
        if not (-90 <= lat <= 90 and -180 <= lon <= 180):
            return
        self.count += 1
        if self.count > MAX_POINTS:
            raise GpxTooLarge(f"mehr als {MAX_POINTS} Punkte")
        self.open.append((depth, lat, lon, [None, None]))

    def data(self, text: str) -> None:
        if self.text is not None:
            self.text.append(text)

    def _take(self) -> None:
        if self.text is not None and (value := "".join(self.text).strip()):
            if self.path[-1] == "name":
                self.name = value[:120]
            else:
                found = self.open[-1][3]
                i = ("ele", "time").index(self.path[-1])
                found[i] = found[i] or value
        self.text = None

    def end(self, _tag: str) -> None:
        self._take()
        depth = len(self.path)
        self.path.pop()
        if self.open and self.open[-1][0] == depth:
            _, lat, lon, (ele, time) = self.open.pop()
            try:
                e = float(ele) if ele is not None else None
            except ValueError:
                e = None
            self.stamps = self.stamps or time is not None
            self.points.append(Point(lat, lon, e if e is not None and math.isfinite(e) else None))
        elif self.within is not None and self.within[0] == depth:
            if self.points:
                self.segments.append(self.points)
            self.within, self.points = None, []

    def close(self) -> None:
        return None


def parse(data: bytes) -> Gpx:
    if data.count(b"<") > MAX_TAGS or data.count(b"=") > MAX_ATTRS:  # vor dem Lesen, begrenzt die Rechenzeit
        raise GpxTooLarge("zu viele Elemente")
    r = _Reader()
    try:
        parser = DefusedXMLParser(target=r, forbid_dtd=True, forbid_entities=True, forbid_external=True)
        parser.feed(data)
        parser.close()
    except DefusedXmlException as e:
        raise GpxUnsafe(str(e)) from None
    except (ParseError, ValueError, LookupError) as e:
        raise GpxInvalid(f"kein gültiges XML: {e}") from None
    if sum(len(s) for s in r.segments) < 2:
        raise GpxEmpty("keine Strecke mit mindestens zwei Punkten", r.name)
    return Gpx(r.name, r.segments, r.stamps)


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
    """Douglas-Peucker, der wichtigste Punkt zuerst: Es bleiben die `limit` Punkte mit der größten Abweichung. Höchstens
    `limit` Teilungen begrenzen die Arbeit auch bei Strecken, die immer nur einen Punkt abspalten (quadratisch)."""
    if len(pts) <= limit:
        return pts
    if len(pts) > 20 * limit:  # vorher ausdünnen, jede Teilung geht über alle Punkte
        step = math.ceil(len(pts) / (20 * limit))
        pts = pts[::step] + ([pts[-1]] if (len(pts) - 1) % step else [])
    lat0 = math.radians(sum(p.lat for p in pts) / len(pts))
    xy = [(p.lon * math.cos(lat0), p.lat) for p in pts]

    def farthest(a: int, b: int) -> tuple[float, int, int, int]:
        (ax, ay), (bx, by) = xy[a], xy[b]
        dx, dy = bx - ax, by - ay
        norm = math.hypot(dx, dy)
        best, idx = 0.0, -1
        for i in range(a + 1, b):
            px, py = xy[i]
            d = (abs(dy * px - dx * py + bx * ay - by * ax) / norm) if norm else math.hypot(px - ax, py - ay)
            if d > best:
                best, idx = d, i
        return -best, idx, a, b

    keep = {0, len(xy) - 1}
    heap = [farthest(0, len(xy) - 1)]
    while heap and len(keep) < limit:
        dist, idx, a, b = heapq.heappop(heap)
        if -dist <= MIN_DEVIATION:
            break
        keep.add(idx)
        for part in ((a, idx), (idx, b)):
            if part[1] - part[0] > 1:
                heapq.heappush(heap, farthest(*part))
    return [pts[i] for i in sorted(keep)]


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
