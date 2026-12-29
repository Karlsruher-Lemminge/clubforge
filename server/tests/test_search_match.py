"""Wortteile, Synonyme und Tippfehler (F-SRCH-01 AK3, F-ADM-08): Der Server findet wie das Gerät auch mitten im Wort,
stellt solche Treffer nach hinten und sagt der App, warum ein Treffer dasteht und was zu markieren ist."""

from uuid import uuid4

import pytest
from sqlalchemy import text

from clubforge.search import _near, explain, matcher, snippet

from .conftest import PERSONAS, token_for

MIA = PERSONAS["mia"]


def test_inside_only_for_the_typed_word():
    m, p = matcher([["zeiten", "termine"]], "inside", {"zeiten": "zeit"})
    assert p == {"r0_0": "zeiten.*", "i0_0": ".+zeiten.*", "s0_0": ".+zeit", "e0_0": "zeiten",
                 "r0_1": "termine.*", "e0_1": "termine"}
    # zwei Buchstaben stehen in fast jedem Wort, ein kurzer Stamm am Ende auch
    assert "i0_0" not in matcher([["to"]], "inside", {"to": "to"})[1]
    assert "s0_0" not in matcher([["baden"]], "inside", {"baden": "bad"})[1]


def test_explain_names_what_counts():
    stem = {"läufe": "lauf", "lauf": "lauf", "zeiten": "zeit", "schwimmzeit": "schwimmzeit",
            "schwimen": "schwim"}

    def why(body, *groups):
        w = explain(body, [list(g) for g in groups], stem)
        return w.marks, w.reason

    assert why("Training am See", ["training"]) == ([], None)
    assert why("Der Lauf am See", ["läufe"]) == (["lauf"], None)
    assert why("Mein Fahrrad", ["rad", "fahrrad"]) == (["fahrrad"], "synonym")
    # Den Wortteil markiert die App selbst, die Grundform nennt der Server
    assert why("Schwimmtraining", ["training"]) == ([], None)
    assert why("Schwimmzeit", ["zeiten"]) == (["schwimmzeit"], None)
    assert why("Schwimmtraining", ["schwimen"]) == (["schwimmtraining"], "typo")
    assert why("Ganz anderes", ["schwimen"]) == ([], None)


def test_near_is_a_prefix_with_typos():
    assert _near("schwim", "schwimmtraining", 1) and _near("trainig", "trainingsplan", 1)
    assert not _near("schwimen", "schwimmtraining", 1) and not _near("schwim", "schwarzwald", 1)
    assert not _near("laufen", "l", 1)


def test_snippet_falls_back_to_the_inside_of_a_word():
    assert "Schwimmtraining" in snippet("Vorab " * 60 + "Schwimmtraining heute " + "danach " * 60, ["training"])


@pytest.fixture
def messages(owner):
    """Je eine Nachricht mit dem Wort am Anfang, mitten im Wort, über ein Synonym und nur als verwandtes Wort."""
    word = "".join(chr(ord("a") + int(c, 16)) for c in uuid4().hex[:8])
    with owner.begin() as c:
        conv = c.execute(text("""
            SELECT c.id FROM conversation c JOIN conversation_participant p ON p.conversation_id = c.id
            WHERE p.member_id = :m AND c.kind = 'channel' AND c.rudel_id IS NOT NULL ORDER BY c.id LIMIT 1"""),
            {"m": MIA}).scalar_one()

        def add(body, days):
            return str(c.execute(text("""
                INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window)
                VALUES (gen_random_uuid(), :c, :a, :b, now() - make_interval(days => :d), true) RETURNING id"""),
                {"c": conv, "a": MIA, "b": body, "d": days}).scalar_one())

        ids = {"start": add(f"Heute {word}stunde", 20), "inside": add(f"Unser Vor{word} fällt aus", 1)}
    yield word, ids
    with owner.begin() as c:
        c.execute(text("DELETE FROM message WHERE id = ANY(:i)"), {"i": list(ids.values())})


def hits(client, q, **params):
    r = client.get("/api/v1/search", params={"q": q, "types": "message", **params},
                   headers={"Authorization": f"Bearer {token_for(MIA)}"})
    assert r.status_code == 200, r.text
    return [h for h in r.json()["hits"] if h["match"] != "meaning"]


def test_server_finds_inside_words_and_ranks_them_last(client, messages):
    word, ids = messages
    found = hits(client, word)
    assert [(h["id"], h["inside"]) for h in found] == [(ids["start"], False), (ids["inside"], True)]
    assert all(h["reason"] is None for h in found)
    # Ein genauer Treffer weicht keinem Wortteil, auch wenn der neuer ist; nach Datum zählt nur das Datum
    assert [h["id"] for h in hits(client, word, limit=1)] == [ids["start"]]
    assert [h["id"] for h in hits(client, word, sort="date")] == [ids["inside"], ids["start"]]


def test_typo_is_named(client, messages):
    word, ids = messages
    [hit] = hits(client, f"{word}stumde")
    assert hit["id"] == ids["start"] and hit["reason"] == "typo" and hit["marks"] == [f"{word}stunde"]
    assert not hit["inside"]


def test_synonym_is_named(client):
    """„bahnen“ steht im Testverein für „schwimmtraining“ (Seed)."""
    r = client.get("/api/v1/search", params={"q": "bahnen", "types": "event"},
                   headers={"Authorization": f"Bearer {token_for(MIA)}"}).json()
    hit = next(h for h in r["hits"] if h["title"] == "Schwimmtraining")
    assert hit["reason"] == "synonym" and "schwimmtraining" in hit["marks"]
