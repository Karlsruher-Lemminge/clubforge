"""Aus den Daten eines Dokuments ein PDF bauen (`documents.py`): einheitlich mit Logo, Stand und Seitenzahl.

Ein Plugin liefert nur Text, Listen und Tabellen, nie HTML oder Bilder. Deshalb läuft das im Server und braucht keinen
abgeschotteten Dienst wie das Lesen fremder PDFs (`pdfrender.py`). Text wird maskiert, bevor reportlab ihn liest."""

import io
from pathlib import Path
from typing import Annotated, Any
from uuid import UUID
from xml.sax.saxutils import escape

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4, landscape
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import CondPageBreak, LongTable, Paragraph, SimpleDocTemplate, Spacer, TableStyle

FONTS = Path(__file__).parent / "fonts"
INK, MUTED, LINE, HEAD = HexColor("#1b1f24"), HexColor("#5b6570"), HexColor("#c8cfd6"), HexColor("#eef1f4")
MARGIN = 40


class _Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


def _text(n: int, least: int = 0) -> Any:
    return Annotated[str, StringConstraints(max_length=n, min_length=least, strip_whitespace=True)]


class Person(_Strict):
    """Kennung einer Person. Der Name kommt erst beim Bauen dazu: Wer gelöscht wird, verschwindet auch aus dem PDF."""

    person: UUID


Cell = _text(500) | Person | Annotated[list[_text(200) | Person], Field(max_length=50)]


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
    subtitle: _text(200, 1) | None = None
    landscape: bool = False
    sections: list[Section] = Field(min_length=1, max_length=60)


def _fonts() -> None:
    if "CF" not in pdfmetrics.getRegisteredFontNames():
        pdfmetrics.registerFont(TTFont("CF-Bold", FONTS / "Lato_700Bold.ttf"))
        pdfmetrics.registerFont(TTFont("CF", FONTS / "Lato_400Regular.ttf"))


def people(content: Content) -> set[UUID]:
    cells = [c for s in content.sections for c in (s.items or [])]
    cells += [c for s in content.sections if s.table for r in s.table.rows for c in r]
    return {x.person for c in cells for x in (c if isinstance(c, list) else [c]) if isinstance(x, Person)}


def _style(name: str, size: float, bold: bool = False, **kw: Any) -> ParagraphStyle:
    return ParagraphStyle(name, fontName="CF-Bold" if bold else "CF", fontSize=size, leading=size * 1.35,
                          textColor=kw.pop("color", INK), **kw)


def build(title: str, content: Content, *, club: str, stand: str, names: dict[UUID, str],
          logo: bytes | None = None) -> bytes:
    """`stand`: Zeitpunkt der Fassung in Worten. Fester Text steht auf Deutsch, der Standardsprache des Vereins."""
    _fonts()
    body, cell, head = _style("body", 10), _style("cell", 8.5), _style("head", 8.5, bold=True)
    size = landscape(A4) if content.landscape else A4
    width = size[0] - 2 * MARGIN

    def one(x: str | Person) -> str:
        return escape(x if isinstance(x, str) else names.get(x.person, "Unbekannt"))

    def words(c: Any) -> str:
        return ", ".join(map(one, c)) if isinstance(c, list) else one(c)

    flow: list[Any] = [Paragraph(escape(title), _style("title", 18, bold=True))]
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
                    *([Paragraph(words(c), cell) for c in r] for r in s.table.rows)]
            # splitInRow: Eine Zeile, die höher ist als die Seite, bricht um, statt den Bau abzubrechen
            t = LongTable(rows, colWidths=[width * x / sum(share) for x in share], repeatRows=1, splitInRow=1)
            t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, 0), HEAD), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                                   ("LINEBELOW", (0, 0), (-1, -1), 0.5, LINE), ("LEFTPADDING", (0, 0), (-1, -1), 4),
                                   ("RIGHTPADDING", (0, 0), (-1, -1), 4), ("TOPPADDING", (0, 0), (-1, -1), 3),
                                   ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
            flow.append(t)
        flow.append(Spacer(1, 8))

    mark = ImageReader(io.BytesIO(logo)) if logo else None

    def frame(c: Any, doc: Any) -> None:
        c.saveState()
        x, top = MARGIN, size[1] - 36
        if mark:
            c.drawImage(mark, x, top - 6, 20, 20, mask="auto", preserveAspectRatio=True)
            x += 28
        c.setFillColor(MUTED)
        c.setFont("CF", 9)
        c.drawString(x, top, club[:90])
        c.setFont("CF", 8)
        c.drawString(MARGIN, 24, f"Stand {stand}")
        c.drawRightString(size[0] - MARGIN, 24, f"Seite {doc.page}")
        c.restoreState()

    out = io.BytesIO()
    # der Rahmen von reportlab rückt selbst um 6 Punkte ein, breite Tabellen aber nicht
    doc = SimpleDocTemplate(out, pagesize=size, leftMargin=MARGIN - 6, rightMargin=MARGIN - 6, topMargin=54,
                            bottomMargin=44,
                            title=title, author=club, creator="clubforge", invariant=1)
    doc.build(flow, onFirstPage=frame, onLaterPages=frame)
    return out.getvalue()
