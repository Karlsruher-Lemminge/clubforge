"""Umfragen für die anlegende Person (F-POLL-04): wer fehlt und Export. Vor allem: anonym und geheim nie ein Name, nur
wer angelegt hat, nichts vor der Freigabe, niemand aus einer unsichtbaren Gruppe, keine Formeln."""

# ruff: noqa: F811  (importierte Fixtures werden als Parameter genutzt)

import csv
import io
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text

from clubforge.chats import dm_id, event_chat_id
from clubforge.ids import uuid7

from .conftest import token_for
from .test_polls import (  # noqa: F401
    ADA,
    DMS,
    EVA,
    MIA,
    OLE,
    PIA,
    RUDEL,
    TOM,
    _cleanup,
    ballot,
    channel,
    cmd,
    code,
    make_occurrence,
    ok,
    options,
    poll_in,
    rudel,
    vote,
)


def get(client, who: UUID, pid: UUID, what: str, lang: str = "de"):
    return client.get(f"/api/v1/polls/{pid}/{what}",
                      headers={"Authorization": f"Bearer {token_for(who)}", "Accept-Language": lang})


def missing(client, who: UUID, pid: UUID) -> dict:
    r = get(client, who, pid, "missing")
    assert r.status_code == 200, r.text
    return r.json()


def ids(r: dict) -> set[UUID]:
    return {UUID(n["id"]) for n in r["names"]}


def sheet(client, who: UUID, pid: UUID, lang: str = "de") -> list[list[str]]:
    r = get(client, who, pid, "results.csv", lang)
    assert r.status_code == 200, r.text
    assert r.content.startswith("\ufeff".encode()) and r.headers["cache-control"] == "no-store"
    return list(csv.reader(io.StringIO(r.content.decode("utf-8-sig")), delimiter=";"))


@pytest.fixture(scope="module")
def names(owner) -> dict[UUID, str]:
    with owner.connect() as c:
        return dict(c.execute(text("SELECT id, display_name FROM member WHERE id = ANY(:m)"),
                              {"m": [ADA, TOM, MIA, PIA, OLE, EVA]}).all())


def test_missing_names_only_for_the_creator(client, channel):
    pid, opts = poll_in(client, TOM, channel)
    ok(vote(client, MIA, pid, opts[0]))
    r = missing(client, TOM, pid)
    assert ids(r) == {ADA, TOM, OLE} and (r["voted"], r["readers"], r["pending"]) == (1, 4, False)
    for who in (MIA, ADA):  # auch nicht die Gruppen- oder Vereins-Admins
        for what in ("missing", "results.csv"):
            res = get(client, who, pid, what)
            assert res.status_code == 403 and code(res) == "forbidden"
    assert get(client, EVA, pid, "missing").status_code == 404, "sieht die Umfrage gar nicht"
    assert client.get(f"/api/v1/polls/{pid}/missing").status_code == 401


def test_export_names_answers_and_sums(client, owner, channel, names):
    pid, opts = poll_in(client, TOM, channel, question="Ausflug?", multi=True, opts=options("=1+1", "Harz"))
    ok(vote(client, MIA, pid, opts[0], opts[1]))
    ok(vote(client, OLE, pid, opts[1]))
    rows = sheet(client, TOM, pid)
    assert rows[0] == ["Name", "'=1+1", "Harz"], "keine Formeln"
    assert sorted(rows[1:3]) == sorted([[names[MIA], "Ja", "Ja"], [names[OLE], "", "Ja"]])
    assert rows[3:] == [["Summe Ja", "1", "2"]]
    assert sheet(client, TOM, pid, "en")[3:] == [["Total Yes", "1", "2"]]
    with owner.connect() as c:
        assert c.execute(text("SELECT count(*) FROM audit_log WHERE action = 'poll.export' AND target_id = :p"),
                         {"p": pid}).scalar_one() == 2


def test_export_of_a_scheduling_poll(client, channel, names):
    start = datetime(2027, 5, 3, 16, 0, tzinfo=UTC)
    dates = [{"id": str(uuid7()), "starts_at": start.isoformat()},
             {"id": str(uuid7()), "starts_at": (start + timedelta(days=1)).isoformat(),
              "ends_at": (start + timedelta(days=1, hours=2)).isoformat()}]
    pid, opts = poll_in(client, TOM, channel, kind="scheduling", opts=dates)
    ok(vote(client, MIA, pid, *opts, answers=("yes", "maybe")))
    head, mia, *sums = sheet(client, TOM, pid)
    assert "18:00" in head[1] and "18:00" in head[2] and head[2].endswith("20:00")
    assert mia == [names[MIA], "Ja", "Wenn nötig"]
    assert sums == [["Summe Ja", "1", "0"], ["Summe Wenn nötig", "0", "1"], ["Summe Nein", "0", "0"]]


def test_anonymous_never_names_anyone(client, channel, names):
    pid, opts = poll_in(client, TOM, channel, anonymous=True)
    ok(vote(client, MIA, pid, opts[0]))
    ok(vote(client, TOM, pid, opts[1]))
    assert missing(client, TOM, pid) == {"names": None, "voted": 2, "readers": 4, "pending": False}
    assert sheet(client, TOM, pid) == [["Option", "Stimmen"], ["Ja", "1"], ["Nein", "1"], ["Vielleicht", "0"],
                                       ["Abgestimmt haben", "2"]]
    for what in ("missing", "results.csv"):
        body = get(client, TOM, pid, what).text
        assert not any(n in body for n in names.values()) and str(MIA) not in body


def test_secret_ballot_says_nothing_until_the_end(client, channel, names):
    pid, opts = poll_in(client, TOM, channel, secret=True)
    nothing = {"names": None, "voted": None, "readers": None, "pending": True}
    for who in (MIA, OLE, TOM):
        ok(ballot(client, who, pid, opts[0]))
        assert missing(client, TOM, pid) == nothing
    assert code(get(client, TOM, pid, "results.csv")) == "poll_open"
    ok(cmd(client, TOM, "poll.close", {"poll_id": str(pid)}))
    assert missing(client, TOM, pid) == {"names": None, "voted": 3, "readers": 4, "pending": False}
    assert sheet(client, TOM, pid)[1:] == [["Ja", "3"], ["Nein", "0"], ["Vielleicht", "0"], ["Abgestimmt haben", "3"]]
    few, opts = poll_in(client, TOM, channel, secret=True)
    ok(ballot(client, MIA, few, opts[0]))
    ok(cmd(client, TOM, "poll.close", {"poll_id": str(few)}))
    r = get(client, TOM, few, "results.csv")
    assert r.status_code == 409 and code(r) == "no_result", "unter drei Stimmen kein Ergebnis"


def test_results_after_close_and_after_vote(client, channel):
    pid, opts = poll_in(client, TOM, channel, results_visibility="after_close")
    ok(vote(client, MIA, pid, opts[0]))
    assert missing(client, TOM, pid)["pending"] and missing(client, TOM, pid)["names"] is None
    assert code(get(client, TOM, pid, "results.csv")) == "poll_open"
    ok(cmd(client, TOM, "poll.close", {"poll_id": str(pid)}))
    assert ids(missing(client, TOM, pid)) == {ADA, TOM, OLE} and len(sheet(client, TOM, pid)) == 3
    pid, opts = poll_in(client, TOM, channel, results_visibility="after_vote")
    ok(vote(client, MIA, pid, opts[0]))
    assert ids(missing(client, TOM, pid)) == {ADA, TOM, OLE}, "wer fehlt, verrät keine Wahl"
    assert code(get(client, TOM, pid, "results.csv")) == "vote_first"
    ok(vote(client, TOM, pid, opts[1]))
    assert len(sheet(client, TOM, pid)) == 4


def test_only_listed_people_count(client, owner, channel):
    pid, _ = poll_in(client, TOM, channel)
    with owner.begin() as c:
        c.execute(text("UPDATE member SET status = 'inactive' WHERE id = :m"), {"m": OLE})
    try:
        assert ids(missing(client, TOM, pid)) == {ADA, TOM, MIA}
    finally:
        with owner.begin() as c:
            c.execute(text("UPDATE member SET status = 'active' WHERE id = :m"), {"m": OLE})


def test_event_chat_hides_people_from_an_invisible_group(client, owner, rudel):
    """Der Termin geht auch an eine private Gruppe, die Tom nicht sieht. Weder Name noch Zahl verrät sie."""
    oid = make_occurrence(owner, rudel)
    secret = uuid7()
    RUDEL.append(secret)
    ok(cmd(client, ADA, "rudel.create", {"id": str(secret), "name": f"Pytest Privat {str(secret)[-6:]}",
                                         "visibility": "private"}))
    ok(cmd(client, ADA, "rudel.add_member", {"rudel_id": str(secret), "member_id": str(EVA)}))
    with owner.begin() as c:
        c.execute(text("""INSERT INTO event_rudel (id, event_id, rudel_id)
                          SELECT :i, event_id, :r FROM occurrence WHERE id = :o"""),
                  {"i": uuid7(), "r": secret, "o": oid})
    chat = event_chat_id(oid)
    pid, _ = poll_in(client, TOM, chat, occurrence_id=str(oid))
    with owner.connect() as c:
        assert EVA in set(c.execute(text("SELECT cf_conversation_readers(:c)"), {"c": chat}).scalars())
    r = missing(client, TOM, pid)
    assert ids(r) == {ADA, TOM, MIA, OLE} and r["readers"] == 4
    ada, _ = poll_in(client, ADA, chat, occurrence_id=str(oid))
    assert EVA in ids(missing(client, ADA, ada)), "wer die Gruppe sieht, sieht auch, dass Eva fehlt"
    # dasselbe bei der Lesebestätigung (receipts.py); eine Umfrage ist eine Nachricht
    for mid, who, knows in ((pid, TOM, False), (ada, ADA, True)):
        ok(cmd(client, EVA, "conversation.mark_read", {"conversation_id": str(chat), "last_read_message_id": str(mid)}))
        r = client.get(f"/api/v1/messages/{mid}/readers", headers={"Authorization": f"Bearer {token_for(who)}"}).json()
        assert (EVA in ids(r)) is knows and len(r["names"]) + r["others"] == (4 if knows else 3)


def test_direct_message(client):
    conv = dm_id(TOM, MIA)
    DMS.append(conv)
    cmd(client, TOM, "conversation.create_dm", {"id": str(conv), "member_ids": [str(MIA)]})
    pid, _ = poll_in(client, TOM, conv)
    assert ids(missing(client, TOM, pid)) == {TOM, MIA}


def test_module_switch(client, owner):
    with owner.connect() as c:
        before = c.execute(text("SELECT value FROM club_setting WHERE key = 'modules'")).scalar()
    ok(cmd(client, ADA, "config.set", {"key": "modules", "value": {**(before or {}), "polls": False}}))
    try:
        assert code(get(client, TOM, uuid7(), "missing")) == "module_disabled"
    finally:
        if before is None:
            ok(cmd(client, ADA, "config.unset", {"key": "modules"}))
        else:
            ok(cmd(client, ADA, "config.set", {"key": "modules", "value": before}))
