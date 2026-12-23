"""Markdown-light auf dem Server: als HTML für Seiten, die er selbst ausliefert (Ergänzung der Datenschutzseite), und
als Klartext für Push, Glocke, Mail und Suche.

Gleicher Umfang und gleiche Regeln wie `packages/core/src/markdown.ts` (dort beschrieben); Änderungen immer in beiden,
`tests/markdown_cases.json` prüft beide. Im HTML wird jeder Text escaped, rohes HTML gibt es nicht; Links nur mit
http(s) oder mailto, alles andere bleibt Text. Alles bleibt linear: Der Worker liest fremde Texte bis 10.000 Zeichen."""

import re
from bisect import bisect_left
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field

from markupsafe import Markup, escape

SAFE_HREF = re.compile(r"^(https?://\S+|mailto:\S+)$", re.I)
LINK = re.compile(r"\[([^\[\]\n]+)\]\(([^)\s\[]+)\)")
URL_START = re.compile(r"https?://(?:[^\W_]|\[)", re.I)
# Satzzeichen, offene Klammern, schließende Anführungszeichen und Formatzeichen am Ende gehören nicht zur Adresse. `_`
# nur, wenn davor eines offen ist: YouTube-Kennungen enden auch auf `_`
AFTER_URL = "(.,;:!?…\"'“”„‘’«»*~`"
HEADING = re.compile(r"^(#{1,3})\s+(.*)$")
BULLET = re.compile(r"^\s*[-*]\s+(.*)$")
ORDERED = re.compile(r"^\s*(\d{1,3}[.)])\s+(.*)$")
# „> 20 Personen“ ist kein Zitat, sonst verschwände das „mehr als“; in der zweiten Zeile eines Zitats schon
QUOTE = re.compile(r"^>\s+([^\s\d].*)$")
QUOTE_MORE = re.compile(r"^>\s?(.*)$")
SPECIAL = re.compile(r"[*_~`\[]|https?://", re.I)
UNDERSCORE_OR_BREAK = re.compile(r"__?|\n\n?")
CODE_OR_URL = re.compile(r"`|https?://", re.I)
# Mehr als Leerzeichen und ASCII-Satzzeichen: `*_*` und `(*)` sind keine Formatierung
SOLID = re.compile(r"[^\s!-/:-@\[-`{-~]")


def _word(c: str | None) -> bool:
    return bool(c) and c.isalnum()


def bare_url(s: str, i: int, underscores: int = 0) -> str | None:
    """Webadresse ab `i` im Fließtext. Klammern zählen nur paarweise dazu: `(siehe https://…/a)` endet vor der Klammer,
    `https://…/Lauf_(Sport)` nicht. `underscores`: so viele `_` am Ende schließen eine Formatierung. Gleich wie
    `bareUrl` in core."""
    m = URL_START.match(s, i)
    if m is None:
        return None
    end, opened = m.end(), 0
    while end < len(s) and not (s[end].isspace() or s[end] in "<>"):
        opened += (s[end] == "(") - (s[end] == ")")
        if opened < 0:
            break
        end += 1
    while s[end - 1] in AFTER_URL or (s[end - 1] == "_" and underscores > 0):
        underscores -= s[end - 1] == "_"
        end -= 1
    return s[i:end]


def _bare_urls_at(s: str) -> Iterator[tuple[int, str]]:
    done = opened = 0  # opened: Länge des offenen `_` oder `__` vor der Adresse
    seen = 0
    for m in re.finditer(r"https?://", s, re.I):
        at = m.start()
        if at < done or (at and _word(s[at - 1])):
            continue
        for u in UNDERSCORE_OR_BREAK.finditer(s, max(seen, done), at):
            mark, i = u.group(), u.start()
            if mark[0] == "\n":
                opened = 0 if opened == 1 or mark == "\n\n" else opened
            elif opened == len(mark) and _closes(s, i, mark):
                opened = 0
            elif _opens(s, i, mark):
                opened = len(mark)
        seen = at
        if url := bare_url(s, at, opened):
            done = at + len(url)
            yield at, url


def bare_urls(s: str) -> Iterator[str]:
    """Alle Webadressen in reinem Text, in der Reihenfolge der App (`splitLinks` in core)."""
    return (url for _, url in _bare_urls_at(s))


# ---------------------------------------------------------------- Zerlegen


@dataclass
class Node:
    """Stück einer Zeile: `text` und `code` tragen Text, `strong`, `em`, `del` und `link` weitere Stücke."""
    kind: str
    text: str = ""
    children: list["Node"] = field(default_factory=list)


@dataclass
class Block:
    kind: str  # paragraph, heading, bullets, numbers, quote
    blank: int = 0  # Leerzeilen davor
    level: int = 0
    lines: list[str] = field(default_factory=list)
    markers: list[str] = field(default_factory=list)


def _opens(s: str, i: int, mark: str) -> bool:
    before = s[i - 1] if i else ""
    after = s[i + len(mark):i + len(mark) + 1]
    if not after or after.isspace() or after == mark[0] or after in ")]}":
        return False
    if _word(before) or before == mark[0] or before == "\\":
        return False
    return _word(after) or not before or before.isspace() or before in "([{„*_~`"


def _closes(s: str, i: int, mark: str) -> bool:
    before, after = s[i - 1] if i else "", s[i + len(mark):i + len(mark) + 1]
    return (bool(before) and not before.isspace() and before != mark[0] and before not in "\\([{"
            and after != mark[0] and not (len(mark) == 1 and _word(after)))


def _closer(s: str, mark: str, skip: bytearray) -> Callable[[int], int]:
    """Funktion: nächstes Schlusszeichen ab einer Stelle oder -1. Einzelne Zeichen gelten bis zum Zeilenende und nur am
    Wortende, doppelte bis zur Leerzeile und auch im Wort, beide nur bis zum nächsten öffnenden (`closers` in core)."""
    single = len(mark) == 1
    ends, stops = [], []
    for m in re.finditer(re.escape(mark), s):
        i = m.start()
        if skip[i]:
            continue
        if _closes(s, i, mark):
            ends.append(i)
        elif _opens(s, i, mark):
            stops.append(i)
    if ends:
        stops = sorted(stops + [m.start() for m in re.finditer("\n" if single else "\n\n", s)])

    def find(start: int) -> int:
        k, n = bisect_left(ends, start), bisect_left(stops, start)
        return -1 if k == len(ends) or (n < len(stops) and stops[n] < ends[k]) else ends[k]

    return find


def parse_inline(s: str, *, chat: bool = False) -> list[Node]:
    if not SPECIAL.search(s):
        return [Node("text", s)] if s else []
    # Adressen und Code zuerst: Zeichen darin formatieren nicht
    spans: dict[int, tuple[int, Node]] = {}
    skip = bytearray(len(s))
    tick = _closer(s, "`", skip)
    urls = dict(_bare_urls_at(s))
    done = 0
    for m in CODE_OR_URL.finditer(s):
        i = m.start()
        if i < done:
            continue
        if url := urls.get(i):
            done = i + len(url)
            spans[i] = done, Node("link", url, [Node("text", url)]) if SAFE_HREF.match(url) else Node("text", url)
        elif s[i] == "`" and _opens(s, i, "`") and (end := tick(i + 1)) > 0:
            done = end + 1
            spans[i] = done, Node("code", s[i + 1:end])
        if i in spans:
            skip[i:done] = b"\1" * (done - i)
    closing = {mark: _closer(s, mark, skip) for mark in ("**", "__", "*", "_", "~")}

    out: list[Node] = []
    start = solid = 0  # Ende des letzten Stücks; nächstes Zeichen mit Inhalt (wächst nur, daher linear)
    for m in SPECIAL.finditer(s):
        i = m.start()
        if i < start:
            continue
        nodes: list[Node] | None = None
        end, c = i + 1, s[i]
        if i in spans:
            end, node = spans[i]
            nodes = [node]
        elif c in "*_~":
            mark = c + c if c != "~" and s.startswith(c + c, i) else c
            inner = i + len(mark)
            close = closing[mark](inner) if _opens(s, i, mark) else -1
            if close > inner:
                if solid < inner:
                    solid = found.start() if (found := SOLID.search(s, inner)) else len(s)
                if solid < close:
                    end = close + len(mark)
                    kind = "strong" if len(mark) == 2 else {"*": "strong", "_": "em", "~": "del"}[c]
                    nodes = [Node(kind, children=parse_inline(s[inner:close], chat=chat))]
        elif c == "[" and not chat and (link := LINK.match(s, i)):
            end = link.end()
            nodes = parse_inline(link.group(1), chat=chat)
            if SAFE_HREF.match(link.group(2)):
                nodes = [Node("link", link.group(2), nodes)]
        if nodes is None:
            continue
        if start < i:
            out.append(Node("text", s[start:i]))
        out += nodes
        start = end
    if start < len(s):
        out.append(Node("text", s[start:]))
    return out


def parse(src: str, *, chat: bool = False) -> list[Block]:
    """Blöcke eines Textes. `chat`: Regeln für Nachrichten, ohne Überschriften und [Text](Adresse)."""
    blocks: list[Block] = []
    blank = 0
    for raw in re.sub(r"\r\n?", "\n", src).split("\n"):
        line = raw.rstrip()
        if not line:
            blank += 1
            continue
        last = blocks[-1] if blocks else None
        kind, marker, content = "paragraph", "", line
        if not chat and (m := HEADING.match(line)):
            kind, marker, content = "heading", m.group(1), m.group(2)
        elif m := BULLET.match(line):
            kind, marker, content = "bullets", "•", m.group(1)
        elif m := ORDERED.match(line):
            kind, marker, content = "numbers", m.group(1), m.group(2)
        elif m := (QUOTE_MORE if last and last.kind == "quote" and not blank else QUOTE).match(line):
            kind, content = "quote", m.group(1)
        # Im Chat gehören Leerzeilen zum Text, sonst trennen sie Absätze
        if last and last.kind == kind != "heading" and (not blank or (chat and kind == "paragraph")):
            last.lines += [""] * blank
        else:
            last = Block(kind, blank, len(marker))
            blocks.append(last)
        last.lines.append(content)
        last.markers.append(marker)
        blank = 0
    return blocks


# ---------------------------------------------------------------- HTML


def _html(nodes: list[Node]) -> str:
    out = []
    for n in nodes:
        if n.kind == "text":
            out.append(str(escape(n.text)).replace("\n", "<br>\n"))
        elif n.kind == "code":
            out.append(f"<code>{escape(n.text)}</code>")
        elif n.kind == "link":
            out.append(f'<a href="{escape(n.text)}" rel="noopener noreferrer">{_html(n.children)}</a>')
        else:
            out.append(f"<{n.kind}>{_html(n.children)}</{n.kind}>")
    return "".join(out)


def to_html(src: str, *, heading_offset: int = 0, chat: bool = False) -> Markup:
    """Ganzer Text als HTML. `heading_offset` verschiebt die Überschriften (1 → h3 bei 2), damit sie unter den
    Überschriften der Seite stehen."""
    out: list[str] = []
    for b in parse(src, chat=chat):
        if b.kind in ("bullets", "numbers"):
            tag, expected, items = "ul" if b.kind == "bullets" else "ol", 1, []
            for marker, line in zip(b.markers, b.lines, strict=True):
                # Getippte Nummern bleiben („3. Januar“)
                number = int(marker[:-1]) if tag == "ol" else expected
                value = "" if number == expected else f' value="{number}"'
                items.append(f"<li{value}>{_html(parse_inline(line, chat=chat))}</li>")
                expected = number + 1
            out.append(f"<{tag}>{''.join(items)}</{tag}>")
            continue
        tag = {"quote": "blockquote", "heading": f"h{min(6, b.level + heading_offset)}"}.get(b.kind, "p")
        out.append(f"<{tag}>{_html(parse_inline(chr(10).join(b.lines), chat=chat))}</{tag}>")
    return Markup("\n".join(out))


# ---------------------------------------------------------------- Klartext


def _plain(nodes: list[Node]) -> str:
    out = []
    for n in nodes:
        out.append(n.text if n.kind in ("text", "code") else _plain(n.children))
        if n.kind == "link" and out[-1] != n.text:
            out.append(f" ({n.text})")
    return "".join(out)


def to_plain(src: str, *, chat: bool = False) -> str:
    """Klartext für Push, Glocke, Mail und Suche: ohne Formatzeichen, Zeilen bleiben, Links als „Text (Adresse)“."""
    out: list[str] = []
    for b in parse(src, chat=chat):
        out += [""] * b.blank
        if b.kind in ("bullets", "numbers"):
            out += [f"{marker} {_plain(parse_inline(line, chat=chat))}"
                    for marker, line in zip(b.markers, b.lines, strict=True)]
        else:
            out.append(_plain(parse_inline("\n".join(b.lines), chat=chat)))
    return "\n".join(out).strip()
