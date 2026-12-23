"""Markdown-light (`clubforge/markdown.py`): dieselben Beispiele wie `packages/core/src/markdown.test.ts`."""

import json
import time
from pathlib import Path

import pytest

from clubforge import markdown

CASES = json.loads((Path(__file__).parent / "markdown_cases.json").read_text())["cases"]


@pytest.mark.parametrize("case", CASES, ids=[c["text"][:30] for c in CASES])
def test_shared_cases(case):
    chat = case.get("chat", False)
    html = str(markdown.to_html(case["text"], chat=chat)).replace(">\n<", "><")
    if case.get("same"):  # bleibt, wie es ist, in Texten und in Nachrichten
        for chat in (False, True):
            assert "<" not in str(markdown.to_html(case["text"], chat=chat)).removeprefix("<p>").removesuffix("</p>")
            assert markdown.to_plain(case["text"], chat=chat) == case["text"]
        return
    assert html == case["html"].replace(">\n<", "><")
    assert markdown.to_plain(case["text"], chat=chat) == case["plain"]


def test_linear():
    """Ungünstiger Text darf Worker und Suche nicht aufhalten: 10.000 Zeichen in Millisekunden."""
    for unit in ("_a ", "[", "[a](", "*a", " *a", "*a* ", "*_~a", "(*", " *(", "`a ", "**a ", "*a\n", "> *a\n", "*",
                 "http://a)", "http://a(", "http://(", "*http://a_"):
        src = (unit * 10_000)[:10_000]
        t = time.perf_counter()
        markdown.to_plain(src)
        markdown.to_html(src)
        assert time.perf_counter() - t < 0.5, unit


def test_bare_urls_like_the_app():
    """Dieselben Fälle wie `splitLinks` in packages/core/src/markdown.test.ts: Server und App finden denselben Link."""
    def links(s: str) -> list[str]:
        return list(markdown.bare_urls(s))

    assert links("Siehe https://example.org/a, https://example.org/b. Und https://example.org/c?") == [
        "https://example.org/a", "https://example.org/b", "https://example.org/c"]
    assert links("(siehe https://example.org/a)") == ["https://example.org/a"]
    assert links("(https://example.org/wiki/Lauf_(Sport)).") == ["https://example.org/wiki/Lauf_(Sport)"]
    assert links("„https://example.org/a“ <https://example.org/b> https://example.org/c(") == [
        "https://example.org/a", "https://example.org/b", "https://example.org/c"]
    assert links("https://maps.example.org/@49.0,8.4,15z Https://example.org") == [
        "https://maps.example.org/@49.0,8.4,15z", "Https://example.org"]
    # `_` am Ende gehört zur Adresse, außer es schließt eine Formatierung
    assert links("https://youtu.be/dQw4w9WgXc_ und https://example.org/a__") == [
        "https://youtu.be/dQw4w9WgXc_", "https://example.org/a__"]
    assert links("_https://example.org/x_, _siehe https://example.org/x_.") == ["https://example.org/x"] * 2
    assert links("_offen\nhttps://example.org/a_ *https://example.org/b*") == [
        "https://example.org/a_", "https://example.org/b"]
    assert links("javascript:alert(1) www.example.org xhttps://example.org https:// https://)") == []
