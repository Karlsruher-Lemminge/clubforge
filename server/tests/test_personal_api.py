"""Lesefunktionen für Programme (Entwurf 0.9 § 5): dieselbe Sicht wie authz.py, ohne alles Private."""

import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text

from clubforge import club_config
from clubforge.authz import Dataset, Visibility
from clubforge.ids import uuid7
from clubforge.notify_model import TZ
from clubforge.personal import RIGHTS, docs
from clubforge.personal.operations import MAX_ROWS, OPERATIONS, AgendaIn, my_agenda
from clubforge.personal.principal import PER_MINUTE, Personal

from . import test_personal_keys as keys
from .conftest import PERSONAS, token_for
from .test_integrations import set_modules
from .test_personal_keys import new_key, update
from .test_privacy import q

_cleanup = keys._cleanup
_module = keys._module
BASE = "/api/v1/personal"
DOC = Path("/app/docs/programme.md")
WEEK = timedelta(days=7)


@pytest.fixture(scope="module")
def vis(owner) -> Visibility:
    with owner.connect() as c:
        return Visibility(Dataset.load(c))


@pytest.fixture(scope="module")
def people(vis) -> list[UUID]:
    """Alle Personas, dazu je jemand aus einer privaten Gruppe, mit einem privaten Termin und mit privater Zusage"""
    r = vis.ds.rows
    out = list(PERSONAS.values())
    out += [m for m in vis.memberships if vis.is_active(m) and any(private(vis, g) for g in vis.memberships[m])][:2]
    out += [m for e, ms in vis.invitees.items() if r["event"][e]["visibility"] == "private"
            for m in ms if vis.is_active(m)][:2]
    return list(dict.fromkeys(m for m in out if r["member"][m]["app_blocked_at"] is None))


@pytest.fixture(scope="module")
def key(client, owner, _module):
    """Key je Person; vor jeder Anfrage steht der Zähler der Grenze je Minute auf null"""
    made: dict[UUID, tuple[UUID, str]] = {}

    def get(m: UUID) -> str:
        if m not in made:
            made[m] = new_key(client, m, ("read", "people"))
        update(owner, "UPDATE personal_key SET rate_count = 0 WHERE id = :i", i=made[m][0])
        return made[m][1]

    return get


@pytest.fixture(scope="module")
def ask(client, key):
    def run(m: UUID, name: str, status: int = 200, **params):
        r = client.get(f"{BASE}/{name}", params=params, headers={"Authorization": f"Bearer {key(m)}"})
        assert r.status_code == status, r.text
        return r.json()

    return run


def private(vis, rid: UUID) -> bool:
    return vis.ds.rows["rudel"][rid]["visibility"] == "private"


def event_public(vis, eid: UUID) -> bool:
    """Referenz ohne `rudel_ids`: über die Ziele selbst"""
    e = vis.ds.rows["event"][eid]
    return e["visibility"] == "club" or \
        e["visibility"] == "rudel" and any(not private(vis, g) for g in vis.event_rudel[eid])


def news_public(vis, nid: UUID) -> bool:
    n = vis.ds.rows["news_post"][nid]
    return n["published"] and (n["audience"] == "club" or any(not private(vis, g) for g in vis.news_rudel[nid]))


def in_days(vis, first: date, last: date) -> list[UUID]:
    a, b = (datetime(d.year, d.month, d.day, tzinfo=TZ) for d in (first, last + timedelta(days=1)))
    return [i for i, o in vis.ds.rows["occurrence"].items() if o["end_at"] > a and o["start_at"] < b]


def ids(rows: list[dict]) -> set[UUID]:
    return {UUID(r["id"]) for r in rows}


# ---------------------------------------------------------------- Gleich wie authz.py, ohne Privates


def test_events_match_authz(vis, people, ask):
    today, seen, dropped = datetime.now(TZ).date(), 0, 0
    for m in people:
        for week in range(-2, 8):
            first, last = today + week * WEEK, today + week * WEEK + timedelta(days=6)
            sees = {o for o in in_days(vis, first, last) if vis.occurrence(m, o)}
            expected = {o for o in sees if event_public(vis, vis.ds.rows["occurrence"][o]["event_id"])}
            out = ask(m, "list_events", start=first, end=last)
            assert not out["more"] and len(expected) <= MAX_ROWS
            assert ids(out["events"]) == expected, (m, first)
            for e in out["events"]:
                names = {vis.ds.rows["rudel"][g]["name"] for g in vis.event_rudel[UUID(e["event_id"])]
                         if not private(vis, g)}
                assert {g["name"] for g in e["groups"]} == (names if e["audience"] == "groups" else set())
            seen += len(expected)
            dropped += len(sees - expected)
    assert seen > 100 and dropped > 0, "Stichprobe ohne Aussage"


def test_one_event_or_the_same_404(vis, people, ask):
    asked = {"ok": 0, "private": 0, "invisible": 0}
    answers = set()
    for m in people:
        picked: dict[str, UUID] = {}
        for o, row in vis.ds.rows["occurrence"].items():
            sees = vis.occurrence(m, o)
            kind = "invisible" if not sees else "ok" if event_public(vis, row["event_id"]) else "private"
            picked.setdefault(kind, o)
        for kind, o in picked.items():
            asked[kind] += 1
            if kind == "ok":
                assert UUID(ask(m, "get_event", id=o)["id"]) == o
            else:
                answers |= {json.dumps(ask(m, n, 404, id=o), sort_keys=True)
                            for n in ("get_event", "list_participants")}
        answers.add(json.dumps(ask(m, "get_event", 404, id=uuid4()), sort_keys=True))
    assert all(asked.values()), asked
    assert len(answers) == 1, answers  # privat, unsichtbar und unbekannt sind nicht zu unterscheiden


def test_group_filter_never_opens_a_private_group(vis, people, ask):
    tried = 0
    for m in people:
        for g in vis.memberships[m]:
            if private(vis, g):
                tried += 1
                assert ask(m, "list_events", group_id=g)["events"] == []
    assert tried
    m = PERSONAS["mia"]
    end = datetime.now(TZ).date() + timedelta(days=10)
    out = ask(m, "list_events", end=end)
    everything = out["events"]
    assert not out["more"]  # sonst fehlten hier Termine, die der Filter noch zeigt
    some = next(g["id"] for e in everything for g in e["groups"])
    assert ids(ask(m, "list_events", group_id=some, end=end)["events"]) == \
        {UUID(e["id"]) for e in everything if some in [g["id"] for g in e["groups"]]}


def test_groups_match_authz(vis, people, ask):
    expected = {i for i, r in vis.ds.rows["rudel"].items()
                if r["visibility"] != "private" and r["archived_at"] is None and r["kind"] != "all_members"}
    for m in people:
        out = ask(m, "list_groups")["groups"]
        assert ids(out) == expected
        assert {UUID(g["id"]) for g in out if g["mine"]} == expected & vis.memberships[m]


def test_news_match_authz(vis, people, ask):
    for m in people:
        sees = {n for n in vis.ds.rows["news_post"] if vis.news(m, n)}
        expected = {n for n in sees if news_public(vis, n)}
        out = ask(m, "list_news", limit=50)
        assert not out["more"] and ids(out["news"]) == expected
        for n in list(sees - expected)[:3]:
            ask(m, "get_news", 404, id=n)
        for n in list(expected)[:2]:
            assert ask(m, "get_news", id=n)["content"]["body"] == vis.ds.rows["news_post"][n]["body"]
    assert vis.ds.rows["news_post"]


def test_news_of_blocked_people_stay_out_like_in_the_app(owner, ask):
    """Regel der App (`newsColumns` in packages/core/src/queries.ts): zugeklappt außer bei „Wichtig“; selbst Gemeldetes
    bleibt offen."""
    m, tom, eva = (PERSONAS[k] for k in ("mia", "tom", "eva"))
    made = {k: uuid4() for k in ("blocked", "important", "reported")}
    before = ask(m, "list_news", limit=1)["hidden_blocked"]
    with owner.begin() as c:
        for k, i in made.items():
            c.execute(text("""INSERT INTO news_post (id, author_id, title, body, audience, important, published,
                                                     published_at)
                              VALUES (:i, :a, :t, 'Text', 'club', :imp, true, now())"""),
                      {"i": i, "a": eva if k == "reported" else tom, "t": f"Probe {k}", "imp": k == "important"})
        c.execute(text("DELETE FROM member_block WHERE member_id = :m AND blocked_member_id = :t"), {"m": m, "t": tom})
        c.execute(text("INSERT INTO member_block (id, member_id, blocked_member_id) VALUES (:i, :m, :t)"),
                  {"i": uuid4(), "m": m, "t": tom})
        c.execute(text("""INSERT INTO report (id, reporter_id, target_type, target_id, target_author_id, reason, scope)
                          VALUES (:i, :m, 'news_post', :n, :a, 'other', 'club')"""),
                  {"i": uuid4(), "m": m, "n": made["reported"], "a": eva})
    try:
        out = ask(m, "list_news", limit=3)
        assert ids(out["news"]) & set(made.values()) == {made["important"], made["reported"]}
        assert out["hidden_blocked"] >= before + 1
        ask(m, "get_news", 404, id=made["blocked"])
        ask(m, "get_news", id=made["important"])
        ask(m, "get_news", id=made["reported"])
        assert made["blocked"] in ids(ask(PERSONAS["pia"], "list_news", limit=5)["news"])  # nur für Mia
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM report WHERE target_id = ANY(:i)"), {"i": list(made.values())})
            c.execute(text("DELETE FROM member_block WHERE member_id = :m AND blocked_member_id = :t"),
                      {"m": m, "t": tom})
            c.execute(text("DELETE FROM news_post WHERE id = ANY(:i)"), {"i": list(made.values())})


def test_drafts_and_private_news_stay_out_even_for_their_author(owner, vis, ask):
    """Der Seed hat nicht von allem ein Beispiel: hier angelegt und wieder entfernt"""
    m, g = next((m, g) for m, gs in vis.memberships.items() for g in gs if private(vis, g) and vis.is_active(m)
                and vis.ds.rows["member"][m]["app_blocked_at"] is None)
    made = {k: uuid4() for k in ("club", "draft", "private")}
    with owner.begin() as c:
        for k, i in made.items():
            c.execute(text("""INSERT INTO news_post (id, author_id, title, body, audience, published, published_at)
                              VALUES (:i, :m, :t, 'Text', :a, false, NULL)"""),
                      {"i": i, "m": m, "t": f"Probe {k}", "a": "rudel" if k == "private" else "club"})
        c.execute(text("INSERT INTO news_post_rudel (id, news_post_id, rudel_id) VALUES (:x, :i, :g)"),
                  {"x": uuid4(), "i": made["private"], "g": g})
        c.execute(text("UPDATE news_post SET published = true, published_at = now() WHERE id = ANY(:i)"),
                  {"i": [made["club"], made["private"]]})
    try:
        assert ids(ask(m, "list_news", limit=50)["news"]) & set(made.values()) == {made["club"]}
        ask(m, "get_news", id=made["club"])
        for k in ("draft", "private"):
            ask(m, "get_news", 404, id=made[k])
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM news_post WHERE id = ANY(:i)"), {"i": list(made.values())})


def test_attachments_never_appear(owner, vis, client, key):
    """Anhänge zeigt nur die App: weder Dateinamen (auch nicht von Videos) noch, dass etwas gemeldet ist oder wartet"""
    m = PERSONAS["mia"]
    occ = next(o for o in in_days(vis, datetime.now(TZ).date(), datetime.now(TZ).date() + 4 * WEEK)
               if vis.occurrence(m, o) and event_public(vis, vis.ds.rows["occurrence"][o]["event_id"]))
    news = next(n for n in vis.ds.rows["news_post"] if vis.news(m, n) and news_public(vis, n))
    files = []
    with owner.begin() as c:
        for kind, state in (("image", "ok"), ("image", "reported"), ("image", "pending"), ("video", "ok"),
                            ("video", "reported"), ("file", "ok")):
            for owner_type, owner_id in (("news_post", news), ("occurrence", occ),
                                         ("event", vis.ds.rows["occurrence"][occ]["event_id"])):
                f, a = uuid4(), uuid4()
                files.append(f)
                v = {"f": f, "a": a, "m": m, "k": kind, "t": owner_type, "o": owner_id, "s": state,
                     "v": "ok" if kind == "video" else None}
                c.execute(text("""INSERT INTO file (id, uploaded_by, kind, purpose, mime, size, name, key_base,
                                                    video_status)
                                  VALUES (:f, :m, :k, 'attachment', 'x/y', 1, 'geheim-probe',
                                          'pytest/' || CAST(:f AS text), :v)"""), v)
                c.execute(text("""INSERT INTO attachment (id, file_id, owner_type, owner_id, kind, mime, size, name,
                                                          created_by, video_status)
                                  VALUES (:a, :f, :t, :o, :k, 'x/y', 1, 'geheim-probe', :m, :v)"""), v)
                c.execute(text("UPDATE attachment SET review_state = :s WHERE id = :a"), v)
    try:
        auth = {"Authorization": f"Bearer {key(m)}"}
        for name, params in (("list_news", {"limit": 50}), ("get_news", {"id": news}), ("get_event", {"id": occ}),
                             ("list_events", {}), ("my_agenda", {})):
            r = client.get(f"{BASE}/{name}", params=params, headers=auth)
            assert r.status_code == 200, r.text
            for word in ("geheim-probe", "attachment", "review_state", "video_status", *map(str, files)):
                assert word not in r.text, (name, word)
    finally:
        with owner.begin() as c:
            c.execute(text("DELETE FROM attachment WHERE file_id = ANY(:f)"), {"f": files})
            c.execute(text("DELETE FROM file WHERE id = ANY(:f)"), {"f": files})


def test_participants_match_authz(vis, people, ask):
    r = vis.ds.rows
    by_occ: dict[UUID, list[dict]] = {}
    for c in r["commitment"].values():
        if c["status"] in ("going", "maybe", "waitlist"):
            by_occ.setdefault(c["occurrence_id"], []).append(c)
    seen = {"open": 0, "hidden": 0}
    for m in people:
        n = {"open": 0, "hidden": 0}
        for o, rows in by_occ.items():
            if not vis.occurrence(m, o) or not event_public(vis, r["occurrence"][o]["event_id"]):
                continue
            kind = "open" if vis.participants(m, o) else "hidden"
            if n[kind] >= 4:
                continue
            n[kind] += 1
            if kind == "hidden":
                out = ask(m, "list_participants", 403, id=o)
                assert out["code"] == "participants_hidden" and "participants" not in out
                continue
            out = ask(m, "list_participants", id=o)
            named = [c for c in rows if vis.is_listed(c["member_id"]) or c["member_id"] == m]
            assert sorted((p["name"], p["answer"]) for p in out["participants"]) == \
                sorted((r["member"][c["member_id"]]["display_name"], c["status"]) for c in named)
            assert out["unnamed"] == len(rows) - len(named)
        seen = {k: seen[k] + n[k] for k in seen}
    assert all(seen.values()), seen


def test_search_matches_the_directory(vis, people, ask):
    r = vis.ds.rows
    m = PERSONAS["mia"]
    for word in ("an", "MA", "er"):
        out = ask(m, "search_members", query=word)
        expected = sorted(x["display_name"] for i, x in r["member"].items()
                          if vis.is_listed(i) and word.lower() in x["display_name"].lower())
        got = [x["name"] for x in out["members"]]
        assert expected and out["more"] == (len(expected) > 50)
        assert sorted(got) == expected if not out["more"] else set(got) <= set(expected) and len(got) == 50
    # Platzhalter der Suche sind gewöhnliche Zeichen
    assert ask(m, "search_members", query="%%")["members"] == []
    assert ask(m, "search_members", query="__")["members"] == []


def test_search_finds_nobody_by_a_field_it_does_not_return(vis, ask):
    """Der Nachname steht nicht in der Antwort, also darf auch die Suche danach nichts verraten."""
    x = next(x for i, x in vis.ds.rows["member"].items() if vis.is_listed(i) and len(x["last_name"] or "") > 3
             and x["last_name"].lower() not in x["display_name"].lower())
    out = ask(PERSONAS["mia"], "search_members", query=x["last_name"])["members"]
    assert x["display_name"] not in [m["name"] for m in out]


# ---------------------------------------------------------------- my_agenda


def test_agenda_matches_authz_and_counts_private_events(vis, people, ask):
    r, now, today = vis.ds.rows, datetime.now(UTC), datetime.now(TZ).date()
    mine: dict[tuple[UUID, UUID], str] = {(c["member_id"], c["occurrence_id"]): c["status"]
                                          for c in r["commitment"].values()}
    hidden = answered = open_ = 0
    for m in people:
        out = ask(m, "my_agenda", days=30)
        assert out["until"] == str(today + timedelta(days=30))
        near = [o for o in in_days(vis, today, today + timedelta(days=30))
                if r["occurrence"][o]["end_at"] > now and vis.occurrence(m, o)]
        yes = {o for o in near if mine.get((m, o)) in ("going", "maybe", "waitlist")}
        pub = {o for o in yes if event_public(vis, r["occurrence"][o]["event_id"])}
        got = {UUID(e["id"]) for e in out["events"] if not (e["responsible"] and e["my_answer"] is None)}
        assert got == pub, m
        assert out["hidden_private"] >= len(yes - pub)
        for e in out["unanswered"]:
            o = UUID(e["id"])
            assert o in near and (m, o) not in mine and not e["cancelled"]
            assert event_public(vis, UUID(e["event_id"])) and datetime.fromisoformat(e["answer_until"]) > now
        assert not ids(out["events"]) & ids(out["unanswered"])
        hidden += out["hidden_private"]
        answered += len(pub)
        open_ += len(out["unanswered"])
    assert hidden and answered and open_, (hidden, answered, open_)


CASES = json.loads((Path(__file__).parent / "data" / "open_answers.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["name"])
def test_unanswered_follows_the_app(owner, case):
    """Dieselben Fälle wie packages/core/src/open-answers.test.ts; die Transaktion geht zurück."""
    now, me, tom = datetime.now(UTC), uuid7(), PERSONAS["tom"]
    with owner.connect() as c:
        tx = c.begin()

        def run(sql: str, **p) -> None:
            c.execute(text(sql), p)

        def event(days: float, series: bool, group: UUID | None = None) -> tuple[UUID, UUID]:
            e, at = uuid7(), now + timedelta(days=days)
            run("""INSERT INTO event (id, title, local_start, duration_min, visibility, created_by, rrule, waitlist,
                                      capacity, rsvp_deadline_min)
                   VALUES (:e, 'Probe', :s, 60, :v, :by, :r, :w, :cap, :d)""", e=e, s=at.replace(tzinfo=None),
                v="rudel" if group else "club", by=tom, r="FREQ=WEEKLY" if series else None,
                w=case.get("waitlist", True), cap=case.get("capacity"), d=case.get("deadline_min", 0))
            if group:
                run("INSERT INTO event_rudel (id, event_id, rudel_id) VALUES (:i, :e, :g)", i=uuid7(), e=e, g=group)
            return e, occurrence(e, at)

        def occurrence(e: UUID, at: datetime) -> UUID:
            o = uuid7()
            run("""INSERT INTO occurrence (id, event_id, original_local_date, start_at, end_at)
                   VALUES (:o, :e, :d, :s, :end)""", o=o, e=e, d=at.date(), s=at, end=at + timedelta(hours=1))
            return o

        def answer(o: UUID, status: str) -> None:
            run("""INSERT INTO commitment (id, occurrence_id, member_id, status, waitlist_pos, set_by)
                   VALUES (:i, :o, :m, :s, :p, :m)""", i=uuid7(), o=o, m=me, s=status,
                p=1 if status == "waitlist" else None)

        run("""INSERT INTO member (id, display_name, first_name, last_name, status, first_login_at)
               VALUES (:m, 'Paula Probe', 'Paula', 'Probe', 'active', now())""", m=me)
        kind, group = case.get("group", "own"), None
        if kind != "club":
            group = uuid7()
            run("INSERT INTO rudel (id, name, slug, visibility) VALUES (:g, :n, :n, 'open')", g=group, n=f"p-{group}")
            if kind != "other":
                run("INSERT INTO rudel_membership (id, rudel_id, member_id, hidden) VALUES (:i, :g, :m, :h)",
                    i=uuid7(), g=group, m=me, h=kind == "hidden")
        e, o = event(case.get("start_days", 3), case.get("series", False), group)
        if kind == "archived":
            run("UPDATE rudel SET archived_at = now() WHERE id = :g", g=group)
        if case.get("responsible"):
            run("INSERT INTO event_responsible (id, event_id, member_id) VALUES (:i, :e, :m)", i=uuid7(), e=e, m=me)
        if "accepted_days" in case:
            answer(occurrence(e, now + timedelta(days=case["accepted_days"])), "going")
        if "other_accepted_days" in case:
            answer(event(case["other_accepted_days"], True, group)[1], "going")
        if "answer" in case:
            answer(o, case["answer"])
        if case.get("cancelled"):
            run("UPDATE occurrence SET cancelled_at = now() WHERE id = :o", o=o)
        run("""INSERT INTO occurrence_stats (id, going, guests) VALUES (:o, :g, :u)
               ON CONFLICT (id) DO UPDATE SET going = :g, guests = :u""", o=o, g=case.get("going", 0),
            u=case.get("guests", 0))
        run("SELECT set_config('app.member_id', :m, true)", m=str(me))
        out = my_agenda(c, Personal(me, frozenset({"read"}), "key", uuid7(), "Probe"), AgendaIn())
        tx.rollback()
    assert (o in {x.id for x in out.unanswered}) == case["open"]


def test_times_carry_the_berlin_offset(ask):
    e = ask(PERSONAS["mia"], "list_events")["events"][0]
    at = datetime.fromisoformat(e["start_at"])
    assert at.utcoffset() == at.astimezone(TZ).utcoffset() and not e["start_at"].endswith("Z")


# ---------------------------------------------------------------- Nichts Privates, nirgends


def test_no_answer_mentions_anything_private(vis, people, client, key):
    """Rohtext jeder Funktion gegen IDs und Namen aller privaten Gruppen, Termine und Neuigkeiten"""
    r = vis.ds.rows
    open_text = " ".join(str(x) for t in ("event", "rudel", "news_post", "member") for i, x in r[t].items()
                         if t == "member" or t == "rudel" and not private(vis, i)
                         or t == "event" and event_public(vis, i) or t == "news_post" and news_public(vis, i))
    bad: dict[str, str] = {}
    for i, g in r["rudel"].items():
        if private(vis, i):
            bad |= {str(i): "Gruppe", g["name"]: "Gruppe"}
    for i, e in r["event"].items():
        if not event_public(vis, i):
            bad |= {str(i): "Termin", e["title"]: "Termin"}
    for i, o in r["occurrence"].items():
        if not event_public(vis, o["event_id"]):
            bad[str(i)] = "Einzeltermin"
    for i, n in r["news_post"].items():
        if not news_public(vis, i):
            bad |= {str(i): "Neuigkeit", n["title"]: "Neuigkeit"}
    bad = {k: v for k, v in bad.items() if k not in open_text}  # gleichlautende öffentliche Namen sagen nichts
    assert {"Gruppe", "Termin", "Einzeltermin"} <= set(bad.values())
    today = datetime.now(TZ).date()
    for m in people:
        said = []
        for name, params in (("my_agenda", {"days": 60}), ("list_groups", {}), ("list_news", {"limit": 50}),
                             ("search_members", {"query": "an"}),
                             *(("list_events", {"start": today + w * WEEK, "end": today + w * WEEK + WEEK})
                               for w in range(-4, 9))):
            said.append(client.get(f"{BASE}/{name}", params=params, headers={"Authorization": f"Bearer {key(m)}"}).text)
        found = {(v, k) for k, v in bad.items() if k in " ".join(said)}
        assert not found, (m, found)


def test_read_names_nobody(vis, people, client, key):
    """Ohne das Recht `people` keine Kennung eines anderen Mitglieds"""
    members = {str(i) for i in vis.ds.rows["member"]}
    for m in people[:4]:
        for name in [o.name for o in OPERATIONS.values() if "id" not in o.input.model_fields]:
            params = {"query": "an"} if name == "search_members" else {}
            said = client.get(f"{BASE}/{name}", params=params, headers={"Authorization": f"Bearer {key(m)}"}).text
            assert not [i for i in members if i in said], name


# ---------------------------------------------------------------- Rahmen


def test_every_operation_needs_its_right_and_module(client, owner):
    m = PERSONAS["mia"]
    params = {"get_event": {"id": uuid4()}, "get_news": {"id": uuid4()}, "list_participants": {"id": uuid4()},
              "search_members": {"query": "an"}, "respond_to_event": {"id": uuid4(), "answer": "going"},
              "create_event": {"title": "x", "start_at": "2027-01-01T18:00", "duration_min": 60,
                               "group_ids": [uuid4()]},
              "update_event": {"id": uuid4(), "title": "x"}, "cancel_occurrence": {"id": uuid4(), "reason": "x"},
              "create_news_draft": {"title": "x", "group_ids": [uuid4()]}, "publish_news": {"id": uuid4()}}
    by_right = {r: {"Authorization": f"Bearer {new_key(client, m, (r,))[1]}"} for r in RIGHTS}

    def call(op, right: str):
        given = params.get(op.name)
        if op.writes:
            return client.post(f"{BASE}/{op.name}", json=json.loads(json.dumps(given, default=str)),
                               headers=by_right[right])
        return client.get(f"{BASE}/{op.name}", params=given, headers=by_right[right])

    for op in OPERATIONS.values():
        r = call(op, "people" if op.right == "read" else "read")
        assert (r.status_code, r.json()["code"], r.json()["right"]) == (403, "missing_right", op.right), op.name
        r = call(op, op.right)
        assert r.status_code == (404 if op.writes or "id" in op.input.model_fields else 200), op.name
        if r.status_code == 200:
            assert r.headers["cache-control"] == "no-store"
    before = q(owner, "SELECT value FROM club_setting WHERE key = 'modules'")[0][0]
    try:
        set_modules(owner, {**before, "news": False, "directory": False})
        for op in OPERATIONS.values():
            r = call(op, op.right)
            assert (r.json().get("code") == "module_disabled") == (op.module is not None), op.name
    finally:
        set_modules(owner, before)
    assert {o.module for o in OPERATIONS.values()} <= {None, *club_config.MODULES}


def test_the_app_token_is_no_key(client):
    for op in OPERATIONS.values():
        r = client.request("POST" if op.writes else "GET", f"{BASE}/{op.name}",
                           headers={"Authorization": f"Bearer {token_for(PERSONAS['mia'])}"})
        assert (r.status_code, r.json()["code"]) == (401, "unauthenticated")


def test_too_many_requests_say_when_to_come_back(client):
    head = {"Authorization": f"Bearer {new_key(client, PERSONAS['tom'])[1]}"}
    got = [client.get(f"{BASE}/list_groups", headers=head) for _ in range(2 * PER_MINUTE + 1)]
    over = [r for r in got if r.status_code != 200]  # die Minute darf mittendrin wechseln
    assert over and got[0].status_code == 200
    assert {(r.status_code, r.json()["code"], r.headers["retry-after"]) for r in over} == {(429, "rate_limited", "60")}


@pytest.mark.parametrize("name,params", [
    ("list_events", {"start": "2026-01-01", "end": "2026-12-31"}),
    ("list_events", {"start": "2026-02-01", "end": "2026-01-01"}),
    ("list_events", {"start": "9999-12-20"}),
    ("list_events", {"start": "9999-12-31", "end": "9999-12-31"}),
    ("list_events", {"start": "0001-01-01", "end": "0001-01-01"}),
    ("list_events", {"group": "x"}), ("my_agenda", {"days": 61}), ("list_news", {"limit": 0}),
    ("search_members", {"query": " a "}), ("search_members", {}), ("get_event", {"id": "x"})])
def test_invalid_input(ask, name, params):
    ask(PERSONAS["mia"], name, 422, **params)


def test_member_texts_are_marked_as_content():
    """Was Mitglieder schreiben, steht nur unter `content`; Namen von Gruppen und Personen sind Angaben."""
    for op in OPERATIONS.values():
        for name, m in op.output.model_json_schema().get("$defs", {}).items():
            free = set(m["properties"]) & {"title", "body", "description", "location", "cancel_reason", "excerpt"}
            assert not free or name in ("EventContent", "EventText", "GroupContent", "NewsTeaser", "NewsText",
                                         "ChangeContent"), name


def test_the_table_in_the_docs_is_current():
    """Neu erzeugen: scripts/personal-docs.sh"""
    doc = DOC.read_text(encoding="utf-8")
    assert docs.replaced(doc) == doc
    assert all(f"| `{o}` |" in doc for o in OPERATIONS)
