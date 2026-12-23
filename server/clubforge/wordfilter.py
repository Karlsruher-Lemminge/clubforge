"""Wortfilter für Nachrichten, Neuigkeiten, Umfragen und Profiltexte (Entwurf 2026-12-22 § 4.3).

Verglichen werden ganze Wörter, nie Wortteile: Ein Treffer lehnt den Text ab, und ein Fehltreffer in einem harmlosen
Wort wäre für die schreibende Person nicht zu verstehen. Wer absichtlich umschreibt, kommt durch; dafür gibt es das
Melden. Es gilt die Grundliste (`wordlist.txt`) ohne die vom Verein abgeschalteten Wörter, dazu seine eigenen; beides
steht in `word_filter` (Migration 0061) und nicht in `club_setting`, das auf jedes Gerät geht."""

import re
import unicodedata
from collections.abc import Iterable
from datetime import UTC, datetime
from functools import cache
from pathlib import Path
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter
from pydantic import BaseModel, Field, StringConstraints, field_validator
from sqlalchemy import Connection, bindparam, text
from sqlalchemy.dialects.postgresql import JSONB

from . import audit, authz
from .auth import CurrentPrincipal
from .db import tx
from .errors import Problem, say
from .ids import stable

router = APIRouter(prefix="/api/v1")
MAX_EXTRA = 500
_TOKEN = re.compile(r"[^\W_]+")


def _tokens(s: str) -> list[str]:
    """Wörter in Normalform (Breitzeichen, zusammengesetzte Umlaute), ohne unsichtbare Zeichen mitten im Wort."""
    s = unicodedata.normalize("NFKC", s)
    return _TOKEN.findall("".join(c for c in s if unicodedata.category(c) != "Cf"))


def _key(s: str) -> str:
    return " ".join(_tokens(s)).casefold()


@cache
def base_words() -> tuple[str, ...]:
    lines = (Path(__file__).parent / "wordlist.txt").read_text(encoding="utf-8").splitlines()
    return tuple(dict.fromkeys(_key(w) for w in lines if w.strip() and not w.startswith("#")))


def find(s: str, words: Iterable[str]) -> str | None:
    """Erster Treffer, so wie er im Text steht; Einträge aus mehreren Wörtern treffen in dieser Reihenfolge."""
    entries = {tuple(_key(w).split()) for w in words} - {()}
    if not entries:
        return None
    tokens = _tokens(s)
    folded = [t.casefold() for t in tokens]
    lengths = sorted({len(e) for e in entries})
    for i in range(len(tokens)):
        for n in lengths:
            if tuple(folded[i:i + n]) in entries:
                return " ".join(tokens[i:i + n])
    return None


def check(conn: Connection, *texts: str | None) -> None:
    """422 `blocked_word` mit dem gefundenen Wort. Der Hinweis erscheint auch Stunden später als Ergebnis einer offline
    geschriebenen Nachricht und muss deshalb für sich allein verständlich sein."""
    row = conn.execute(text("SELECT enabled, extra, disabled FROM cf_word_filter()")).one_or_none()
    if row is not None and not row.enabled:
        return
    words = active_words(row.extra, row.disabled) if row is not None else base_words()
    for t in texts:
        if t and (hit := find(t, words)):
            raise Problem(422, "blocked_word",
                          say("detail.blocked_word", "Das Wort „{word}“ ist hier nicht erlaubt. Bitte formuliere den "
                                                     "Text um und schicke ihn noch einmal.", word=hit))


def active_words(extra: list[str], disabled: list[str]) -> list[str]:
    off = set(disabled)
    return [w for w in base_words() if w not in off] + extra


# ---------------------------------------------------------------- Verwaltung (nur Vereins-Admins)

FilterWord = Annotated[str, StringConstraints(strip_whitespace=True, min_length=2, max_length=60)]


class WordFilterSet(BaseModel):
    enabled: bool = True
    extra: list[FilterWord] = Field(default_factory=list, max_length=MAX_EXTRA)
    disabled: list[FilterWord] = Field(default_factory=list, max_length=MAX_EXTRA)

    @field_validator("extra", "disabled")
    @classmethod
    def _normal(cls, v: list[str]) -> list[str]:
        out = sorted({_key(w) for w in v})
        if any(len(w) < 2 for w in out):
            raise ValueError("Ein Eintrag braucht mindestens zwei Buchstaben")
        return out


def word_filter_set(conn: Connection, actor: UUID, cmd: WordFilterSet) -> dict:
    if not authz.db_is_club_admin(conn, actor):
        raise Problem(403, "forbidden", "Das dürfen nur Vereins-Admins")
    base = set(base_words())
    new = {"enabled": cmd.enabled, "extra": [w for w in cmd.extra if w not in base],
           "disabled": [w for w in cmd.disabled if w in base]}
    old = conn.execute(text("SELECT enabled, extra, disabled FROM word_filter FOR UPDATE")).mappings().one_or_none()
    if old is not None and dict(old) == new:
        return {"changed": False}
    fid = stable("word_filter")
    conn.execute(text("""INSERT INTO word_filter (id, enabled, extra, disabled, updated_by, updated_at)
                         VALUES (:id, :enabled, :extra, :disabled, :by, :at)
                         ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, extra = excluded.extra,
                           disabled = excluded.disabled, updated_by = excluded.updated_by,
                           updated_at = excluded.updated_at""").bindparams(bindparam("extra", type_=JSONB),
                                                                           bindparam("disabled", type_=JSONB)),
                 {"id": fid, "by": actor, "at": datetime.now(UTC), **new})
    audit.write(conn, actor, "word_filter.update", "word_filter", fid, before=dict(old) if old else None, after=new)
    return {"changed": True}


HANDLERS: dict = {"word_filter.set": (WordFilterSet, word_filter_set)}


@router.get("/admin/word-filter")
def get_word_filter(p: CurrentPrincipal) -> dict:
    with tx(p.member_id) as conn:
        if not authz.db_is_club_admin(conn, p.member_id):
            raise Problem(403, "forbidden", "Nur für Vereins-Admins")
        row = conn.execute(text("SELECT enabled, extra, disabled FROM word_filter")).mappings().one_or_none()
    return {"base": list(base_words()), **(row or {"enabled": True, "extra": [], "disabled": []})}
