"""Filterleiste der Suche (Entwurf „Suche verfeinern“): Zeitraum, Person, Gruppe und Sortierung nach Datum wirken in
der Abfrage, unter RLS wie die Suche selbst."""

from datetime import date, timedelta
from uuid import uuid4

import pytest
from sqlalchemy import text

from .conftest import PERSONAS, token_for

MIA, TOM = PERSONAS["mia"], PERSONAS["tom"]


@pytest.fixture
def messages(owner):
    """Drei Nachrichten mit einem eigenen Wort: zwei im ersten Kanal von Mia (von Mia vor 10, von Tom vor 40 Tagen),
    eine im zweiten (von Mia vor 100 Tagen, außerhalb des Sync-Fensters)."""
    word = f"Filterwort{uuid4().hex[:8]}"
    with owner.begin() as c:
        chans = c.execute(text("""
            SELECT c.id, c.rudel_id FROM conversation c JOIN conversation_participant p ON p.conversation_id = c.id
            WHERE p.member_id = :m AND c.kind = 'channel' AND c.rudel_id IS NOT NULL ORDER BY c.id LIMIT 2"""),
            {"m": MIA}).all()
        assert len(chans) == 2 and chans[0].rudel_id != chans[1].rudel_id

        def add(conv, author, days):
            return c.execute(text("""
                INSERT INTO message (id, conversation_id, author_id, body, created_at, in_window)
                VALUES (gen_random_uuid(), :c, :a, :b, now() - make_interval(days => :d), :d < 90) RETURNING id"""),
                {"c": conv, "a": author, "b": f"Hinweis mit {word}", "d": days}).scalar_one()

        ids = {"mia10": add(chans[0].id, MIA, 10), "tom40": add(chans[0].id, TOM, 40),
               "mia100": add(chans[1].id, MIA, 100)}
    yield word, {k: str(v) for k, v in ids.items()}, chans[0].rudel_id
    with owner.begin() as c:
        c.execute(text("DELETE FROM message WHERE id = ANY(:i)"), {"i": list(ids.values())})


def found(client, word, **params):
    r = client.get("/api/v1/search", params={"q": word, "types": "message", **params},
                   headers={"Authorization": f"Bearer {token_for(MIA)}"})
    assert r.status_code == 200, r.text
    # Nur Treffer mit dem Wort: Mit Embedding-Dienst kommen ähnliche Nachrichten anderer Tests nach Bedeutung dazu
    return [h["id"] for h in r.json()["hits"] if h["type"] == "message" and h["match"] != "meaning"]


def test_author_group_and_range(client, messages):
    word, ids, rudel = messages
    assert set(found(client, word)) == set(ids.values())
    assert set(found(client, word, author=str(MIA))) == {ids["mia10"], ids["mia100"]}
    assert set(found(client, word, rudel=str(rudel))) == {ids["mia10"], ids["tom40"]}
    today = date.today()
    assert set(found(client, word, **{"from": str(today - timedelta(days=50)), "to": str(today)})) == {
        ids["mia10"], ids["tom40"]}
    # Nur ein Ende: offen nach der anderen Seite; vertauschte Enden gelten als Zeitraum
    assert set(found(client, word, to=str(today - timedelta(days=60)))) == {ids["mia100"]}
    assert set(found(client, word, **{"from": str(today), "to": str(today - timedelta(days=50))})) == {
        ids["mia10"], ids["tom40"]}
    assert found(client, word, author=str(TOM), rudel=str(rudel)) == [ids["tom40"]]


def test_broad_filters_change_nothing(client, messages):
    word, ids, _ = messages
    assert set(found(client, word, **{"from": "2000-01-01", "to": "2100-12-31"})) == set(ids.values())


def test_sort_by_date(client, messages):
    word, ids, _ = messages
    assert found(client, word, sort="date") == [ids["mia10"], ids["tom40"], ids["mia100"]]


def test_event_range_picks_the_occurrence_in_range(client, owner):
    with owner.connect() as c:
        occ = c.execute(text("""
            SELECT o.id, o.start_at, (o.start_at AT TIME ZONE 'Europe/Berlin')::date AS day FROM occurrence o
            JOIN event e ON e.id = o.event_id
            WHERE e.title = 'Schwimmtraining' AND o.start_at > now() + interval '10 days' AND o.cancelled_at IS NULL
            ORDER BY o.start_at LIMIT 1""")).one()
    r = client.get("/api/v1/search", params={"q": "schwimmtraining", "types": "event", "from": str(occ.day),
                                             "to": str(occ.day)},
                   headers={"Authorization": f"Bearer {token_for(MIA)}"}).json()
    hit = next(h for h in r["hits"] if h["title"] == "Schwimmtraining")
    assert hit["occurrence_id"] == str(occ.id) and hit["at"].startswith(occ.start_at.astimezone().strftime("%Y"))
    # Ohne Zeitraum der nächste Einzeltermin, also ein früherer
    plain = client.get("/api/v1/search", params={"q": "schwimmtraining", "types": "event"},
                       headers={"Authorization": f"Bearer {token_for(MIA)}"}).json()
    nxt = next(h for h in plain["hits"] if h["title"] == "Schwimmtraining")
    assert nxt["occurrence_id"] != str(occ.id) and nxt["at"] < hit["at"]
