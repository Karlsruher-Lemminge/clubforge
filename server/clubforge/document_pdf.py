"""Aus den Daten eines Dokuments ein PDF bauen (`documents.py`): einheitlich mit Logo, Stand und Seitenzahl.

Ein Plugin liefert nur Text, Listen und Tabellen, nie HTML oder Bilder. Deshalb läuft das im Server und braucht keinen
abgeschotteten Dienst wie das Lesen fremder PDFs (`pdfrender.py`). Text wird maskiert, bevor reportlab ihn liest."""

import io
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import UUID
from xml.sax.saxutils import escape

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from reportlab.lib.colors import Color, HexColor
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import CondPageBreak, LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle

FONTS = Path(__file__).parent / "fonts"
INK, MUTED, LINE = HexColor("#13202e"), HexColor("#53626f"), HexColor("#d3dce3")
OPEN, BLUE = HexColor("#c2410c"), "#17324d"
MARGIN = 40


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _text(n: int, least: int = 0) -> Any:
    return Annotated[str, StringConstraints(max_length=n, min_length=least, strip_whitespace=True)]


# Ein Platz in einem Plan: vergeben, vorläufig oder noch frei
Look = Literal["full", "light", "open"]


class Person(_Strict):
    """Kennung einer Person. Der Name kommt erst beim Bauen dazu: Wer gelöscht wird, verschwindet auch aus dem PDF."""

    person: UUID
    look: Look | None = None


class Place(_Strict):
    text: _text(200, 1)
    look: Look


Cell = _text(500) | Person | Place | Annotated[list[_text(200) | Person | Place], Field(max_length=50)]


class Table(_Strict):
    head: list[_text(60)] = Field(min_length=1, max_length=12)
    rows: list[list[Cell]] = Field(max_length=500)
    widths: list[Annotated[int, Field(ge=1, le=20)]] | None = Field(
        default=None, description="Breite der Spalten im Verhältnis zueinander")

    @model_validator(mode="after")
    def _same_length(self) -> "Table":
        n = len(self.head)
        if any(len(r) != n for r in self.rows) or (self.widths is not None and len(self.widths) != n):
            raise ValueError("Jede Zeile einer Tabelle braucht so viele Zellen wie der Kopf")
        return self


class Section(_Strict):
    heading: _text(120, 1) | None = None
    text: _text(4000, 1) | None = None
    items: list[Cell] | None = Field(default=None, max_length=200, description="Aufzählung")
    table: Table | None = None


class Content(_Strict):
    headline: _text(160, 1) | None = Field(
        default=None, description="Das Ergebnis als Satz; steht groß oben, der Titel dann im Kopf")
    subtitle: _text(200, 1) | None = None
    landscape: bool = False
    sections: list[Section] = Field(min_length=1, max_length=60)


def _fonts() -> None:
    if "CF" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont("CF-Title", FONTS / "FjallaOne_400Regular.ttf"))
        pdfmetrics.registerFont(TTFont("CF-Bold", FONTS / "Lato_700Bold.ttf"))
        pdfmetrics.registerFont(TTFont("CF", FONTS / "Lato_400Regular.ttf"))


def people(content: Content) -> set[UUID]:
    cells = [c for s in content.sections for c in (s.items or [])]
    cells += [c for s in content.sections if s.table for r in s.table.rows for c in r]
    return {x.person for c in cells for x in (c if isinstance(c, list) else [c]) if isinstance(x, Person)}


def _style(name: str, size: float, bold: bool = False, **kw: Any) -> ParagraphStyle:
    return ParagraphStyle(name, fontName="CF-Bold" if bold else "CF", fontSize=size, leading=size * 1.35,
                          textColor=kw.pop("color", INK), **kw)


def _dark(color: str | None) -> Any:
    """Die Vereinsfarbe trägt weiße Schrift; ist sie dafür zu hell (unter 4,5 : 1), nimmt das PDF ein dunkles Blau"""
    c = HexColor(color or BLUE)
    r, g, b = (x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c.rgb())
    return c if 1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) >= 4.5 else HexColor(BLUE)


def _tint(c: Any) -> Any:
    """Die Vereinsfarbe stark aufgehellt, für dunkle Schrift"""
    return Color(*(1 - (1 - x) * 0.14 for x in c.rgb()))


class _Numbered(Canvas):
    """Schreibt „Seite 1 von 3“: Wie viele es sind, steht erst am Ende fest"""

    def __init__(self, *a: Any, **kw: Any) -> None:
        super().__init__(*a, **kw)
        self._pages: list[dict[str, Any]] = []

    def showPage(self) -> None:  # noqa: N802
        self._pages.append(dict(self.__dict__))
        self._startPage()

    def save(self) -> None:
        for i, page in enumerate(self._pages, 1):
            self.__dict__.update(page)
            self.setFont("CF", 8)
            self.setFillColor(MUTED)
            self.drawRightString(self._pagesize[0] - MARGIN, 24, f"Seite {i} von {len(self._pages)}")
            super().showPage()
        super().save()


def build(title: str, content: Content, *, club: str, stand: str, names: dict[UUID, str],
          logo: bytes | None = None, color: str | None = None) -> bytes:
    """`stand`: Zeitpunkt der Fassung in Worten. Fester Text steht auf Deutsch, der Standardsprache des Vereins."""
    _fonts()
    body, cell, head = _style("body", 10), _style("cell", 8.5), _style("head", 8.5, bold=True)
    dark = _dark(color)
    place = {"leftIndent": 5, "rightIndent": 5, "borderPadding": (1.5, 5, 2.5, 5), "spaceBefore": 3, "spaceAfter": 3}
    looks = {"full": _style("full", 8.5, bold=True, color=HexColor("#ffffff"), backColor=dark, **place),
             "light": _style("light", 8.5, backColor=_tint(dark), **place),
             "open": _style("open", 8.5, bold=True, color=OPEN, borderColor=OPEN, borderWidth=0.9, **place)}
    size = landscape(A4) if content.landscape else A4
    width = size[0] - 2 * MARGIN

    def one(x: str | Person | Place) -> str:
        if isinstance(x, Person):
            return escape(names.get(x.person, "Unbekannt"))
        return escape(x if isinstance(x, str) else x.text)

    def words(c: Any) -> str:
        return ", ".join(map(one, c)) if isinstance(c, list) else one(c)

    def field(c: Any) -> Any:
        """Plätze stehen als Balken untereinander, alles andere als Text in einem Absatz"""
        items = c if isinstance(c, list) else [c]
        if not any(getattr(x, "look", None) for x in items):
            return Paragraph(words(c), cell)
        return [Paragraph(one(x), looks[x.look] if getattr(x, "look", None) else cell) for x in items]

    big = ParagraphStyle("title", fontName="CF-Title", fontSize=22, leading=26, textColor=dark, spaceAfter=3)
    flow: list[Any] = [Paragraph(escape(content.headline or title), big)]
    if content.subtitle:
        flow.append(Paragraph(escape(content.subtitle), _style("sub", 10.5, color=MUTED)))
    flow.append(Spacer(1, 10))
    for s in content.sections:
        if s.heading:  # keine Überschrift allein am Seitenende
            flow += [CondPageBreak(90), Paragraph(escape(s.heading), _style("h", 12.5, bold=True, spaceBefore=8,
                                                                         spaceAfter=4))]
        if s.text:
            flow.append(Paragraph(escape(s.text).replace("\n", "<br/>"), body))
        for c in s.items or []:
            flow.append(Paragraph(words(c), _style("item", 10, leftIndent=12, bulletIndent=2), bulletText="•"))
        if s.table:
            share = s.table.widths or [1] * len(s.table.head)
            rows = [[Paragraph(escape(h), head) for h in s.table.head],
                    *([field(c) for c in r] for r in s.table.rows)]
            # splitInRow: Eine Zeile, die höher ist als die Seite, bricht um, statt den Bau abzubrechen
            t = LongTable(rows, colWidths=[width * x / sum(share) for x in share], repeatRows=1, splitInRow=1)
            t.setStyle(TableStyle([("LINEBELOW", (0, 0), (-1, 0), 1.2, dark), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                                   ("LINEBELOW", (0, 1), (-1, -1), 0.5, LINE), ("LEFTPADDING", (0, 0), (-1, -1), 4),
                                   ("RIGHTPADDING", (0, 0), (-1, -1), 4), ("TOPPADDING", (0, 0), (-1, -1), 4),
                                   ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]))
            flow.append(t)
        flow.append(Spacer(1, 8))

    mark = ImageReader(io.BytesIO(logo)) if logo else None

    def frame(c: Any, doc: Any) -> None:
        c.saveState()
        x, top = MARGIN, size[1] - 40
        if mark:
            c.drawImage(mark, x, top - 6, 20, 20, mask="auto", preserveAspectRatio=True)
            x += 28
        c.setFillColor(dark)
        c.setFont("CF-Bold", 10)
        c.drawString(x, top, club[:60])
        c.rect(MARGIN, top - 15, width, 3, stroke=0, fill=1)
        c.setFillColor(MUTED)
        c.setFont("CF", 10)
        if content.headline:
            c.drawRightString(size[0] - MARGIN, top, title[:60])
        c.setFont("CF", 8)
        c.drawString(MARGIN, 24, f"Stand {stand}")
        c.restoreState()

    out = io.BytesIO()
    # der Rahmen von reportlab rückt selbst um 6 Punkte ein, breite Tabellen aber nicht
    doc = SimpleDocTemplate(out, pagesize=size, leftMargin=MARGIN - 6, rightMargin=MARGIN - 6, topMargin=68,
                            bottomMargin=44,
                            title=title, author=club, creator="clubforge", invariant=1)
    doc.build(flow, onFirstPage=frame, onLaterPages=frame, canvasmaker=_Numbered)
    return out.getvalue()
