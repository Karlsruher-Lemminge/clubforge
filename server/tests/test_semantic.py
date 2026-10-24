"""Semantische Suche (F-SRCH-02, Migration 0038, `embeddings.py`, `embedder.py`).

- Rechnen: Trigger stellen Zeilen in die Schlange, der Worker-Schritt schreibt Vektoren bzw. entfernt sie, wenn eine
  Zeile nicht mehr in die Suche gehört.
- Suchen: Treffer nach Bedeutung nur, was die Person auch sonst sieht (RLS auf der Tabelle nach den Kandidaten).
- Dienst: die Schnittstelle wie text-embeddings-inference, im Testprozess mit einem Ersatzmodell.

Statt des Modells rechnet ein Ersatz mit Begriffsgruppen („langlauf“ und „loipe“ liegen auf derselben Achse); die Suche
läuft im Testprozess, aber als cf_api unter RLS. Hat der Stack selbst einen Embedding-Dienst, rechnet dessen Worker die
Testzeilen gleichzeitig mit dem echten Modell: dann laufen statt der Ersatz-Tests die Tests mit dem echten Modell über
die API (`test_real_model_*`).
"""

import contextlib
import dataclasses
import hashlib
import threading
import time
from uuid import UUID

import httpx
import numpy as np
import pytest
from sqlalchemy import text

from clubforge import embedder, embeddings, search
from clubforge.config import Embeddings, settings
from clubforge.ids import uuid7

from .conftest import PERSONAS, token_for

DIM = 384
TOM, MIA = PERSONAS["tom"], PERSONAS["mia"]
GROUPS = [{"langlauf", "loipe", "skilanglauf", "ski"}, {"kasse", "kassenprüfung", "finanzen"}]
STAMP = uuid7().hex[:8]


def fake_vector(t: str) -> list[float]:
    """Begriffsgruppen auf feste Achsen, andere Wörter gestreut und schwach; normiert wie das echte Modell. Füllwörter
    dürfen den Abstand kaum verschieben, sonst lägen passende Texte über `max_distance` (für e5 eingestellt)."""
    v = np.zeros(DIM, dtype=np.float32)
    for w in t.lower().replace("query: ", " ").replace("passage: ", " ").split():
        w = w.strip("?.,!:")
        g = next((i for i, grp in enumerate(GROUPS) if w in grp), None)
        if g is not None:
            v[g] += 1.0
        else:
            v[10 + int(hashlib.sha256(w.encode()).hexdigest(), 16) % (DIM - 10)] += 0.05
    n = np.linalg.norm(v)
    return (v / n if n else v).tolist()


def fake_embed(texts: list[str]) -> list[list[float]]:
    return [fake_vector(t) for t in texts]


@pytest.fixture(scope="module")
def stack_has_embedder(client) -> bool:
    return client.get("/.well-known/clubforge.json").json().get("semantic_search") is True


@pytest.fixture
def fake_only(stack_has_embedder):
    if stack_has_embedder:
        pytest.skip("Der Stack hat einen Embedding-Dienst; sein Worker rechnet die Testzeilen mit dem echten Modell")


@pytest.fixture
def rls(monkeypatch, api_engine, owner):
    """Suche im Testprozess als cf_api (RLS wie in der API), Worker-Schritte als Eigentümer."""

    @contextlib.contextmanager
    def tx(member_id=None):
        with api_engine.begin() as conn:
            if member_id is not None:
                conn.execute(text("SELECT set_config('app.member_id', :m, true)"), {"m": str(member_id)})
            yield conn

    monkeypatch.setattr(search, "tx", tx)
    monkeypatch.setattr(embeddings, "engine", owner)


CREATED: dict[str, list[UUID]] = {"event": [], "news": []}


@pytest.fixture(scope="module", autouse=True)
def _cleanup(owner):
    yield
    with owner.begin() as c:
        c.execute(text("DELETE FROM embedding_queue WHERE id = ANY(:i)"), {"i": CREATED["event"] + CREATED["news"]})
        c.execute(text("DELETE FROM event_invitee WHERE event_id = ANY(:e)"), {"e": CREATED["event"]})
        c.execute(text("DELETE FROM event WHERE id = ANY(:e)"), {"e": CREATED["event"]})
        c.execute(text("DELETE FROM news_post WHERE id = ANY(:n)"), {"n": CREATED["news"]})


def make_event(owner, title: str, description: str, *, private_for: UUID | None = None) -> UUID:
    eid = uuid7()
    CREATED["event"].append(eid)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event (id, title, description, local_start, duration_min, visibility, created_by)
                          VALUES (:e, :t, :d, now() + interval '3 days', 60, :v, :by)"""),
                  {"e": eid, "t": title, "d": description, "v": "private" if private_for else "club", "by": TOM})
        if private_for:
            c.execute(text("INSERT INTO event_invitee (id, event_id, member_id) VALUES (:i, :e, :m)"),
                      {"i": uuid7(), "e": eid, "m": private_for})
    return eid


def make_draft(owner, title: str, body: str) -> UUID:
    nid = uuid7()
    CREATED["news"].append(nid)
    with owner.begin() as c:
        c.execute(text("""INSERT INTO news_post (id, title, body, audience, author_id)
                          VALUES (:n, :t, :b, 'club', :a)"""), {"n": nid, "t": title, "b": body, "a": TOM})
    return nid


def queued(owner, i: UUID) -> bool:
    with owner.connect() as c:
        return c.execute(text("SELECT count(*) FROM embedding_queue WHERE id = :i"), {"i": i}).scalar() > 0


def vector_model(owner, kind: str, i: UUID) -> str | None:
    with owner.connect() as c:
        return c.execute(text(f"SELECT model FROM {kind}_vector WHERE id = :i"), {"i": i}).scalar()


def test_fuse_prefers_items_in_both_lists():
    """Reciprocal Rank Fusion: was beide Listen finden, steht vorn; bei gleichem Schlüssel gewinnt die erste Zeile."""

    @dataclasses.dataclass
    class R:
        id: str
        src: str

    lex = [R("a", "lex"), R("b", "lex")]
    sem = [R("c", "sem"), R("b", "sem")]
    out = embeddings.fuse(lex, sem)
    assert [r.id for r, _ in out][0] == "b"
    assert {r.id: r.src for r, _ in out} == {"a": "lex", "b": "lex", "c": "sem"}


def test_requests_bundle_by_chars():
    """Stapel nach Zeichen: kurze zusammen, ein überlanger Text allein (nie ein leerer Stapel)."""
    assert embeddings._parts(["a" * 10] * 5, budget=25) == [["a" * 10] * 2, ["a" * 10] * 2, ["a" * 10]]
    assert embeddings._parts(["a" * 50, "b"], budget=25) == [["a" * 50], ["b"]]
    assert embeddings._parts([]) == []


def test_switch_follows_server_and_club():
    assert embeddings.semantic_on({}, True)
    assert not embeddings.semantic_on({"search": {"semantic": False}}, True)
    assert not embeddings.semantic_on({}, False)


def test_queue_vectors_and_removal(owner, rls, fake_only):
    """Neue Zeilen kommen in die Schlange, der Worker-Schritt schreibt den Vektor; eine Änderung stellt sie erneut an,
    ein gelöschter Termin verliert seinen Vektor."""
    eid = make_event(owner, f"Pytest Vektor {STAMP}", "Treffen an der Loipe")
    assert queued(owner, eid)
    assert embeddings.process_once(fake_embed, ids=[eid]) == 1
    assert vector_model(owner, "event", eid) == settings.embeddings.model and not queued(owner, eid)
    with owner.begin() as c:
        c.execute(text("UPDATE event SET description = 'Treffen am Parkplatz' WHERE id = :e"), {"e": eid})
    assert queued(owner, eid)
    with owner.begin() as c:
        c.execute(text("UPDATE event SET deleted_at = now() WHERE id = :e"), {"e": eid})
    embeddings.process_once(fake_embed, ids=[eid])
    assert vector_model(owner, "event", eid) is None and not queued(owner, eid)


def test_change_while_embedding_is_recomputed(owner, rls, fake_only):
    """Ändert sich der Text, während der Dienst rechnet, bleibt die Zeile vorgemerkt (der Vektor ist veraltet)."""
    eid = make_event(owner, f"Pytest Vektor {STAMP}", "Treffen an der Loipe")

    def edit_meanwhile(texts: list[str]) -> list[list[float]]:
        with owner.begin() as c:
            c.execute(text("UPDATE event SET description = 'Treffen am Parkplatz' WHERE id = :e"), {"e": eid})
        return fake_embed(texts)

    embeddings.process_once(edit_meanwhile, ids=[eid])
    assert vector_model(owner, "event", eid) and queued(owner, eid)
    embeddings.process_once(fake_embed, ids=[eid])
    assert not queued(owner, eid)


def test_semantic_hits_respect_visibility(owner, rls, fake_only):
    """„Langlauf“ findet den Vereinstermin an der Loipe (ohne gemeinsames Wort); den privaten Termin und Toms Entwurf
    nur Tom (RLS nach den Kandidaten). Keine kurzen Wörter in der Anfrage: Die Tippfehler-Toleranz mit Präfix ließe
    „zum“ auf „gemeinsam“ passen, dann wäre es ein Worttreffer."""
    club = make_event(owner, f"Pytest Treffen {STAMP}", "Gemeinsam an die Loipe")
    secret = make_event(owner, f"Pytest Geheim {STAMP}", "Skilanglauf im kleinen Kreis", private_for=TOM)
    draft = make_draft(owner, f"Pytest Entwurf {STAMP}", "Loipe gespurt")
    embeddings.process_once(fake_embed, ids=[club, secret, draft])

    def ids(member: UUID, q: str) -> tuple[set[str], bool]:
        hits, semantic = search.search(member, q, 50, {"event", "news"}, embed=fake_embed)
        return {h.id for h in hits}, semantic

    mia, semantic = ids(MIA, "Langlauf")
    assert semantic
    # ohne gemeinsames Wort: als Treffer nur nach Bedeutung gekennzeichnet
    found = {h.id: h.match for h in search.search(MIA, "Langlauf", 50, {"event"}, embed=fake_embed)[0]}
    assert found[str(club)] == "meaning"
    assert str(club) in mia and str(secret) not in mia and str(draft) not in mia
    tom, _ = ids(TOM, "Langlauf")
    assert {str(club), str(secret), str(draft)} <= tom
    # nichts Ähnliches: die Abstandsgrenze hält Treffer nach Bedeutung heraus
    other, _ = ids(TOM, "Kassenprüfung")
    assert not {str(club), str(secret), str(draft)} & other


def test_search_without_service_is_fulltext_only(rls):
    hits, semantic = search.search(MIA, "Schwimmtraining", 20, {"event"})
    assert not semantic and hits


class FakeModel:
    def embed(self, texts):
        return fake_embed(texts)


def test_embedder_speaks_tei(monkeypatch):
    """Der Dienst antwortet wie text-embeddings-inference; `embeddings.embed` spricht ihn an, Fehler bleiben Fehler."""
    srv = embedder.make_server(FakeModel(), 0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{srv.server_address[1]}"
    try:
        assert httpx.get(f"{url}/health").json() == {"status": "ok"}
        r = httpx.post(f"{url}/embed", json={"inputs": ["passage: Loipe", "passage: Kasse"]})
        assert r.status_code == 200 and len(r.json()) == 2 and len(r.json()[0]) == DIM
        assert httpx.post(f"{url}/embed", json={"inputs": []}).status_code == 422
        assert httpx.post(f"{url}/embed", json={"inputs": ["x"] * 65}).status_code == 422
        assert httpx.post(f"{url}/embed", json={"text": "x"}).status_code == 422
        monkeypatch.setattr(embeddings, "settings", dataclasses.replace(settings, embeddings=Embeddings(url=url)))
        assert embeddings.embed(["query: Loipe"])[0] == pytest.approx(fake_vector("Loipe"), abs=1e-6)
        assert embeddings.query_vector("Langlauf") == pytest.approx(fake_vector("Langlauf"), abs=1e-6)
        assert embeddings.check() == 0
        assert embeddings.purge() == 1  # mit eingetragenem Dienst löscht purge nichts
        # Anderes Modell mit anderer Vektorlänge: Fehler statt kaputter Zeilen, die Suche nimmt den Volltext
        monkeypatch.setattr(FakeModel, "embed", lambda self, texts: [[1.0] * 8 for _ in texts])
        with pytest.raises(ValueError, match="statt 384"):
            embeddings.embed(["query: Loipe"])
        assert embeddings.query_vector("Langlauf") is None
        assert embeddings.check() == 1
    finally:
        srv.shutdown()
    # Dienst weg: die Suche fällt auf den Volltext zurück statt zu scheitern
    assert embeddings.query_vector("Langlauf") is None


# ---------------------------------------------------------------- mit dem echten Modell (nur mit Dienst im Stack)


@pytest.fixture
def real_only(stack_has_embedder):
    if not stack_has_embedder:
        pytest.skip("Kein Embedding-Dienst im Stack (deploy/embeddings.sh)")


def test_real_model_finds_by_meaning(owner, client, real_only):
    """Über die API mit multilingual-e5-small: der Worker rechnet die neuen Termine, „Hauptversammlung“ findet die
    Mitgliederversammlung für alle, die private Generalversammlung nur für Tom. Die Kassenprüfung liegt unter
    `max_distance`, aber zu weit hinter dem besten Treffer (`margin`). Titel ohne Zufallsteil: der verschiebt die
    Abstände. Anfrage und Termine teilen kein Wort, auch nicht unscharf (sonst träfe der Volltext)."""
    club = make_event(owner, "Mitgliederversammlung", "Mit Wahl des Vorstands")
    secret = make_event(owner, "Generalversammlung", "Bericht des Vorstands und Entlastung", private_for=TOM)
    kasse = make_event(owner, "Kassenprüfung", "Im Vereinsheim")
    deadline = time.time() + 120
    while time.time() < deadline and any(vector_model(owner, "event", e) is None for e in (club, secret, kasse)):
        time.sleep(2)
    assert all(vector_model(owner, "event", e) for e in (club, secret, kasse)), "Worker hat nicht gerechnet"

    def hits(member: UUID) -> dict[str, str]:
        r = client.get("/api/v1/search", params={"q": "Hauptversammlung", "types": "event", "limit": 50},
                       headers={"Authorization": f"Bearer {token_for(member)}"})
        assert r.status_code == 200 and r.json()["semantic"], r.text
        return {h["id"]: h["title"] for h in r.json()["hits"]}

    mia, tom = hits(MIA), hits(TOM)
    assert str(club) in mia and str(secret) not in mia, mia
    assert {str(club), str(secret)} <= tom.keys(), tom
    assert str(kasse) not in tom, tom
